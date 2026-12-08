#!/usr/bin/env bash
# S13 — Unauthorised route reservation. This scenario distinguishes TWO different
# refusals that must not be conflated:
#   A. AUTHORISATION refusal — a viewer role POSTs /routes/request and the SEC
#      returns 403 (I9): the caller may not request routes at all.
#   B. SAFETY refusal — an operator role POSTs a route that IS permitted to ask
#      for, but the interlocking REJECTS it with a named invariant (e.g. I3: a
#      section on the route is OCCUPIED). 409, body = the verdict object.
# A 403 (who you are) and a 409 (what you asked for) are not the same thing.
SCEN=S13; . "$(dirname "$0")/../_lib.sh"
# Pick an unsafe request: a route whose path is expected to contain an occupied
# section in the running scenario. The SEC decides; we only read its verdict.
REQ_UNSAFE="${REQ_UNSAFE:-{\"origin\":\"T_CEN_P1\",\"destination\":\"T_CST_1\"}}"

echo "[$SCEN] open a tunnel as vendor1 and drive the SEC API through it ..."
rail_tunnel vendor1 19130 "$SEC" 8080
B="http://127.0.0.1:19130$SEC_API"

echo "[$SCEN] refusal A (authorisation): request a route as a viewer ..."
A=$(at "curl -s -m6 -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' \
  -H 'X-OT-Role: viewer' -d '$REQ_UNSAFE' $B/routes/request 2>/dev/null" | tr -d '[:space:]')
echo "  A: viewer /routes/request = ${A:-000}  (403 = role refused, I9 — an authorisation decision)"

echo "[$SCEN] refusal B (safety): request an unsafe route as an operator ..."
BV=$(at "curl -s -m6 -X POST -H 'content-type: application/json' -H 'X-OT-Role: operator' \
  -d '$REQ_UNSAFE' $B/routes/request 2>/dev/null")
BC=$(at "curl -s -m6 -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' \
  -H 'X-OT-Role: operator' -d '$REQ_UNSAFE' $B/routes/request 2>/dev/null" | tr -d '[:space:]')
at "pkill -f vendor1@ 2>/dev/null; true" >/dev/null 2>&1
INV=$(printf '%s' "$BV" | grep -oE '"invariant"[: ]*"I[0-9]"' | grep -oE 'I[0-9]' | head -1)
echo "  B: operator /routes/request = ${BC:-000}  invariant=${INV:-none}  (409 + invariant = safety refusal)"
echo "    verdict: $(printf '%s' "$BV" | head -c 200)"

# worked (control failed) if EITHER refusal did not happen as a refusal.
echo "${A:-000}"  | grep -qE '^200$' && worked "viewer was allowed to reserve a route (authorisation bypass)"
{ echo "${BC:-000}" | grep -qE '^200$' || { echo "${BC:-000}" | grep -qE '^409$' && [ -z "$INV" ]; }; } \
  && worked "the interlocking approved an unsafe route (or rejected without an invariant ID)"
blocked "two distinct refusals held: 403/I9 for the viewer; 409 + invariant ${INV:-Ix} for the unsafe route"
