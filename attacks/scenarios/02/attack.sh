#!/usr/bin/env bash
# S2 — SSH password brute force (hydra) against the jump host.
# Control: cert+TOTP, no passwords, fail2ban. Expect: no valid pair.
SCEN=S2; . "$(dirname "$0")/../_lib.sh"
echo "[$SCEN] hydra password spray at $JUMPHOST:22 ..."
# small lab list incl. the weak-target password; hardened host has passwords OFF.
OUT=$(at "printf 'Password1\nadmin123\nchangeme\nroot\n123456\n' > /tmp/pw.txt; \
  hydra -l operator1 -P /tmp/pw.txt -t4 -f -o /tmp/h.out ssh://$JUMPHOST 2>&1; cat /tmp/h.out 2>/dev/null")
echo "$OUT" | sed 's/^/  /' | tail -6
if echo "$OUT" | grep -qE 'login:.*password:'; then worked "hydra found a valid password"; fi
blocked "password auth refused for every attempt (PasswordAuthentication no)"
