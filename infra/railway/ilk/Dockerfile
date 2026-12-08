# infra/railway/ilk/Dockerfile (owner: WS2) — rail-ilk: read-only Interlocking Monitoring Service.
#
# WHY python:3.11-slim with no pip install at all: RAILWAY_CONTRACT.md section 3
# pins the Python standard library for all three railway services. This image
# therefore has no package index, no wheel cache and nothing to audit beyond the
# base layer — server.py imports only http.server, json, threading and urllib.
#
# WHY iproute2 is the single apt package: route-init.sh needs `ip route` to drop
# the default route and point the DMZ at fw2. Same reason as infra/plc.
#
# WHY no EXPOSE of anything but 8080 and no published port: contract guarantee 2
# — no OT service is published to the host. Reaching :8080 here means going
# through the jump host, and only engineer1 has the PermitOpen entry for it.
FROM python:3.11-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
        iproute2 ca-certificates curl && rm -rf /var/lib/apt/lists/*

COPY server.py /opt/ilk/server.py
COPY route-init.sh /opt/route-init.sh
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /opt/route-init.sh /entrypoint.sh

# The SEC inside ot_net. Intra-zone, so this is switched traffic and never
# crosses fw2 — the "OT may not initiate outbound" guarantee is untouched.
ENV SEC_BASE=http://10.10.3.20:8080 \
    ILK_POLL_S=2.0 \
    PYTHONUNBUFFERED=1

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8080/healthz || exit 1
ENTRYPOINT ["/entrypoint.sh"]
