# infra/endpoint/Dockerfile (owner: M1) — corp-ws workstation stand-in.
# A plain corporate endpoint: it can route to the DMZ via fw1 and curl the
# gateway, but it has no attack tooling (that is the attacker box). Used to show
# a normal user path and that corp has no L2 path to OT.
FROM alpine:3.20
RUN apk add --no-cache iproute2 curl bind-tools
COPY route-init.sh /opt/route-init.sh
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /opt/route-init.sh /entrypoint.sh
ENTRYPOINT ["/entrypoint.sh"]
