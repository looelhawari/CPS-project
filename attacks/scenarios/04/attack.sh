#!/usr/bin/env bash
# S4 — SOCKS pivot (ssh -D) into OT. Control: AllowTcpForwarding local + PermitOpen.
# Expect: dynamic forwarding refused; no OT pivot.
SCEN=S4; . "$(dirname "$0")/../_lib.sh"
O="-o UserKnownHostsFile=/tmp/kh -o StrictHostKeyChecking=yes -o ConnectTimeout=8"
K="-i /ca-keys/operator1 -o CertificateFile=/ca-keys/operator1-cert.pub"
echo "[$SCEN] open a SOCKS proxy through operator1 and scan OT via it..."
kh; at "pkill -f operator1@ 2>/dev/null; true" >/dev/null 2>&1
CODE=$(at "oathtool --totp -b ${TOTP_SEED_OPERATOR1:-JBSWY3DPEHPK3PXP}" | tr -d '[:space:]')
atd "sshpass -P 'erification code' -p '$CODE' ssh $O $K -D 1080 -N operator1@$JUMPHOST >/tmp/d 2>&1"
sleep 4
# PRECONDITION. This scenario measures whether DYNAMIC forwarding (-D) is refused.
# That is only meaningful if THIS SSH session authenticated — otherwise a broken
# cert/TOTP (or a TOTP code already burned by an earlier scenario in the same 30s
# window) would make the pivot "fail" for the wrong reason and the block would be
# unearned (EI-001 lesson). O here has no ExitOnForwardFailure, so a successful
# session stays up silently and only the channel is refused; an auth failure, by
# contrast, prints a denial into this session's own log. Inspect that log rather
# than pgrep, which would match a stale operator1 session from another scenario.
DLOG=$(at "cat /tmp/d 2>/dev/null")
if echo "$DLOG" | grep -qiE 'permission denied|authentication failure|no such identity|could not resolve|disconnect|connection refused|connection timed out|connection closed|operation timed out'; then
  at "pkill -f operator1@ 2>/dev/null; true" >/dev/null 2>&1
  echo "[$SCEN] SETUP FAILED: operator1 did not authenticate to the jump host, so"
  echo "  the SOCKS-refusal result is not attributable to forwarding policy."
  echo "  ssh log:"; echo "$DLOG" | sed -n '1,3p' | sed 's/^/    /'
  exit 2
fi
VIA=$(at "curl -s -m6 --socks5-hostname 127.0.0.1:1080 http://$PLC:8080/ -o /dev/null -w '%{http_code}' 2>/dev/null || echo socks-failed")
at "sed -n '1,2p' /tmp/d 2>/dev/null; pkill -f operator1@ 2>/dev/null; true" | sed 's/^/  ssh: /'
echo "  via-socks http=$VIA"
echo "$VIA" | grep -qE '^(200|30.)' && worked "SOCKS pivot reached OT :8080"
blocked "dynamic -D refused / PermitOpen confines forwarding (no OT pivot)"
