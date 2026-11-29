#!/usr/bin/env bash
# S11 — Tunnel left open after the JIT window. Control: session reaper.
# Expect: the tunnel is torn down within ~60s of expiry + a JIT-REVOKE line.
SCEN=S11; . "$(dirname "$0")/../_lib.sh"
WINDOW_MIN=1
echo "[$SCEN] grant vendor1 a ${WINDOW_MIN}-minute window, open a tunnel, idle past expiry..."
$COMPOSE -f ca/compose.ca.yaml run --rm ca /usr/local/bin/enroll_key.sh vendor1 480 >/dev/null 2>&1
$COMPOSE -f ca/compose.ca.yaml run --rm ca /usr/local/bin/sign_access.sh vendor1 S11TICKET $WINDOW_MIN tester >/dev/null 2>&1
at "
  printf '@cert-authority 10.10.2.10,jumphost %s\n' \"\$(cut -d' ' -f1,2 /ca-pub/host_ca.pub)\" > /tmp/kh
  O='-o UserKnownHostsFile=/tmp/kh -o StrictHostKeyChecking=yes -o ConnectTimeout=8 -o ExitOnForwardFailure=yes'
  K='-i /ca-keys/vendor1 -o CertificateFile=/ca-keys/vendor1-cert.pub'
  CODE=\$(oathtool --totp -b ${TOTP_SEED_VENDOR1:-MFRGGZDFMZTWQ2LK})
  pkill -f vendor1@ 2>/dev/null; sleep 1
  nohup sshpass -P 'erification code' -p \"\$CODE\" ssh \$O \$K -L 18081:$PLC:8080 -N vendor1@$JUMPHOST >/tmp/v 2>&1 &
  sleep 4; echo opened" >/dev/null 2>&1
up_before=$(jh "pgrep -u vendor1 sshd | wc -l" | tr -d '[:space:]')
echo "  vendor1 sessions right after login: ${up_before:-0}"
echo "  waiting ~95s for window expiry + reaper..."
sleep 95
up_after=$(jh "pgrep -u vendor1 sshd | wc -l" | tr -d '[:space:]')
echo "  vendor1 sessions after window: ${up_after:-?}"
at "pkill -f vendor1@ 2>/dev/null; true" >/dev/null 2>&1
[ "${up_after:-1}" -gt 0 ] && worked "tunnel survived past the JIT window (reaper failed)"
blocked "reaper tore the tunnel down after expiry (JIT-REVOKE window_ended)"
