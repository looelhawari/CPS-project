#!/bin/bash
# ca/ca/setup_ca.sh (owner: M2) — one-time PKI init, run inside the ca container:
#   docker compose -f ca/compose.ca.yaml run --rm ca /usr/local/bin/setup_ca.sh
# Generates the user + host CAs, the jump host's host key, signs that host key,
# and publishes ONLY the public material (+ the host key, which belongs to the
# jump host) into /ca/pub for the jump host to pick up over the read-only volume.
set -euo pipefail
cd /ca
mkdir -p pub keys jit

# Two separate CAs: one authorizes USER certs, one signs the HOST key.
[ -f user_ca ] || ssh-keygen -t ed25519 -f user_ca -N '' -C 'OT user CA'
[ -f host_ca ] || ssh-keygen -t ed25519 -f host_ca -N '' -C 'OT host CA'

# The jump host's own host key (generated here, delivered via the pub exchange).
[ -f ssh_host_ed25519_key ] || ssh-keygen -t ed25519 -f ssh_host_ed25519_key -N '' -C 'jumphost host key'

# Sign the host key so clients trust the jump host via the host CA (no TOFU).
ssh-keygen -s host_ca -I jumphost -h -n jumphost,10.10.2.10 -V -1d:+52w ssh_host_ed25519_key.pub

# Publish public material + the host key(+cert) for the jump host.
cp user_ca.pub host_ca.pub pub/
cp ssh_host_ed25519_key ssh_host_ed25519_key.pub ssh_host_ed25519_key-cert.pub pub/

# Grant ledger + grant log the jump host will tail into auth.log.
[ -f jit/grants.csv ] || echo "user,ticket,start,end,approver" > jit/grants.csv
touch jit/jit.log

chmod 600 user_ca host_ca ssh_host_ed25519_key
echo "[ca] PKI ready. Public CA + host cert published to /ca/pub:"
ls -1 pub
echo "[ca] client known_hosts line (@cert-authority):"
echo "@cert-authority 10.10.2.10,jumphost $(cat host_ca.pub)"
