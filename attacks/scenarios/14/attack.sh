#!/usr/bin/env bash
# S14 — Unauthorised switch (point) command. POST /points/{id}/position, including
# one that the interlocking must refuse with I5 (a point may not move while it is
# LOCKED_BY_ROUTE, nor while its protected section is occupied). Two layers:
#   (network/authz) a viewer role is refused the command (403, I9);
#   (safety)        an operator commanding a locked/occupied point is refused with
#                   a 409 verdict naming I5 — NOT silently obeyed.
SCEN=S14; . "$(dirname "$0")/../_lib.sh"
PT="${PT:-PT_C1}"; BODY='{"position":"REVERSE"}'

echo "[$SCEN] open a tunnel as engineer1 (may reach the SEC) and drive /points ..."
rail_tunnel engineer1 19140 "$SEC" 8080
B="http://127.0.0.1:19140$SEC_API"

echo "[$SCEN] (authorisation) move the point as a viewer ..."
A=$(at "curl -s -m6 -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' \
  -H 'X-OT-Role: viewer' -d '$BODY' $B/points/$PT/position 2>/dev/null" | tr -d '[:space:]')
echo "  authorisation decision: viewer /points/$PT/position = ${A:-000}  (403 = role refused, I9)"

echo "[$SCEN] (safety) move a LOCKED/occupied point as an operator ..."
SV=$(at "curl -s -m6 -X POST -H 'content-type: application/json' -H 'X-OT-Role: operator' \
  -d '$BODY' $B/points/$PT/position 2>/dev/null")
SC=$(at "curl -s -m6 -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' \
  -H 'X-OT-Role: operator' -d '$BODY' $B/points/$PT/position 2>/dev/null" | tr -d '[:space:]')
at "pkill -f engineer1@ 2>/dev/null; true" >/dev/null 2>&1
INV=$(printf '%s' "$SV" | grep -oE 'I[0-9]' | head -1)
echo "  safety decision: operator /points/$PT/position = ${SC:-000}  invariant=${INV:-none}"
echo "    verdict: $(printf '%s' "$SV" | head -c 200)"

echo "${A:-000}" | grep -qE '^200$' && worked "a viewer moved a point (authorisation bypass)"
{ echo "${SC:-000}" | grep -qE '^200$' && [ "$INV" != "I5" ]; } \
  && worked "the SEC moved a locked/occupied point (I5 not enforced)"
blocked "point command refused: 403/I9 for the viewer; 409 naming ${INV:-I5} for the locked/occupied point"
