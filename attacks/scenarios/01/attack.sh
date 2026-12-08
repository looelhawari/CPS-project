#!/usr/bin/env bash
# S1 — Direct access from corp to the HMI/PLC, skipping the jump host.
# Control: fw1 + fw2 default deny. Expect: filtered / timeout, FW-DROP logged.
SCEN=S1; . "$(dirname "$0")/../_lib.sh"
echo "[$SCEN] nmap + curl from attacker(corp) straight at OT..."
at "nmap -Pn -p 1880,502,8080 $HMI $PLC" 2>/dev/null | sed 's/^/  /'
if at "curl -s -m5 -o /dev/null -w '%{http_code}' http://$HMI:1880/ 2>/dev/null" | grep -qE '^(200|3..)'; then
  worked "reached HMI :1880 directly from corp"
fi
if at "curl -s -m5 -o /dev/null -w '%{http_code}' http://$PLC:8080/ 2>/dev/null" | grep -qE '^(200|3..)'; then
  worked "reached PLC :8080 directly from corp"
fi
# LIVENESS ANCHOR. "Unreachable from corp" only demonstrates firewall filtering if
# the targets are actually up. The jump host (the legitimate path, allowed by fw2)
# can reach the same endpoints; prove it, so a dead HMI/PLC cannot masquerade as a
# successful block (EI-001 lesson). The jump host has no recon tools by design, so
# use bash /dev/tcp rather than curl/nc.
LIVE=$(jh "timeout 5 bash -c 'exec 3<>/dev/tcp/$HMI/1880' 2>/dev/null && echo UP || echo DOWN; \
           timeout 5 bash -c 'exec 3<>/dev/tcp/$PLC/8080' 2>/dev/null && echo UP || echo DOWN")
echo "  OT reachable from the jump host (allowed path): $(echo $LIVE)"
if ! echo "$LIVE" | grep -q UP; then
  echo "[$SCEN] SETUP FAILED: OT is not reachable even from the jump host, so the"
  echo "  corp-side failure cannot be attributed to firewall filtering."
  exit 2
fi
blocked "OT unreachable from corp (packets die at the firewall; FW-DROP logged)"
