#!/usr/bin/env bash
# gateway-alt/gen-schema.sh (owner: M1) — generate the Guacamole Postgres schema
# ONCE, before the first `docker compose up`. The schema is large and version-
# specific, so we generate it from the same image rather than committing a copy.
set -euo pipefail
cd "$(dirname "$0")"
OUT=initdb/01-schema.sql
if [ -s "$OUT" ]; then
  echo "[guac] $OUT already exists ($(wc -l < "$OUT") lines) — skipping"
  exit 0
fi
echo "[guac] generating $OUT from guacamole/guacamole:1.5.5 ..."
docker run --rm guacamole/guacamole:1.5.5 \
  /opt/guacamole/bin/initdb.sh --postgresql > "$OUT"
echo "[guac] wrote $OUT ($(wc -l < "$OUT") lines)"
echo "[guac] 02-connections.sql will add TOTP + per-user targets after the schema."
