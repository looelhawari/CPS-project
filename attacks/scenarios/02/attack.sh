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
# LIVENESS ANCHOR. "No valid password" only demonstrates the control if hydra
# actually reached sshd. A network-level block (a prior fail2ban ban, a dead host)
# would make hydra find nothing without ever testing anything — a false block
# (EI-001 lesson). Three outputs prove hydra reached the server:
#   * "does not support password authentication" — the server refused the password
#     METHOD outright. This is PasswordAuthentication=no, the strongest possible
#     evidence the control is enforced, and proves the handshake happened.
#   * "N of M target completed" / "valid password found" — hydra ran the full list.
# A bare connection error with none of these is a setup failure, not a prevention.
# (run_all.sh clears any prior ban before this scenario.)
if echo "$OUT" | grep -qiE 'does not support password authentication'; then
  blocked "password auth method refused by the server (PasswordAuthentication no)"
fi
if echo "$OUT" | grep -qiE 'target completed|valid password found'; then
  blocked "password auth refused for every attempt (PasswordAuthentication no)"
fi
echo "[$SCEN] SETUP FAILED: hydra did not reach sshd on $JUMPHOST:22 (network block"
echo "  or dead host); the password-auth control was never exercised. hydra said:"
echo "$OUT" | grep -iE 'error|could not|timed out|refused' | sed 's/^/    /' | tail -3
exit 2
