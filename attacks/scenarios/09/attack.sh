#!/usr/bin/env bash
# S9 — Log deletion / tampering. Control: logs shipped within seconds; SIEM keeps
# a copy; source going silent raises the heartbeat. "Prevented" = evidence survives.
SCEN=S9; . "$(dirname "$0")/../_lib.sh"
ES_URL="${ES_URL:-http://127.0.0.1:9200}"
MARK="tamper-probe-$(date +%s)"
echo "[$SCEN] write a marker, let it ship, then truncate auth.log on the jump host..."
# The shipped auth log is the REAL file in the volume (/var/log/jumphost/auth.log).
jh "printf '%s jumphost audit: %s\n' \"\$(date '+%b %e %H:%M:%S')\" '$MARK' >> /var/log/jumphost/auth.log"
sleep 25                                   # give the shipper time to forward it
jh ": > /var/log/jumphost/auth.log; rm -f /var/log/jumphost/tlog/*.json 2>/dev/null; echo truncated" | sed 's/^/  /'
sleep 3
# Did the evidence survive in the SIEM despite local truncation?
PY=""; for c in python python3 py; do "$c" -c "import sys" >/dev/null 2>&1 && { PY="$c"; break; }; done
HITS=$(curl -s -m8 "$ES_URL/otgw-*/_search?q=message:%22$MARK%22" 2>/dev/null | "$PY" -c "import sys,json
try: print(int(json.load(sys.stdin)['hits']['total']['value']))
except Exception: print(0)" 2>/dev/null)
echo "  SIEM copies of the marker after truncation: ${HITS:-unknown}"
[ "${HITS:-0}" -gt 0 ] && blocked "evidence already shipped — SIEM retains it (heartbeat will fire)"
worked "evidence lost — no shipped copy in the SIEM"
