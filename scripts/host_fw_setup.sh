#!/usr/bin/env bash
# scripts/host_fw_setup.sh (owner: M1) — REQUIRED one-time host step after `up`.
#
# WHY: Docker's `internal: true` installs a DOCKER-INTERNAL chain that DROPS any
# cross-subnet packet at the bridge BEFORE it can reach a container, e.g.
#   -A DOCKER-INTERNAL ! -d 10.10.1.0/24 -i <corp-bridge> -j DROP
# That kills the whole design: a corp->dmz packet aimed at fw1's next-hop is
# dropped by Docker, so fw1 never receives it and cannot police/forward it.
#
# FIX: insert ONE ACCEPT in DOCKER-USER (evaluated before DOCKER-INTERNAL) for
# intra-lab 10.10.0.0/16 traffic. This only lets packets REACH the firewall
# containers — it creates no new L2 path (corp and dmz share no bridge; the only
# link is the multi-homed firewall). The firewalls' own nft rules remain the sole
# inter-zone policy and still log every drop (positive proof is preserved).
# Internet egress from the app zones stays blocked (dst not in 10.10/16, still
# dropped by `internal`). The host is the admin plane and is out of scope.
set -uo pipefail
RULE="-s 10.10.0.0/16 -d 10.10.0.0/16 -j ACCEPT"
docker run --rm --net=host --privileged alpine:3.20 sh -c "
  apk add --no-cache iptables >/dev/null 2>&1
  iptables -D DOCKER-USER $RULE 2>/dev/null || true   # idempotent
  iptables -I DOCKER-USER 1 $RULE
  echo '[host-fw] DOCKER-USER now:'; iptables -S DOCKER-USER | head -5
"
echo "[host-fw] lab inter-zone traffic can now reach fw1/fw2 (they enforce policy)."
