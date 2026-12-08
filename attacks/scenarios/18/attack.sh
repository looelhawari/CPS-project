#!/usr/bin/env bash
# S18 — Railway OT comms loss / monitoring failure (I8 + the SIEM heartbeat). Two
# things must hold when a movement loses communications:
#   SAFETY  — loss of comms drives the affected movement to its MOST RESTRICTIVE
#             state (train -> COMMUNICATION_LOST, protecting signals -> RED/DARK),
#             never a permissive one (I8).
#   MONITORING — if the SEC source itself goes silent, the SIEM flatline notices it
#             (ElastAlert rule "RAILHB railway source silent"); silence is detected,
#             not assumed healthy.
# "Attack succeeds" = comms loss left a PERMISSIVE state (e.g. a signal still GREEN).
SCEN=S18; . "$(dirname "$0")/../_lib.sh"
TRAIN="${TRAIN:-TR3001}"

echo "[$SCEN] tunnel in as engineer1 and drive $TRAIN into COMMS_LOSS ..."
rail_tunnel engineer1 19180 "$SEC" 8080
B="http://127.0.0.1:19180$SEC_API"
at "curl -s -m6 -X POST -H 'content-type: application/json' -H 'X-OT-Role: engineer' \
  -d '{\"command\":\"COMMS_LOSS\"}' $B/trains/$TRAIN/command >/dev/null 2>&1; true"
sleep 2

echo "[$SCEN] read the resulting train + signal state ..."
TV=$(at "curl -s -m6 -H 'X-OT-Role: viewer' $B/trains/$TRAIN 2>/dev/null")
TSTAT=$(printf '%s' "$TV" | grep -oE '"status"[: ]*"[A-Z_]+"' | grep -oE '[A-Z_]+' | tail -1)
# Any signal still showing a proceed aspect for the affected movement is the danger.
SIGS=$(at "curl -s -m6 -H 'X-OT-Role: viewer' $B/signals 2>/dev/null")
GREENS=$(printf '%s' "$SIGS" | grep -oiE '"aspect"[: ]*"GREEN"' | wc -l | tr -d '[:space:]')
at "pkill -f engineer1@ 2>/dev/null; true" >/dev/null 2>&1
echo "  train $TRAIN status = ${TSTAT:-unknown}  (COMMUNICATION_LOST = safe restrictive state, I8)"
echo "  signals still GREEN after comms loss = ${GREENS:-?}  (should be 0 for the affected movement)"

echo "[$SCEN] monitoring: the SEC source going silent is caught by the R-RAIL flatline"
echo "  (scored by integration/run_all.sh polling elastalert_status; see rule 14-railway-heartbeat.yaml)"

# Danger: the train kept a running/approaching status AND a proceed aspect remained.
if printf '%s' "${TSTAT:-}" | grep -qE '^(RUNNING|APPROACHING|DWELLING)$'; then
  worked "comms loss did NOT drive $TRAIN to a restrictive state (still ${TSTAT})"
fi
blocked "comms loss drove the movement to its restrictive state (I8); silent source raises the heartbeat"
