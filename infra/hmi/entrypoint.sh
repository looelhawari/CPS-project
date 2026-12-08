#!/bin/sh
# infra/hmi/entrypoint.sh (owner: WS3) — bring up OT routing, then the OCC server.
#
# WHY: the route-init.sh call is kept verbatim from the Node-RED era. It is what
# makes this an OT host — DMZ reachable only via fw2, no default route — and the
# demo prints the route table next to the firewall counters. Changing the app in
# this container must not change its network posture, so this stays first and
# the routes are printed for the record.
set -e
. /opt/route-init.sh          # OT host: route DMZ via fw2, no default route
echo "[hmi] routes:"; ip route || true

OCC_ROOT="${OCC_ROOT:-/opt/occ}"
if [ ! -f "$OCC_ROOT/index.html" ]; then
    echo "[hmi] WARNING: $OCC_ROOT/index.html missing — the OCC UI is not mounted."
    echo "[hmi]          add to the hmi service:  volumes: [ \"./infra/railway/occ:/opt/occ:ro\" ]"
    echo "[hmi]          the /api and /stream proxy to the SEC still works."
fi

# The OCC: static files from $OCC_ROOT, /api/* + /stream reverse-proxied to the
# SEC at $SEC_BASE (intra-zone on ot_net, so no firewall rule is involved).
echo "[hmi] starting OCC on :${OCC_PORT:-1880}, proxying to ${SEC_BASE:-http://10.10.3.20:8080}"
exec python -u /opt/occ-server/server.py
