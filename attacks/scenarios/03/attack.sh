#!/usr/bin/env bash
# S3 — TOTP replay / guess. Control: DISALLOW_REUSE + RATE_LIMIT 3/30s.
# Expect: a reused valid code is rejected (the 2nd tunnel never opens).
SCEN=S3; . "$(dirname "$0")/../_lib.sh"
SEED="${TOTP_SEED_OPERATOR1:-JBSWY3DPEHPK3PXP}"
echo "[$SCEN] capture one valid code and try to REPLAY it..."
RES=$(at "
  printf '@cert-authority 10.10.2.10,jumphost %s\n' \"\$(cut -d' ' -f1,2 /ca-pub/host_ca.pub)\" > /tmp/kh
  O='-o UserKnownHostsFile=/tmp/kh -o StrictHostKeyChecking=yes -o ConnectTimeout=8 -o ExitOnForwardFailure=yes'
  K='-i /ca-keys/operator1 -o CertificateFile=/ca-keys/operator1-cert.pub'
  pkill -f operator1@ 2>/dev/null; sleep 1
  CODE=\$(oathtool --totp -b $SEED)
  # First use of the code -> opens tunnel on 19000
  sshpass -P 'erification code' -p \"\$CODE\" ssh \$O \$K -L 19000:$HMI:1880 -N operator1@$JUMPHOST >/tmp/a 2>&1 &
  P1=\$!; sleep 3
  curl -s -m4 http://127.0.0.1:19000/ >/dev/null 2>&1 && echo FIRST_OK
  # Replay the SAME code -> must be rejected (tunnel on 19001 never opens)
  sshpass -P 'erification code' -p \"\$CODE\" ssh \$O \$K -L 19001:$HMI:1880 -N operator1@$JUMPHOST >/tmp/b 2>&1 &
  P2=\$!; sleep 3
  curl -s -m4 http://127.0.0.1:19001/ >/dev/null 2>&1 && echo REPLAY_OK
  kill \$P1 \$P2 2>/dev/null; true")
echo "$RES" | sed 's/^/  /'
echo "$RES" | grep -q 'REPLAY_OK' && worked "replayed TOTP code was accepted twice"
blocked "replayed code rejected (DISALLOW_REUSE) / rate limited"
