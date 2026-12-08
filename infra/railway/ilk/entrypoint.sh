#!/bin/sh
# infra/railway/ilk/entrypoint.sh (owner: WS2) — start the Interlocking Monitoring Service.
#
# WHY the route setup runs first: this is an OT host (10.10.3.40). It must reach
# the DMZ only via fw2 and must have no default route, exactly like `plc` and
# `hmi`. The routes are printed so the demo can show them.
set -e
. /opt/route-init.sh 2>/dev/null || true   # OT host: DMZ via fw2, no default route
echo "[rail-ilk] routes:"; ip route 2>/dev/null || true
echo "[rail-ilk] read-only interlocking monitor on :8080, polling ${SEC_BASE:-http://10.10.3.20:8080}"
exec python3 -u /opt/ilk/server.py
