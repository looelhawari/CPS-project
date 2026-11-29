#!/bin/sh
# infra/endpoint/entrypoint.sh (owner: M1)
set -e
. /opt/route-init.sh                 # point default route at fw1 (corp zone)
echo "[corp-ws] routes:"; ip route
# A workstation just sits there; the demo drives curl/ssh from here by hand.
exec sleep infinity
