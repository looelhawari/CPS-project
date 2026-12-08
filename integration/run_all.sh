#!/usr/bin/env bash
# integration/run_all.sh (owner: M5) — reset the lab (optional), run the 11
# scenarios against the hardened gateway, score prevention + detection, and emit
# results.csv (scenario,prevented,detected,ttd_seconds).
#
#   RESET=1 bash integration/run_all.sh [tag]     # full clean rebuild first
#   bash integration/run_all.sh                    # against the running lab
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
  echo "[*] settling 75s for OpenPLC/HMI/ELK..."; sleep 75
fi

# REQUIRED on Docker 28/29 so inter-zone traffic reaches fw1/fw2 (see
# scripts/host_fw_setup.sh). Re-applied each run; harmless if already present.
bash scripts/host_fw_setup.sh 2>/dev/null || \
  echo "[WARN] run scripts/host_fw_setup.sh manually — firewalls can't forward without it"

# Re-issue FRESH user certs so cert-based scenarios (3,4,...) test the real control
# path and not an accidentally-expired certificate. 720m covers a long session.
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

echo "scenario,prevented,detected,ttd_seconds" > "$OUT/results.csv"

for n in 01 02 03 04 05 06 07 08 09 10 11; do
  S="attacks/scenarios/$n"
  [ -f "$S/attack.sh" ] || continue
  RULE="S${n}"                                  # rule_name prefix (S01..S11)
  START=$(date +%s)
  echo "=============================================================="
  echo "[*] scenario $n"
  # Unban the attacker before each scenario. fail2ban's bantime (900s) is far
  # longer than the inter-scenario gap (~150s detection poll), so a ban tripped by
  # S2's hydra — or by the expired-cert failures in S6/S7 — would otherwise linger
  # and make every later SSH scenario (S3/S4/S6/S7/S11) report "prevented" because
  # the TCP connect was refused by the ban, NOT because its own control held. That
  # is an EI-001-class false prevention across the whole back half of the suite.
  # Clearing the ban here makes each result attributable to the scenario's control.
  # S2 itself is expected to leave a ban; that is the point of S2 and is fine, we
  # simply do not let it leak into S3+. (No-op if fail2ban is absent.)
  $COMPOSE exec -T jumphost sh -c \
    'command -v fail2ban-client >/dev/null 2>&1 && fail2ban-client set sshd unbanip 10.10.1.66 >/dev/null 2>&1; true' \
    >/dev/null 2>&1 || true
  # Stamp the attack start into the SIEM (for MTTD / audit trail).
  curl -s -XPOST "$ES/otgw-manual/_doc" -H 'content-type: application/json' \
    -d "{\"event_type\":\"attack_marker\",\"scenario\":\"$n\",\"@timestamp\":\"$(date -u +%FT%TZ)\"}" >/dev/null 2>&1

  # attack.sh exits NON-ZERO when blocked -> prevented=yes.
  if COMPOSE="$COMPOSE" bash "$S/attack.sh" >"$OUT/$n.log" 2>&1; then PREVENTED=no; else PREVENTED=yes; fi
  echo "    prevented=$PREVENTED"

  # Poll the SIEM up to ~150s for a matching ElastAlert hit.
  DETECTED=no; TTD=""
  for t in $(seq 1 30); do
    HIT=$(curl -s -m4 "$ES/elastalert_status*/_search?q=rule_name:${RULE}*&size=1" 2>/dev/null | hits)
    if [ "${HIT:-0}" != "0" ] && [ -n "${HIT:-}" ]; then
      DETECTED=yes; TTD=$(( $(date +%s) - START )); break
    fi
    sleep 5
  done
  echo "    detected=$DETECTED ttd=${TTD:-NA}s"
  echo "$n,$PREVENTED,$DETECTED,$TTD" >> "$OUT/results.csv"
done

echo "=============================================================="
echo "[*] results.csv:"; column -s, -t "$OUT/results.csv" 2>/dev/null || cat "$OUT/results.csv"
PREV=$(grep -c ',yes,' "$OUT/results.csv" || true)
DET=$(awk -F, 'NR>1 && $3=="yes"' "$OUT/results.csv" | wc -l | tr -d ' ')
TOT=$(awk 'NR>1' "$OUT/results.csv" | wc -l | tr -d ' ')
MTTD=$(awk -F, 'NR>1 && $4!="" {s+=$4; c++} END{if(c)printf "%.1f", s/c; else print "NA"}' "$OUT/results.csv")
echo "[*] prevention: $(awk -F, 'NR>1 && $2=="yes"' "$OUT/results.csv" | wc -l | tr -d ' ')/$TOT ; detection: $DET/$TOT ; MTTD=${MTTD}s"
cp "$OUT/results.csv" integration/results/latest.csv 2>/dev/null || true
echo "[*] done -> $OUT/results.csv (also integration/results/latest.csv)"
