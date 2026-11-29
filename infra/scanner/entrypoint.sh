#!/bin/sh
. /opt/route-init.sh 2>/dev/null || true
echo "[scanner] routes:"; ip route 2>/dev/null || true
exec sleep infinity
