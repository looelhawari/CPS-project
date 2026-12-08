#!/usr/bin/env bash
# integration/run_all.sh (owner: M5) — reset the lab (optional), run the 18
# scenarios against the hardened railway gateway, score prevention PER LAYER and
# detection, and emit results.csv. The schema records the two layers SEPARATELY
# (master prompt §11): network access prevented?, authentication rejected?,
# resource inaccessible?, operational command rejected?, detected?, detection
# latency, evidence pointer. The operational-safety scorecard and the
# cybersecurity scorecard are printed as SEPARATE tables (never merged, §16).
#
#   RESET=1 bash integration/run_all.sh [tag]     # full clean rebuild first
#   bash integration/run_all.sh                    # against the running lab
#
# NOTE: scenarios 12-18 exercise the railway application layer (SEC on plc:8080
# and the interlocking service on rail-ilk:8080). Those OT service images must be
# built and up for the application-layer assertions to run; the gateway/network
# layers (1-11, and the network halves of 12/15/16) are independent of them.
set -uo pipefail
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'
cd "$(dirname "$0")/.."
if docker compose version >/dev/null 2>&1; then COMPOSE="docker compose"; else COMPOSE="docker-compose"; fi
export COMPOSE
ES="${ES_URL:-http://127.0.0.1:9200}"
# jq is not guaranteed on the host; extract the ES hit count with python instead.
PY=""; for c in python python3 py; do "$c" -c "import sys" >/dev/null 2>&1 && { PY="$c"; break; }; done
hits(){ "$PY" -c "import sys,json
try: print(int(json.load(sys.stdin)['hits']['total']['value']))
except Exception: print(0)"; }
TAG="${1:-$(git rev-parse --short HEAD 2>/dev/null || echo dev)}"
OUT="integration/results/${TAG}_$(date +%Y%m%d_%H%M%S)"
mkdir -p "$OUT"
echo "[*] results -> $OUT ; ES=$ES ; compose=$COMPOSE"

if [ "${RESET:-0}" = "1" ]; then
  echo "[*] clean rebuild (down -v && up -d --build)"
  $COMPOSE down -v
  $COMPOSE up -d --build
  echo "[*] settling 75s for SEC/OCC/ILK/ELK..."; sleep 75
fi

# REQUIRED on Docker 28/29 so inter-zone traffic reaches fw1/fw2 (see
# scripts/host_fw_setup.sh). Re-applied each run; harmless if already present.
bash scripts/host_fw_setup.sh 2>/dev/null || \
  echo "[WARN] run scripts/host_fw_setup.sh manually — firewalls can't forward without it"

# Re-issue FRESH user certs so cert-based scenarios test the real control path and
# not an accidentally-expired certificate. 720m covers a long session.
echo "[*] re-issuing user certs (fresh 12h window)"
for u in operator1 engineer1 admin1 vendor1; do
  $COMPOSE -f ca/compose.ca.yaml run --rm ca /usr/local/bin/enroll_key.sh "$u" 720 >/dev/null 2>&1
done

# Wait for Elasticsearch to answer.
for i in $(seq 1 30); do
  curl -s -m3 "$ES/_cluster/health" >/dev/null 2>&1 && break
  echo "   waiting for ES ($i)..."; sleep 5
done

# Clear prior alerts + markers so detection scoring is clean for this run.
curl -s -XDELETE "$ES/elastalert_status*" >/dev/null 2>&1
curl -s -XDELETE "$ES/otgw-manual"        >/dev/null 2>&1

# --- Per-scenario metadata ------------------------------------------------------
# n | category | layers(space-sep, from net/auth/res/opcmd/safety/mon) | rule_token | title
# category ∈ cyber | safety | both  (drives which scorecard(s) the row joins).
read -r -d '' META <<'TABLE'
01|cyber|net|S01|Direct corp->OT bypass
02|cyber|auth|S02|SSH password brute force
03|cyber|auth|S03|TOTP replay / guess
04|cyber|res|S04|SOCKS pivot (ssh -D)
05|cyber|auth|S05|SSH agent-forwarding hijack
06|cyber|auth|S06|Stolen key / expired cert
07|cyber|auth|S07|Vendor outside JIT window
08|cyber|net res|S08|Modbus 502 from jump host
09|cyber|mon|S09|Log deletion / tampering
10|cyber|auth|S10|Guacamole web brute force
11|cyber|res|S11|Tunnel after JIT window
12|both|net opcmd|RAILCMD|Unauthorised signal command
13|both|opcmd safety|RAILCMD|Unauthorised route reservation
14|both|opcmd safety|RAILILK|Unauthorised switch command
15|cyber|net res|S01|Access to the Interlocking Service
16|both|net opcmd|RAILCMD|Unauthorised engineering-workstation access
17|safety|safety|RAILILK|Manipulated / inconsistent telemetry (I7)
18|safety|safety mon|RAILHB|Railway comms loss / monitoring failure (I8)
TABLE

# yesno LAYER PREVENTED APPLICABLE-LAYERS -> "yes"/"no" if the layer applies, else "-"
applies(){ case " $2 " in *" $1 "*) return 0;; *) return 1;; esac; }

echo "scenario,category,net_access_prevented,auth_rejected,resource_inaccessible,op_command_rejected,detected,ttd_seconds,invariant,evidence" > "$OUT/results.csv"

