# infra/fw/Dockerfile (owner: M1) — one image, two rule files (fw1.nft / fw2.nft)
FROM alpine:3.20
# nftables = the firewall; iproute2 = routing; ulogd = turn NFLOG into a real
# file (the log contract); tcpdump = the positive routing proof; conntrack = ct state.
RUN apk add --no-cache nftables iproute2 ulogd ulogd-json tcpdump conntrack-tools
COPY ulogd.conf /etc/ulogd.conf
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
# nft rules are bind-mounted at /etc/nftables.conf by compose (fw1.nft or fw2.nft).
ENTRYPOINT ["/entrypoint.sh"]
