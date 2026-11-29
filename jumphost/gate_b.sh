#!/usr/bin/env bash
# jumphost/gate_b.sh (owner: M2) — GATE B on the standalone bench.
# Proves: cert+TOTP login reaches the HMI through the forward; wrong code denied;
# no cert => no TOTP prompt; expired cert denied; and a tunnel left open past its
# JIT window is reaped within ~60s with a JIT-REVOKE line.
#
#   bash jumphost/gate_b.sh
set -uo pipefail
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'   # keep /container/paths intact on Git Bash
cd "$(dirname "$0")/.."                      # repo root
# Prefer the compose v2 plugin, fall back to standalone docker-compose.
if docker compose version >/dev/null 2>&1; then COMPOSE="docker compose"; else COMPOSE="docker-compose"; fi
CA="$COMPOSE -f ca/compose.ca.yaml"
DEV="$COMPOSE -f jumphost/compose.dev.yaml"
pass=0; fail=0
ok(){ echo "  [PASS] $*"; pass=$((pass+1)); }
no(){ echo "  [FAIL] $*"; fail=$((fail+1)); }
cexec(){ $DEV exec -T client sh -c "$1"; }
# Persistent tunnels must be launched with a DETACHED exec (-d); a backgrounded
# job inside `exec -T` holds the capture fd and loses output, and dies with the exec.
cexecd(){ $DEV exec -d client sh -c "$1"; }

echo "== GATE B: identity, cert+TOTP, JIT reaper =="

echo "-- 0. Build CA + issue certs --"
mkdir -p ca/store
$CA build >/dev/null 2>&1 || true
$CA run --rm ca /usr/local/bin/setup_ca.sh            >/dev/null 2>&1
$CA run --rm ca /usr/local/bin/enroll_key.sh operator1 480 >/dev/null 2>&1
$CA run --rm ca /usr/local/bin/enroll_key.sh vendor1   480 >/dev/null 2>&1
# An already-expired operator1 cert on a separate key, for the expired-cert test.
$CA run --rm ca bash -lc '
  ssh-keygen -t ed25519 -f /ca/keys/operator1exp -N "" -q 2>/dev/null || true
  ssh-keygen -s /ca/user_ca -I op-exp -n operator1 \
    -V 20200101000000:20200101010000 /ca/keys/operator1exp.pub' >/dev/null 2>&1
echo "   CA issued operator1, vendor1, operator1exp"

echo "-- 1. Bring up the bench --"
$DEV up -d --build >/dev/null 2>&1
sleep 6
$DEV ps --format '{{.Service}} {{.Status}}' 2>/dev/null | sed 's/^/   /'
# Build the client known_hosts with the host-CA (@cert-authority) line.
cexec 'printf "@cert-authority 10.10.2.10,jumphost %s\n" "$(cut -d" " -f1,2 /ca-pub/host_ca.pub)" > /work/known_hosts; echo kh-ready' >/dev/null 2>&1
SSHOPTS="-o UserKnownHostsFile=/work/known_hosts -o StrictHostKeyChecking=yes -o ConnectTimeout=10"

echo "-- 2. operator1: valid cert + correct TOTP -> tunnel reaches HMI --"
# Persistent -L tunnel via a detached exec, then curl through it in a separate exec.
cexec "pkill -f operator1@ 2>/dev/null; true" >/dev/null 2>&1
cexecd "
  CODE=\$(oathtool --totp -b JBSWY3DPEHPK3PXP)
  sshpass -P 'erification code' -p \"\$CODE\" ssh $SSHOPTS -o ExitOnForwardFailure=yes \
    -i /ca-keys/operator1 -o CertificateFile=/ca-keys/operator1-cert.pub \
    -L 18080:10.10.3.10:1880 -N operator1@10.10.2.10 >/tmp/e1 2>&1"
sleep 5
R=$(cexec "curl -s -m 5 http://127.0.0.1:18080/ || echo CURLFAIL")
cexec "pkill -f operator1@ 2>/dev/null; true" >/dev/null 2>&1
echo "   tunnel response: $(echo "$R" | tr -d '\r')"
echo "$R" | grep -q 'DUMMY-HMI-OK' && ok "cert+TOTP login + -L forward reached the HMI" \
  || no "operator1 could not reach HMI through the tunnel"

