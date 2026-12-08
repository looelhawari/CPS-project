#!/bin/sh
# infra/plc/entrypoint.sh (owner: WS2) — start the SEC in the OT `plc` slot.
#
# WHY route-init.sh still runs first, unchanged: this is an OT host. It must
# reach the DMZ only via fw2 (10.10.3.1) and must have NO default route, so it
# cannot initiate traffic anywhere else. That behaviour belongs to the security
# plane and is identical to what the tank container did — the routes are
# printed so the demo can show the route table and the fw2 counters together.
#
# WHY no Modbus line any more: the SEC speaks HTTP only. Nothing listens on 502.
#
# WHY `exec` and `python3 -u`: exec makes the SEC PID 1 so Docker's SIGTERM
# reaches it and server.py's handler can stop the tick thread and flush the
# audit file; -u keeps stderr unbuffered so a degraded audit trail is visible
# in `docker logs` immediately.
set -e
. /opt/route-init.sh 2>/dev/null || true   # OT host: DMZ via fw2, no default route
echo "[plc] routes:"; ip route 2>/dev/null || true

# The audit trail the SIEM collects by read-only volume. Created here as well as
# in the image so a volume mounted over /var/log/railway is still usable.
mkdir -p /var/log/railway 2>/dev/null || true

echo "[plc] starting SEC — Signalling Equipment Controller (REST + SSE on :${SEC_PORT:-8080})"
echo "[plc] topology=${RAILWAY_TOPOLOGY} audit=${RAILWAY_LOG}"
exec python3 -u -m railapi.server
