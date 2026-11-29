#!/bin/bash
# ca/ca/enroll_key.sh (owner: M2) — generate a client keypair for USER and issue
# a certificate valid for MINUTES (default 480 = an 8h shift). vendor1 is left to
# the JIT path (sign_access.sh) with a 60-minute window.
#   docker compose -f ca/compose.ca.yaml run --rm ca \
#       /usr/local/bin/enroll_key.sh engineer1 480
set -euo pipefail
USER="${1:?usage: enroll_key.sh USER [MINUTES]}"
MINS="${2:-480}"
cd /ca
mkdir -p keys

# One keypair per user (the private key is handed to that user's client box).
[ -f "keys/${USER}" ] || ssh-keygen -t ed25519 -f "keys/${USER}" -N '' -C "${USER} client key"

# Sign it: principal = USER, window = -1m..+MINS (the -1m absorbs clock skew so a
# just-issued cert is never "not yet valid").
ssh-keygen -s user_ca -I "${USER}-$(date +%s)" -n "$USER" -V "-1m:+${MINS}m" "keys/${USER}.pub"

echo "[ca] issued keys/${USER}-cert.pub (valid ${MINS}m):"
ssh-keygen -L -f "keys/${USER}-cert.pub" | sed -n '1,12p'