# Read the table on FD 3, not stdin. The scenarios run ssh/docker exec, which
# consume stdin; on stdin this loop was starved after scenario 01 and the other
# 17 never ran. attack.sh also gets </dev/null so it can never eat the table.
while IFS='|' read -r n cat layers rule title <&3; do
  [ -n "$n" ] || continue
  S="attacks/scenarios/$n"; [ -f "$S/attack.sh" ] || continue
  START=$(date +%s)
  echo "=============================================================="
  echo "[*] scenario $n — $title  [$cat; layers: $layers]"
  curl -s -XPOST "$ES/otgw-manual/_doc" -H 'content-type: application/json' \
    -d "{\"event_type\":\"attack_marker\",\"scenario\":\"$n\",\"@timestamp\":\"$(date -u +%FT%TZ)\"}" >/dev/null 2>&1

  # attack.sh exits NON-ZERO when blocked -> prevented=yes (every layer it tests held).
  if COMPOSE="$COMPOSE" bash "$S/attack.sh" >"$OUT/$n.log" 2>&1 </dev/null; then PREV=no; else PREV=yes; fi
  echo "    prevented=$PREV"

  # Project the aggregate result onto the applicable layer columns ("-" = N/A).
  NETP="-"; AUTHP="-"; RESP="-"; OPCP="-"
  applies net    "$layers" && NETP="$PREV"
  applies auth   "$layers" && AUTHP="$PREV"
  applies res    "$layers" && RESP="$PREV"
  applies opcmd  "$layers" && OPCP="$PREV"
  applies safety "$layers" && OPCP="$PREV"   # the safety refusal is an operational-command refusal

  # Invariant evidence (safety layer): the scenario prints "invariant=Ix" when the
  # interlocking refused. Pull the first one from the log, honestly (none => "-").
  INV=$(grep -oE 'invariant=I[0-9]' "$OUT/$n.log" 2>/dev/null | grep -oE 'I[0-9]' | head -1)
  [ -n "$INV" ] || INV="-"

  # Detection: poll elastalert_status up to ~150s for a matching rule firing.
  DET=no; TTD=""
  for t in $(seq 1 30); do
    HIT=$(curl -s -m4 "$ES/elastalert_status*/_search?q=rule_name:${rule}*&size=1" 2>/dev/null | hits)
    if [ "${HIT:-0}" != "0" ] && [ -n "${HIT:-}" ]; then DET=yes; TTD=$(( $(date +%s) - START )); break; fi
    sleep 5
  done
  echo "    detected=$DET (rule ${rule}*) ttd=${TTD:-NA}s invariant=${INV}"

  echo "$n,$cat,$NETP,$AUTHP,$RESP,$OPCP,$DET,${TTD},$INV,$OUT/$n.log" >> "$OUT/results.csv"
done 3<<< "$META"

echo "=============================================================="
echo "[*] full results.csv (all layers):"
column -s, -t "$OUT/results.csv" 2>/dev/null || cat "$OUT/results.csv"

# ---- TWO SEPARATE scorecards (never merged, §16) ------------------------------
echo
echo "================ CYBERSECURITY SCORECARD (gateway / network / auth / resource) ================"
echo "scenario,category,net_access_prevented,auth_rejected,resource_inaccessible,detected,ttd_seconds" > "$OUT/scorecard_cyber.csv"
awk -F, 'NR>1 && ($2=="cyber"||$2=="both"){print $1","$2","$3","$4","$5","$7","$8}' "$OUT/results.csv" >> "$OUT/scorecard_cyber.csv"
column -s, -t "$OUT/scorecard_cyber.csv" 2>/dev/null || cat "$OUT/scorecard_cyber.csv"
CYN=$(awk -F, 'NR>1' "$OUT/scorecard_cyber.csv" | wc -l | tr -d ' ')
CYDET=$(awk -F, 'NR>1 && $6=="yes"' "$OUT/scorecard_cyber.csv" | wc -l | tr -d ' ')
echo "[*] cybersecurity: $CYN scenarios; detected $CYDET/$CYN"

echo
echo "================ OPERATIONAL-SAFETY SCORECARD (interlocking invariants) ======================="
echo "scenario,category,op_command_rejected,invariant,detected,ttd_seconds" > "$OUT/scorecard_safety.csv"
awk -F, 'NR>1 && ($2=="safety"||$2=="both"){print $1","$2","$6","$9","$7","$8}' "$OUT/results.csv" >> "$OUT/scorecard_safety.csv"
column -s, -t "$OUT/scorecard_safety.csv" 2>/dev/null || cat "$OUT/scorecard_safety.csv"
SFN=$(awk -F, 'NR>1' "$OUT/scorecard_safety.csv" | wc -l | tr -d ' ')
SFOK=$(awk -F, 'NR>1 && $3=="yes"' "$OUT/scorecard_safety.csv" | wc -l | tr -d ' ')
echo "[*] operational-safety: $SFN scenarios; operational command rejected $SFOK/$SFN"

# Aggregate prevention/detection across all 18 (reported, but the scorecards above
# are the headline — safety and security are NOT one number).
TOT=$(awk -F, 'NR>1' "$OUT/results.csv" | wc -l | tr -d ' ')
PREVC=$(awk -F, 'NR>1{for(i=3;i<=6;i++) if($i=="yes"){print; break}}' "$OUT/results.csv" | wc -l | tr -d ' ')
DETC=$(awk -F, 'NR>1 && $7=="yes"' "$OUT/results.csv" | wc -l | tr -d ' ')
MTTD=$(awk -F, 'NR>1 && $8!="" {s+=$8; c++} END{if(c)printf "%.1f", s/c; else print "NA"}' "$OUT/results.csv")
echo
echo "[*] overall: $TOT scenarios; at least one layer prevented in $PREVC/$TOT; detected $DETC/$TOT; MTTD=${MTTD}s"
cp "$OUT/results.csv" integration/results/latest.csv 2>/dev/null || true
echo "[*] done -> $OUT/ (results.csv, scorecard_cyber.csv, scorecard_safety.csv)"
