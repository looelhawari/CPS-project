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

# Import saved objects (dashboard + visualizations) if the ndjson is present.
if [ -f "$(dirname "$0")/otgw-dashboard.ndjson" ]; then
  curl -s -X POST "$KB/api/saved_objects/_import?overwrite=true" \
    -H 'kbn-xsrf: true' --form file=@"$(dirname "$0")/otgw-dashboard.ndjson" \
    >/dev/null 2>&1 && echo "[kibana] dashboard imported"
fi
echo "[kibana] open $KB/app/dashboards"
