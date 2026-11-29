#!/usr/bin/env bash
# monitoring/kibana/setup_dashboard.sh (owner: M4) — create the otgw-* data view
# and import the saved dashboard objects into Kibana. Run after the lab is up.
set -uo pipefail
KB="${KIBANA_URL:-http://127.0.0.1:5601}"
echo "[kibana] waiting for Kibana API..."
for i in $(seq 1 40); do
  curl -s -m3 "$KB/api/status" | grep -q '"level":"available"' && break
  sleep 5
done

# Data view over the detection index.
curl -s -X POST "$KB/api/data_views/data_view" \
  -H 'kbn-xsrf: true' -H 'content-type: application/json' \
  -d '{"data_view":{"title":"otgw-*","name":"OT Gateway","timeFieldName":"@timestamp"}}' \
  >/dev/null 2>&1 && echo "[kibana] data view otgw-* created (or already exists)"

# Generate the dashboard ndjson (data view + 6 panels + dashboard), then import it.
PY=""; for c in python python3 py; do "$c" -c "import sys" >/dev/null 2>&1 && { PY="$c"; break; }; done
ND="$(dirname "$0")/otgw-dashboard.ndjson"
[ -n "$PY" ] && "$PY" "$(dirname "$0")/gen_dashboard.py" "$ND" >/dev/null 2>&1
if [ -f "$ND" ]; then
  curl -s -X POST "$KB/api/saved_objects/_import?overwrite=true" \
    -H 'kbn-xsrf: true' --form file=@"$ND" >/dev/null 2>&1 && echo "[kibana] dashboard imported"
fi
echo "[kibana] open $KB/app/dashboards  (dashboard: 'OT Gateway — Security Monitoring')"
