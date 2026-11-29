#!/bin/sh
# infra/fw/entrypoint.sh (owner: M1)
set -e

# Forwarding + no IPv6 side-channel (design decision 1). These are set
# authoritatively by compose's `sysctls:` key at container creation; the writes
# here are a best-effort belt-and-braces and must NOT hard-fail when /proc/sys is
# read-only (set -e would otherwise kill PID 1).
sysctl -w net.ipv4.ip_forward=1 2>/dev/null || true
sysctl -w net.ipv6.conf.all.disable_ipv6=1 2>/dev/null || true
sysctl -w net.ipv6.conf.default.disable_ipv6=1 2>/dev/null || true

# Inject a route to the FAR zone so cross-zone traffic is ACTIVELY dropped by the
# forward chain (a positive, logged drop) instead of dying as "no route to host".
# The blueprint is explicit: "a missing route doesn't count as a block." Example:
#   fw1 EXTRA_ROUTES=10.10.3.0/24:10.10.2.254  -> corp->OT is routed toward fw2,
#   hits fw1's FORWARD chain, and is dropped+logged as FW1-DROP (src=corp,dst=OT).
if [ -n "${EXTRA_ROUTES:-}" ]; then
    OLDIFS=$IFS; IFS=','
    for r in $EXTRA_ROUTES; do
        ip route replace "${r%%:*}" via "${r#*:}" 2>/dev/null || true
    done
    IFS=$OLDIFS
fi

# Point ulogd at this firewall's NFLOG group (fw1=1, fw2=2). The nft file logs to
# `group N`; ulogd must listen on the same N or the file stays empty.
GROUP="${NFLOG_GROUP:-1}"
sed "s/@GROUP@/${GROUP}/" /etc/ulogd.conf > /etc/ulogd.active.conf

mkdir -p /var/log/fw
: > /var/log/fw/fw.log        # ensure the file exists so `tail -F` has a target

# Load the bind-mounted ruleset (fw1.nft or fw2.nft at /etc/nftables.conf).
nft -f /etc/nftables.conf

# Start the NFLOG->file daemon.
ulogd -d -c /etc/ulogd.active.conf

echo "[fw] NFLOG group ${GROUP}; rules loaded:"
nft list ruleset | sed -n '1,40p'

# PID 1 stays alive and surfaces drops in `docker logs`.
exec tail -F /var/log/fw/fw.log
