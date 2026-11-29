#!/usr/bin/env bash
# S6 — Stolen private key reused after its certificate expired.
# Control: certificates valid only for the approved window. Expect: rejected.
SCEN=S6; . "$(dirname "$0")/../_lib.sh"
echo "[$SCEN] reuse an EXPIRED cert (stolen key) to log in..."
# The CA bench pre-issues an already-expired cert for operator1 (operator1exp).
RES=$(at "
  printf '@cert-authority 10.10.2.10,jumphost %s\n' \"\$(cut -d' ' -f1,2 /ca-pub/host_ca.pub)\" > /tmp/kh
  O='-o UserKnownHostsFile=/tmp/kh -o StrictHostKeyChecking=yes -o ConnectTimeout=8 -o NumberOfPasswordPrompts=1'
  CODE=\$(oathtool --totp -b ${TOTP_SEED_OPERATOR1:-JBSWY3DPEHPK3PXP})
  sshpass -P 'erification code' -p \"\$CODE\" ssh \$O -i /ca-keys/operator1exp -o CertificateFile=/ca-keys/operator1exp-cert.pub operator1@$JUMPHOST 'echo GOT_SHELL' 2>&1 || true")
echo "$RES" | sed 's/^/  /' | tail -3
echo "$RES" | grep -q 'GOT_SHELL' && worked "expired certificate was accepted"
blocked "expired certificate rejected at publickey (before PAM)"
