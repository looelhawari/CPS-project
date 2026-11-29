# attacks/Dockerfile (owner: M3) — the attacker box on corp (10.10.1.66).
# Blueprint suggests Kali; we use "Debian + the same tools" (the explicitly allowed
# alternative) for a smaller, reproducible image that pulls from stable mirrors.
# Only standard, documented tooling — this proves OUR OWN controls, no novel exploits.
FROM debian:12-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
        openssh-client hydra nmap proxychains4 ncat netcat-traditional \
        python3 python3-pip python3-scapy oathtool jq curl iproute2 iputils-ping \
        ca-certificates sshpass \
    && rm -rf /var/lib/apt/lists/*
# Scriptable Modbus client for scenario 8 / MitM work.
RUN pip3 install --break-system-packages pymodbus==3.6.9
WORKDIR /opt/attacks
COPY scenarios/ /opt/attacks/scenarios/
RUN find /opt/attacks/scenarios -name '*.sh' -exec chmod +x {} \;
# route-init so the attacker's default route points at fw1 (set via ROUTES env).
COPY route-init.sh /opt/route-init.sh
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /opt/route-init.sh /entrypoint.sh
ENTRYPOINT ["/entrypoint.sh"]
