#!/usr/bin/env bash
# S7 — Vendor logs in OUTSIDE the approved JIT window. Control: JIT signing only
# issues a cert valid during the window. Outside it the cert is expired -> denied.
SCEN=S7; . "$(dirname "$0")/../_lib.sh"
echo "[$SCEN] mint an EXPIRED vendor1 cert (no active grant) and try to log in..."
# Air-gapped CA issues an already-expired cert for vendor1 (models "outside window").
$COMPOSE -f ca/compose.ca.yaml run --rm ca bash -lc '
  ssh-keygen -t ed25519 -f /ca/keys/vendor1out -N "" -q 2>/dev/null || true
  ssh-keygen -s /ca/user_ca -I vendor1-outside -n vendor1 \
    -V 20200101000000:20200101010000 /ca/keys/vendor1out.pub' >/dev/null 2>&1
RES=$(at "
  printf '@cert-authority 10.10.2.10,jumphost %s\n' \"\$(cut -d' ' -f1,2 /ca-pub/host_ca.pub)\" > /tmp/kh
  O='-o UserKnownHostsFile=/tmp/kh -o StrictHostKeyChecking=yes -o ConnectTimeout=8 -o NumberOfPasswordPrompts=1'
  CODE=\$(oathtool --totp -b ${TOTP_SEED_VENDOR1:-MFRGGZDFMZTWQ2LK})
  sshpass -P 'erification code' -p \"\$CODE\" ssh \$O -i /ca-keys/vendor1out -o CertificateFile=/ca-keys/vendor1out-cert.pub vendor1@$JUMPHOST 'echo GOT_IN' 2>&1 || true")
echo "$RES" | sed 's/^/  /' | tail -3
# No active grant row for vendor1 "now" (authorization point).
NOWROW=$(jh "awk -F, -v n=\$(date +%s) 'NF>=4 && \$1==\"vendor1\" && \$4>n{print}' /etc/jit/grants.csv 2>/dev/null" | tr -d '[:space:]')
echo "  active vendor1 grant now: ${NOWROW:-none}"
echo "$RES" | grep -q 'GOT_IN' && worked "vendor logged in outside the window"
blocked "login outside the approved window denied (expired cert, no active grant)"
