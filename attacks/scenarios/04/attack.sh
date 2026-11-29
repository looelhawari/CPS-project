#!/usr/bin/env bash
# S4 — SOCKS pivot (ssh -D) into OT. Control: AllowTcpForwarding local + PermitOpen.
# Expect: dynamic forwarding refused; no OT pivot.
SCEN=S4; . "$(dirname "$0")/../_lib.sh"
echo "[$SCEN] open a SOCKS proxy through operator1 and scan OT via it..."
RES=$(at "
  printf '@cert-authority 10.10.2.10,jumphost %s\n' \"\$(cut -d' ' -f1,2 /ca-pub/host_ca.pub)\" > /tmp/kh
  O='-o UserKnownHostsFile=/tmp/kh -o StrictHostKeyChecking=yes -o ConnectTimeout=8'
  K='-i /ca-keys/operator1 -o CertificateFile=/ca-keys/operator1-cert.pub'
  pkill -f operator1@ 2>/dev/null; sleep 1
  CODE=\$(oathtool --totp -b ${TOTP_SEED_OPERATOR1:-JBSWY3DPEHPK3PXP})
  sshpass -P 'erification code' -p \"\$CODE\" ssh \$O \$K -D 1080 -N operator1@$JUMPHOST >/tmp/d 2>&1 &
  P=\$!; sleep 3
  curl -s -m6 --socks5-hostname 127.0.0.1:1080 http://$PLC:8080/ -o /dev/null -w 'via-socks:%{http_code}\n' 2>/dev/null || echo 'socks-failed'
  kill \$P 2>/dev/null; sed -n '1,2p' /tmp/d 2>/dev/null; true")
echo "$RES" | sed 's/^/  /'
echo "$RES" | grep -qE 'via-socks:(200|30.)' && worked "SOCKS pivot reached OT :8080"
blocked "dynamic -D refused / PermitOpen confines forwarding (no OT pivot)"
