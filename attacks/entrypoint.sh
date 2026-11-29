#!/bin/sh
# attacks/entrypoint.sh (owner: M3) — point the default route at fw1, then idle.
. /opt/route-init.sh 2>/dev/null || true
echo "[attacker] routes:"; ip route 2>/dev/null || true
exec sleep infinity
