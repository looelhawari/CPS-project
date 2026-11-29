#!/bin/bash
set -e
. /opt/route-init.sh 2>/dev/null || true
cd /opt/openplc/webserver
echo "[plc-openplc] starting OpenPLC webserver on :8080"
exec python3 webserver.py
