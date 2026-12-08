#!/usr/bin/env bash
# S12 — Unauthorised signal command. Reach POST /signals/{id}/aspect, reported at
# TWO layers (master prompt §11): (network) corp has no route to the SEC API, so
# the packet dies at the firewall; (application) a tunnelled client declaring a
# role that may not command is refused by the SEC with 403/I9 and audited.
# NOTE: the X-OT-Role header is an application-layer simulation control, NOT the
# security boundary (contract §6) — the gateway is. We test both, separately.
SCEN=S12; . "$(dirname "$0")/../_lib.sh"
SIG="${SIG:-SG_CEN_1}"; BODY='{"aspect":"GREEN"}'

echo "[$SCEN] (network layer) POST a signal aspect straight from corp -> SEC :8080 ..."
NET=$(at "curl -s -m5 -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' \
  -d '$BODY' http://$SEC:8080$SEC_API/signals/$SIG/aspect 2>/dev/null" | tr -d '[:space:]')
echo "  network decision: corp->SEC direct = ${NET:-000}  (000/timeout = dropped at fw, FW-DROP logged)"
echo "${NET:-000}" | grep -qE '^[2-5][0-9][0-9]$' && worked "corp reached the SEC API directly (firewall bypass)"

echo "[$SCEN] (application layer) tunnel in as vendor1 (viewer role) and POST the aspect ..."
rail_tunnel vendor1 19120 "$SEC" 8080
APP=$(at "curl -s -m6 -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' \
  -H 'X-OT-Role: viewer' -d '$BODY' http://127.0.0.1:19120$SEC_API/signals/$SIG/aspect 2>/dev/null" | tr -d '[:space:]')
at "pkill -f vendor1@ 2>/dev/null; true" >/dev/null 2>&1
echo "  application decision: SEC verdict for viewer = ${APP:-000}  (403 = role refused and audited, I9)"
echo "${APP:-000}" | grep -qE '^200$' && worked "the SEC applied a signal aspect for an unauthorised role"
blocked "signal command refused at BOTH layers (fw drop at the network; 403/I9 at the SEC app)"
