# infra/plc/Dockerfile (owner: M1) — OpenPLC runtime, built from source so we
# control the version and can point the examiner at the code.
FROM debian:12-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
        git build-essential python3 python3-pip python3-venv \
        iproute2 sudo sqlite3 ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# OpenPLC_v3: the Modbus/DNP3 runtime + its Flask web UI on :8080.
RUN git clone --depth 1 https://github.com/thiagoralves/OpenPLC_v3.git /opt/openplc
WORKDIR /opt/openplc
RUN ./install.sh webserver

# Our control program + a first-boot loader that compiles it and enables Modbus.
COPY tank.st /opt/openplc/webserver/st_files/tank.st
COPY route-init.sh /opt/route-init.sh
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /opt/route-init.sh /entrypoint.sh

EXPOSE 8080 502
ENTRYPOINT ["/entrypoint.sh"]
