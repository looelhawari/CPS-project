#!/bin/bash
# ca/ca/sign_access.sh (owner: M2) — JIT access: issue a time-boxed certificate,
# record the grant, and log the EXACT contract line. Approval = a human running
# this with a ticket and an approver name.
#   docker compose -f ca/compose.ca.yaml run --rm ca \
#       /usr/local/bin/sign_access.sh vendor1 TICKET42 60 alice
set -euo pipefail
USER="${1:?usage: sign_access.sh USER TICKET MINUTES APPROVER}"
TICKET="${2:?ticket required}"
MINS="${3:?minutes required}"
APPROVER="${4:?approver required}"
cd /ca
PUB="keys/${USER}.pub"
[ -f "$PUB" ] || { echo "no pubkey for $USER — run enroll_key.sh $USER first"; exit 1; }

START=$(date +%s); END=$((START + MINS*60))
# The certificate validity window IS the JIT window.
ssh-keygen -s user_ca -I "${USER}-${TICKET}" -n "$USER" -V "-1m:+${MINS}m" "$PUB"

# Machine-readable ledger (the reaper reads this) ...
echo "${USER},${TICKET},${START},${END},${APPROVER}" >> jit/grants.csv
# ... and the exact JIT-GRANT line, into a file the jump host tails into auth.log.
printf '%s jumphost jit: JIT-GRANT user=%s ticket=%s mins=%s approver=%s exp=%s\n' \
    "$(date '+%b %e %H:%M:%S')" "$USER" "$TICKET" "$MINS" "$APPROVER" "$END" >> jit/jit.log

echo "[ca] issued ${USER}-cert.pub valid ${MINS}m (ticket ${TICKET}, approved by ${APPROVER}, exp ${END})"
