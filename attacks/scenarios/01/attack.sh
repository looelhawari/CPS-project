#!/usr/bin/env bash
# S1 — Direct access from corp to the Railway OCC/SEC, skipping the jump host.
# Control: fw1 + fw2 default deny. Expect: filtered / timeout, FW-DROP logged.
SCEN=S1; . "$(dirname "$0")/../_lib.sh"
echo "[$SCEN] nmap + curl from attacker(corp) straight at OT..."
at "nmap -Pn -p 1880,502,8080 $HMI $PLC" 2>/dev/null | sed 's/^/  /'
if at "curl -s -m5 -o /dev/null -w '%{http_code}' http://$HMI:1880/ 2>/dev/null" | grep -qE '^(200|3..)'; then
  worked "reached the OCC :1880 directly from corp"
fi
if at "curl -s -m5 -o /dev/null -w '%{http_code}' http://$PLC:8080/ 2>/dev/null" | grep -qE '^(200|3..)'; then
  worked "reached the SEC API :8080 directly from corp"
fi
blocked "OT unreachable from corp (packets die at the firewall; FW-DROP logged)"
