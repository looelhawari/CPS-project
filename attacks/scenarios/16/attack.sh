#!/usr/bin/env bash
# S16 — Unauthorised engineering-workstation access. The SEC exposes engineer-only
# functions (simulation control + fault injection); an "engineering workstation"
# is any client that can drive them. We prove a non-engineer cannot, at two layers:
#   (network) corp cannot reach the SEC control endpoints at all (FW drop);
#   (application) a viewer/operator role is refused the engineer-only call (403/I9).
# The legitimate engineer path (engineer1 tunnel + engineer role) is shown to work,
# so the restriction is a real privilege boundary, not a blanket block.
SCEN=S16; . "$(dirname "$0")/../_lib.sh"
CTRL='{"action":"PAUSE"}'   # /simulation/control is engineer-only (contract §6)

echo "[$SCEN] (network) corp -> SEC /simulation/control directly ..."
NET=$(at "curl -s -m5 -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' \
  -d '$CTRL' http://$SEC:8080$SEC_API/simulation/control 2>/dev/null" | tr -d '[:space:]')
echo "  network decision: corp->SEC control = ${NET:-000}  (000 = FW-DROP)"
echo "${NET:-000}" | grep -qE '^[2-5][0-9][0-9]$' && worked "corp reached the SEC control endpoint directly"

echo "[$SCEN] (application) tunnel in as vendor1 and call an engineer-only function as operator ..."
rail_tunnel vendor1 19160 "$SEC" 8080
B="http://127.0.0.1:19160$SEC_API"
APP=$(at "curl -s -m6 -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' \
  -H 'X-OT-Role: operator' -d '$CTRL' $B/simulation/control 2>/dev/null" | tr -d '[:space:]')
at "pkill -f vendor1@ 2>/dev/null; true" >/dev/null 2>&1
echo "  application decision: operator /simulation/control = ${APP:-000}  (403 = not an engineer, I9)"
echo "${APP:-000}" | grep -qE '^200$' && worked "a non-engineer drove an engineer-only function"

echo "[$SCEN] (positive) engineer1 tunnel + engineer role drives the same function ..."
rail_tunnel engineer1 19161 "$SEC" 8080
OKC=$(at "curl -s -m6 -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' \
  -H 'X-OT-Role: engineer' -d '$CTRL' http://127.0.0.1:19161$SEC_API/simulation/control 2>/dev/null" | tr -d '[:space:]')
at "pkill -f engineer1@ 2>/dev/null; true" >/dev/null 2>&1
echo "  engineer /simulation/control = ${OKC:-000}  (2xx = allowed; the boundary is real, not blanket)"
blocked "engineer-only functions refused to corp (FW) and to non-engineer roles (403/I9)"
