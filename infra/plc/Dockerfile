# infra/plc/Dockerfile (owner: WS2) — the SEC: Signalling Equipment Controller on :8080.
#
# WHAT CHANGED AND WHY: this slot used to run tank_sim.py (Modbus TCP :502 + a
# small web page). RAILWAY_CONTRACT.md section 2 reuses the slot in place —
# same container name, same address 10.10.3.20, same port 8080 — so fw2.nft and
# the jump host's sshd_config need no edits for the core railway system. What
# runs inside is now the railway simulation engine plus its REST/SSE API.
#
# WHY MODBUS AND PORT 502 ARE GONE: the SEC speaks HTTP only. A railway
# signalling controller has no Modbus register map, so pymodbus is dropped (one
# fewer third-party dependency in an OT image) and :502 is no longer exposed.
# This removal must NOT be accompanied by any firewall edit: fw2 already drops
# 502 by policy and WS5 owns infra/fw/fw2.nft. The Modbus toggle in
# infra/fwpanel/app.py still works as a demonstration of opening a hole; it now
# points at a port on which nothing listens, which is the honest result of
# retiring the protocol rather than hiding it.
#
# WHY python:3.11-slim with zero pip installs: contract section 3 pins the
# standard library for all three railway services. There is no requirements.txt,
# no wheel cache and no package index in this image. iproute2 is needed by
# route-init.sh; curl is needed by HEALTHCHECK. Nothing else is added.
#
# WHY THE BUILD CONTEXT IS THE REPOSITORY ROOT: the SEC needs three trees from
# outside infra/plc — WS1's engine, WS2's api package and the single
# authoritative topology file. Copying them means building from the root, so
# infra/compose.infra.yaml (owner: WS5) must change the plc service from
#     build: ./infra/plc
# to
#     build: { context: ., dockerfile: infra/plc/Dockerfile }
# That is the only compose edit this container needs; address, networks, caps
# and ROUTES all stay exactly as they are.
#
# WHY tank.st and tank_sim.py are still COPYd: they are no longer executed, but
# WS5 owns their retirement and the legacy-history documentation. Deleting them
# here would turn that into someone else's merge conflict.
FROM python:3.11-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
        iproute2 ca-certificates curl && rm -rf /var/lib/apt/lists/*

# --- the railway service: engine (WS1), API (WS2), topology (shared) ---------
# PYTHONPATH carries both /opt/sec and /opt/sec/railsim so `railsim.engine`
# resolves whether WS1's package root is infra/railway/sim itself or a railsim/
# directory inside it. server.py reports exactly what it tried if neither works.
COPY infra/railway/sim/                  /opt/sec/railsim/
COPY infra/railway/api/                  /opt/sec/railapi/
COPY infra/railway/topology/network.json /opt/sec/topology/network.json

# --- legacy water-tank artefacts: retained, NOT executed (WS5 retires them) --
COPY infra/plc/tank.st     /opt/plc/legacy/tank.st
COPY infra/plc/tank_sim.py /opt/plc/legacy/tank_sim.py

COPY infra/plc/route-init.sh /opt/route-init.sh
COPY infra/plc/entrypoint.sh /entrypoint.sh
RUN chmod +x /opt/route-init.sh /entrypoint.sh \
    && mkdir -p /var/log/railway

ENV PYTHONPATH=/opt/sec:/opt/sec/railsim \
    PYTHONUNBUFFERED=1 \
    RAILWAY_TOPOLOGY=/opt/sec/topology/network.json \
    RAILWAY_LOG=/var/log/railway/railway.jsonl \
    SEC_PORT=8080

# 8080 only. :502 is deliberately not exposed any more — see the header.
EXPOSE 8080
# Liveness, not readiness: /healthz answers from the API thread without touching
# the engine, so a wedged engine shows up as a stalled tick count rather than as
# a restart loop that would destroy the evidence.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8080/healthz || exit 1
ENTRYPOINT ["/entrypoint.sh"]
