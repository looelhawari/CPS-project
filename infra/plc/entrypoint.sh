#!/bin/sh
# infra/plc/entrypoint.sh (owner: M1)
set -e
. /opt/route-init.sh 2>/dev/null || true   # OT host: DMZ via fw2, no default route
echo "[plc] routes:"; ip route 2>/dev/null || true
echo "[plc] starting tank runtime (Modbus :502, web :8080)"
exec python3 /opt/plc/tank_sim.py
