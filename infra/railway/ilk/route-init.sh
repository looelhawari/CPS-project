#!/bin/sh
# infra/railway/ilk/route-init.sh (owner: WS2) — sourced by the rail-ilk entrypoint.
#
# WHY this is a COPY of infra/plc/route-init.sh and not a shared mount: each
# container image must be buildable from its own directory, and infra/plc's copy
# belongs to the PLC slot. The behaviour is identical and deliberately so — if
# that file's semantics change, this one changes with it.
#
# WHY it exists at all: it replaces Docker's default route (which points at the
# bridge host side and does NOT forward across zones) with routes via the zone
# firewall. That is what actually forces traffic through fw2, and it is the
# concrete answer to "Docker isolation is not firewall isolation": the route
# table and the firewall counter can be shown moving together.
#
# For rail-ilk the compose entry sets ROUTES="10.10.2.0/24:10.10.3.1,del-default":
# the DMZ is reachable via fw2 and there is NO default route, so this OT host
# cannot initiate traffic to anywhere else. Polling the SEC on 10.10.3.20 needs
# no route at all — it is intra-zone and therefore switched, not routed.
#
# ROUTES is a comma-separated list, each item one of:
#   del-default      -> remove the default route (OT hosts & jumphost: no internet)
#   default:IP       -> ip route replace default via IP
#   CIDR:IP          -> ip route replace CIDR via IP   (e.g. 10.10.2.0/24:10.10.3.1)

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
