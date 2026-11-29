#!/bin/bash
# ca/revoke.sh (owner: M2) — early revocation, run ON THE JUMP HOST (it touches
# /etc/ssh/revoked_keys). Adds the user's issued cert to the revoked list so sshd
# refuses it on the next connection, and logs the EXACT manual-revoke line.
#   docker compose exec jumphost /usr/local/bin/revoke.sh vendor1
set -euo pipefail
USER="${1:?usage: revoke.sh USER}"
CERT="/ca-keys/${USER}-cert.pub"       # ca/store/keys mounted read-only here
[ -f "$CERT" ] || CERT="/ca-keys/${USER}.pub"
[ -f "$CERT" ] || { echo "no key/cert for $USER under /ca-keys"; exit 1; }

cat "$CERT" >> /etc/ssh/revoked_keys
logger -t jit "JIT-REVOKE user=${USER} reason=manual" 2>/dev/null || true
printf '%s jumphost jit: JIT-REVOKE user=%s reason=manual\n' \
    "$(date '+%b %e %H:%M:%S')" "$USER" >> /var/log/jumphost/auth.log
echo "[jit] revoked $USER (added to /etc/ssh/revoked_keys)"
