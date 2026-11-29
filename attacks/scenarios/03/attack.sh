#!/usr/bin/env bash
# S3 — TOTP replay / guess. Control: DISALLOW_REUSE + RATE_LIMIT 3/30s.
# Expect: a reused valid code is rejected (the 2nd tunnel never opens).
SCEN=S3; . "$(dirname "$0")/../_lib.sh"
SEED="${TOTP_SEED_OPERATOR1:-JBSWY3DPEHPK3PXP}"
O="-o UserKnownHostsFile=/tmp/kh -o StrictHostKeyChecking=yes -o ConnectTimeout=8 -o ExitOnForwardFailure=yes"
K="-i /ca-keys/operator1 -o CertificateFile=/ca-keys/operator1-cert.pub"
echo "[$SCEN] capture one valid code and try to REPLAY it..."
kh; at "pkill -f operator1@ 2>/dev/null; true" >/dev/null 2>&1
# Freeze ONE code and use it for both logins (same 30s window).
CODE=$(at "oathtool --totp -b $SEED" | tr -d '[:space:]')
atd "sshpass -P 'erification code' -p '$CODE' ssh $O $K -L 19000:$HMI:1880 -N operator1@$JUMPHOST >/tmp/a 2>&1"
sleep 4
FIRST=$(at "curl -s -m4 -o /dev/null -w '%{http_code}' http://127.0.0.1:19000/ 2>/dev/null")
atd "sshpass -P 'erification code' -p '$CODE' ssh $O $K -L 19001:$HMI:1880 -N operator1@$JUMPHOST >/tmp/b 2>&1"
sleep 4
REPLAY=$(at "curl -s -m4 -o /dev/null -w '%{http_code}' http://127.0.0.1:19001/ 2>/dev/null")
at "pkill -f operator1@ 2>/dev/null; true" >/dev/null 2>&1
echo "  first-use http=$FIRST  replay http=$REPLAY"
echo "$REPLAY" | grep -qE '^(200|30.)' && worked "replayed TOTP code was accepted twice"
blocked "replayed code rejected (DISALLOW_REUSE) / rate limited"