echo "-- 3. operator1: valid cert + WRONG code -> denied --"
sleep 1
R=$(cexec "
  sshpass -P 'erification code' -p '000000' ssh $SSHOPTS \
    -i /ca-keys/operator1 -o CertificateFile=/ca-keys/operator1-cert.pub \
    -o NumberOfPasswordPrompts=1 operator1@10.10.2.10 'echo IN' 2>&1 || true")
echo "$R" | grep -qiE 'denied|authentication failed' && ok "wrong TOTP code denied" \
  || no "wrong code was NOT denied: $(echo "$R"|tail -1)"

echo "-- 4. No certificate -> TOTP prompt never appears --"
R=$(cexec "ssh $SSHOPTS -o PubkeyAuthentication=no -o PreferredAuthentications=keyboard-interactive \
    -o NumberOfPasswordPrompts=1 operator1@10.10.2.10 'echo IN' 2>&1 || true")
echo "$R" | grep -qi 'verification code' && no "TOTP prompt appeared without a cert" \
  || ok "no cert => no TOTP prompt (factors are ANDed)"

echo "-- 5. Expired certificate -> denied at publickey --"
R=$(cexec "
  CODE=\$(oathtool --totp -b JBSWY3DPEHPK3PXP)
  sshpass -P 'erification code' -p \"\$CODE\" ssh $SSHOPTS \
    -i /ca-keys/operator1exp -o CertificateFile=/ca-keys/operator1exp-cert.pub \
    -o NumberOfPasswordPrompts=1 operator1@10.10.2.10 'echo IN' 2>&1 || true")
echo "$R" | grep -qiE 'denied|expired|not valid' && ok "expired cert denied" \
  || no "expired cert was NOT denied: $(echo "$R"|tail -1)"
$DEV exec -T jumphost sh -c 'grep -iE "Certificate invalid|expired" /var/log/jumphost/auth.log | tail -1' 2>/dev/null | sed 's/^/   auth.log: /'

echo "-- 6. Session reaper kills a tunnel left open past its JIT window --"
# 1-minute JIT grant for vendor1, open a -N tunnel, wait past the window.
$CA run --rm ca /usr/local/bin/sign_access.sh vendor1 TGATE 1 tester >/dev/null 2>&1
cexec "pkill -f vendor1@ 2>/dev/null; true" >/dev/null 2>&1
cexecd "
  CODE=\$(oathtool --totp -b MFRGGZDFMZTWQ2LK)
  sshpass -P 'erification code' -p \"\$CODE\" ssh $SSHOPTS -o ExitOnForwardFailure=yes \
    -i /ca-keys/vendor1 -o CertificateFile=/ca-keys/vendor1-cert.pub \
    -L 18090:10.10.3.20:8080 -N vendor1@10.10.2.10 >/tmp/ev 2>&1"
sleep 5
live_before=$($DEV exec -T jumphost sh -c 'pgrep -u vendor1 sshd | wc -l' 2>/dev/null | tr -d '[:space:]')
echo "   vendor1 sshd sessions right after login: ${live_before:-0}"
echo "   waiting ~95s for window expiry + reaper..."
sleep 95
live_after=$($DEV exec -T jumphost sh -c 'pgrep -u vendor1 sshd | wc -l' 2>/dev/null | tr -d '[:space:]')
echo "   vendor1 sshd sessions after window: ${live_after:-?}"
[ "${live_before:-0}" -ge 1 ] && [ "${live_after:-1}" -eq 0 ] && ok "reaper killed the expired-window tunnel" \
  || no "reaper did not kill the session (before=${live_before:-0} after=${live_after:-?})"
$DEV exec -T jumphost sh -c 'grep "JIT-REVOKE" /var/log/jumphost/auth.log | grep window_ended | tail -1' 2>/dev/null | sed 's/^/   auth.log: /' \
  && ok "JIT-REVOKE window_ended line present" || no "no JIT-REVOKE window_ended line"

echo "== GATE B result: $pass passed, $fail failed =="
[ "$fail" -eq 0 ]
