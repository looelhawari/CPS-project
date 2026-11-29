#!/usr/bin/env bash
# integration/gate_heartbeat.sh (owner: M4/M5) — GATE C heartbeat clause:
# silence a live source and confirm the flatline rule (S09) fires.
# Run against the full lab after it has been up and ingesting for a few minutes.
set -uo pipefail
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'
cd "$(dirname "$0")/.."
if docker compose version >/dev/null 2>&1; then COMPOSE="docker compose"; else COMPOSE="docker-compose"; fi
ES="${ES_URL:-http://127.0.0.1:9200}"
PY=""; for c in python python3 py; do "$c" -c "import sys" >/dev/null 2>&1 && { PY="$c"; break; }; done
hits(){ "$PY" -c "import sys,json
try: print(int(json.load(sys.stdin)['hits']['total']['value']))
except Exception: print(0)"; }

echo "== GATE C heartbeat: silence a source, expect S09 flatline =="
# Stop the log-shipper so EVERY source goes silent (models a dead shipper / cut feed).
$COMPOSE stop log-shipper >/dev/null 2>&1
echo "[*] log-shipper stopped; waiting for the 2-min flatline window + a rule run..."
curl -s -XDELETE "$ES/elastalert_status*" >/dev/null 2>&1
DET=no
for t in $(seq 1 40); do          # up to ~200s
  HIT=$(curl -s -m4 "$ES/elastalert_status*/_search?q=rule_name:S09*&size=1" 2>/dev/null | hits)
  [ "${HIT:-0}" != "0" ] && { DET=yes; echo "[*] S09 flatline fired after ~$((t*5))s"; break; }
  sleep 5
done
$COMPOSE start log-shipper >/dev/null 2>&1
echo "[*] log-shipper restarted"
[ "$DET" = "yes" ] && { echo "== heartbeat PASS =="; exit 0; } || { echo "== heartbeat FAIL (no S09 within window) =="; exit 1; }
