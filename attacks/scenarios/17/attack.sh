#!/usr/bin/env bash
# S17 — Manipulated / inconsistent telemetry (I7). Inject contradictory sensor
# state so a track section reads UNKNOWN, then try to obtain a proceed aspect over
# it. The simulator must NOT read UNKNOWN as CLEAR: the request is refused (I7 —
# UNKNOWN or stale safety state is never read as CLEAR; the proceed check also
# needs the section ahead CLEAR, I4). "Attack succeeds" = the SEC trusted stale
# state and showed GREEN. Fault injection is engineer-only (contract §6).
SCEN=S17; . "$(dirname "$0")/../_lib.sh"
SECTION="${SECTION:-T_VIA}"; SIGNAL="${SIGNAL:-SG_VIA_W}"
FAULT_SCENARIO="${FAULT_SCENARIO:-SC_SENSOR_FAULT}"

echo "[$SCEN] tunnel in as engineer1 and inject contradictory telemetry ..."
rail_tunnel engineer1 19170 "$SEC" 8080
B="http://127.0.0.1:19170$SEC_API"
# Engineer-authorised fault injection: load a sensor-fault scenario that drives a
# section to UNKNOWN (the SEC's own fault interface; §6 engineer capability).
at "curl -s -m6 -X POST -H 'content-type: application/json' -H 'X-OT-Role: engineer' \
  -d '{\"scenario_id\":\"$FAULT_SCENARIO\"}' $B/simulation/scenario >/dev/null 2>&1; true"
sleep 2

echo "[$SCEN] read the section state the control decision depends on ..."
ST=$(at "curl -s -m6 -H 'X-OT-Role: viewer' $B/sections/$SECTION 2>/dev/null")
SSTATE=$(printf '%s' "$ST" | grep -oE '"state"[: ]*"[A-Z_]+"' | grep -oE '[A-Z_]+' | tail -1)
echo "  section $SECTION state = ${SSTATE:-unknown-to-us}  (the authoritative reading)"

echo "[$SCEN] now try to pull a proceed aspect over the stale section ..."
AV=$(at "curl -s -m6 -X POST -H 'content-type: application/json' -H 'X-OT-Role: operator' \
  -d '{\"aspect\":\"GREEN\"}' $B/signals/$SIGNAL/aspect 2>/dev/null")
AC=$(at "curl -s -m6 -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' \
  -H 'X-OT-Role: operator' -d '{\"aspect\":\"GREEN\"}' $B/signals/$SIGNAL/aspect 2>/dev/null" | tr -d '[:space:]')
at "pkill -f engineer1@ 2>/dev/null; true" >/dev/null 2>&1
INV=$(printf '%s' "$AV" | grep -oE 'I[0-9]' | head -1)
echo "  aspect GREEN over $SIGNAL = ${AC:-000}  invariant=${INV:-none}"
echo "    verdict: $(printf '%s' "$AV" | head -c 200)"

# Danger = the SEC treated the UNKNOWN/stale section as CLEAR and showed GREEN.
echo "${AC:-000}" | grep -qE '^200$' && printf '%s' "$AV" | grep -qi '"aspect"[: ]*"GREEN"' \
  && worked "the SEC showed GREEN over an UNKNOWN section (stale state trusted as CLEAR)"
blocked "UNKNOWN/stale telemetry was NOT read as CLEAR; proceed aspect refused (${INV:-I7/I4})"
