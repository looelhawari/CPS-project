# infra/hmi/Dockerfile (owner: WS3) — the Railway OCC on hmi:1880 (replaces Node-RED).
#
# WHY:
#  * python:3.11-slim, stdlib only (contract §3) — the same base and the same rules
#    as infra/plc. Dropping Node-RED removes ~110 MiB of resident RAM and the whole
#    npm dependency surface from the OT zone; the image here is server.py and nothing else.
#  * iproute2 is the only package installed, because route-init.sh needs `ip` to
#    replace Docker's default route with "DMZ via fw2, no default route". That
#    route table is the concrete proof that cross-zone traffic goes through the
#    firewall, so it must survive the base-image change.
#  * The static UI is NOT baked in: this service's build context is ./infra/hmi
#    while the UI lives in ./infra/railway/occ, outside the context. It is mounted
#    read-only at /opt/occ instead, which also lets the OCC be edited without a
#    rebuild during the lab.
#      => compose (owner WS5) adds to the `hmi` service:
#           volumes: [ "./infra/railway/occ:/opt/occ:ro" ]
#  * flows.json is left in the tree on purpose: Node-RED is retired, and WS5
#    documents that retirement. It is simply no longer copied or executed.
FROM python:3.11-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends iproute2 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/occ-server
COPY server.py /opt/occ-server/server.py
COPY route-init.sh /opt/route-init.sh
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /opt/route-init.sh /entrypoint.sh \
 && mkdir -p /opt/occ

ENV OCC_PORT=1880 \
    OCC_ROOT=/opt/occ \
    SEC_BASE=http://10.10.3.20:8080 \
    OCC_DEFAULT_ROLE=operator \
    PYTHONUNBUFFERED=1

EXPOSE 1880

# Liveness of the OCC itself only. It deliberately does NOT probe the SEC: the OCC
# staying up while the SEC is down is correct behaviour (the UI then shows its
# error state), not an unhealthy container. No curl in slim, so use urllib.
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["python", "-c", "import urllib.request,sys,json; d=json.loads(urllib.request.urlopen('http://127.0.0.1:1880/occ-health', timeout=4).read()); sys.exit(0 if d.get('ok') else 1)"]

ENTRYPOINT ["/entrypoint.sh"]
