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
VIA=$(at "curl -s -m6 --socks5-hostname 127.0.0.1:1080 http://$PLC:8080/ -o /dev/null -w '%{http_code}' 2>/dev/null || echo socks-failed")
at "sed -n '1,2p' /tmp/d 2>/dev/null; pkill -f operator1@ 2>/dev/null; true" | sed 's/^/  ssh: /'
echo "  via-socks http=$VIA"
echo "$VIA" | grep -qE '^(200|30.)' && worked "SOCKS pivot reached OT :8080"
blocked "dynamic -D refused / PermitOpen confines forwarding (no OT pivot)"
