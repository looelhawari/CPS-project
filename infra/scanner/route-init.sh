#!/bin/sh
# infra/endpoint/route-init.sh (owner: M1) — sourced by every endpoint entrypoint.
# Replaces Docker's default route (which points at the bridge host side .253 and
# does NOT forward across zones) with routes via the zone firewall. This is what
# actually forces traffic through fw1/fw2 — the concrete answer to "Docker
# isolation is not firewall isolation": we can show the route table and the
# firewall counter move together.
#
# ROUTES is a comma-separated list, each item one of:
#   del-default      -> remove the default route (OT hosts & jumphost: no internet)
#   default:IP       -> ip route replace default via IP
#   CIDR:IP          -> ip route replace CIDR via IP   (e.g. 10.10.3.0/24:10.10.2.254)

apply_routes() {
    [ -n "$ROUTES" ] || return 0
    OLDIFS=$IFS
    IFS=','
    for r in $ROUTES; do
        case "$r" in
            del-default)
                ip route del default 2>/dev/null || true ;;
            default:*)
                ip route replace default via "${r#default:}" ;;
            *:*)
                ip route replace "${r%%:*}" via "${r#*:}" ;;
        esac
    done
    IFS=$OLDIFS
}

apply_routes
