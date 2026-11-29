# infra/scanner/Dockerfile (owner: M1) — GATE A helper box with the scan tools
# baked in at build time (internal networks have no internet, so runtime apk fails).
FROM alpine:3.20
RUN apk add --no-cache nmap iproute2 curl bind-tools
COPY route-init.sh /opt/route-init.sh
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /opt/route-init.sh /entrypoint.sh
ENTRYPOINT ["/entrypoint.sh"]
