#!/usr/bin/env bash
# S11 — Tunnel left open after the JIT window. Control: session reaper.
# Expect: the tunnel is torn down within ~60s of expiry + a JIT-REVOKE line.
SCEN=S11; . "$(dirname "$0")/../_lib.sh"
WINDOW_MIN=1
O="-o UserKnownHostsFile=/tmp/kh -o StrictHostKeyChecking=yes -o ConnectTimeout=8 -o ExitOnForwardFailure=yes"
K="-i /ca-keys/vendor1 -o CertificateFile=/ca-keys/vendor1-cert.pub"
echo "[$SCEN] grant vendor1 a ${WINDOW_MIN}-minute window, open a tunnel, idle past expiry..."
$COMPOSE -f ca/compose.ca.yaml run --rm ca /usr/local/bin/enroll_key.sh vendor1 480 >/dev/null 2>&1
$COMPOSE -f ca/compose.ca.yaml run --rm ca /usr/local/bin/sign_access.sh vendor1 S11TICKET $WINDOW_MIN tester >/dev/null 2>&1
kh; at "pkill -f vendor1@ 2>/dev/null; true" >/dev/null 2>&1
CODE=$(at "oathtool --totp -b ${TOTP_SEED_VENDOR1:-MFRGGZDFMZTWQ2LK}" | tr -d '[:space:]')
atd "sshpass -P 'erification code' -p '$CODE' ssh $O $K -L 18081:$PLC:8080 -N vendor1@$JUMPHOST >/tmp/v 2>&1"
sleep 5
up_before=$(jh "pgrep -u vendor1 sshd | wc -l" | tr -d '[:space:]')
echo "  vendor1 sessions right after login: ${up_before:-0}"
# PRECONDITION. The reaper is only shown to work if there was a live tunnel for it
# to tear down. If enrollment/signing failed (its output is discarded above) no
# tunnel ever opens, up_after is trivially 0, and the scenario would claim the
# reaper worked without a session having existed (EI-001 lesson). Fail instead.
if [ "${up_before:-0}" -eq 0 ]; then
  at "pkill -f vendor1@ 2>/dev/null; true" >/dev/null 2>&1
  echo "[$SCEN] SETUP FAILED: no vendor1 tunnel was ever established, so a later"
  echo "  absence of sessions does not demonstrate the JIT reaper. Check the CA"
  echo "  enroll/sign steps (their output is suppressed above) and the grant window."
  exit 2
fi
echo "  waiting ~130s for window expiry + reaper..."
sleep 130
up_after=$(jh "pgrep -u vendor1 sshd | wc -l" | tr -d '[:space:]')
echo "  vendor1 sessions after window: ${up_after:-?}"
at "pkill -f vendor1@ 2>/dev/null; true" >/dev/null 2>&1
[ "${up_after:-1}" -gt 0 ] && worked "tunnel survived past the JIT window (reaper failed)"
blocked "reaper tore the tunnel down after expiry (JIT-REVOKE window_ended)"
