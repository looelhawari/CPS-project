# infra/plc/Dockerfile (owner: M1) — the tank PLC: Modbus TCP :502 + web :8080.
# Runs the exact tank.st control logic via pymodbus (see tank_sim.py for why).
# tank.st is kept as the documented IEC 61131-3 control program.
FROM python:3.11-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
        iproute2 ca-certificates && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir pymodbus==3.6.9

# tank.st = documented control program (reference); tank_sim.py runs its logic.
COPY tank.st /opt/plc/tank.st
COPY tank_sim.py /opt/plc/tank_sim.py
COPY route-init.sh /opt/route-init.sh
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /opt/route-init.sh /entrypoint.sh

EXPOSE 8080 502
ENTRYPOINT ["/entrypoint.sh"]
