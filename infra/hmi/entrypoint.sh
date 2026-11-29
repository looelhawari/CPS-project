#!/bin/sh
# infra/hmi/entrypoint.sh (owner: M1)
set -e
. /opt/route-init.sh          # OT host: route DMZ via fw2, no default route
echo "[hmi] routes:"; ip route || true
# Node-RED serves the editor + /ui dashboard on :1880; it polls the PLC over
# Modbus inside ot_net (the only place Modbus is reachable).
exec npm --no-update-notifier start -- --userDir /data
