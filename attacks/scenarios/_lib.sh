#!/usr/bin/env bash
# attacks/scenarios/_lib.sh (owner: M3) — shared helpers for every scenario.
# Scenarios run HOST-SIDE and drive the right container with `compose exec`,
# exactly like the blueprint's per-scenario commands. Each attack.sh must exit
# NON-ZERO when the attack is BLOCKED (so run_all.sh records prevented=yes) and
# ZERO only if the attack actually succeeds against the hardened lab.
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'
if docker compose version >/dev/null 2>&1; then COMPOSE="${COMPOSE:-docker compose}"; else COMPOSE="${COMPOSE:-docker-compose}"; fi
# Default to the root lab (compose.yaml). run_all.sh may export COMPOSE with -f.
DC="$COMPOSE"

# Target map (frozen contract)
JUMPHOST=10.10.2.10 ; GUAC=10.10.2.20
HMI=10.10.3.10 ; PLC=10.10.3.20
ATTACKER=10.10.1.66

at(){ $DC exec -T attacker sh -c "$1"; }        # run inside the attacker box
atd(){ $DC exec -d attacker sh -c "$1"; }       # DETACHED: persistent tunnels/proxies
jh(){ $DC exec -T jumphost sh -c "$1"; }        # simulate a shell on the jump host
kh(){ at "printf '@cert-authority 10.10.2.10,jumphost %s\n' \"\$(cut -d' ' -f1,2 /ca-pub/host_ca.pub)\" > /tmp/kh"; }
blocked(){ echo "[$SCEN] BLOCKED: $*"; exit 1; } # prevented=yes
worked(){  echo "[$SCEN] SUCCEEDED: $*"; exit 0; } # prevented=no (control failed!)
SCEN="${SCEN:-S?}"
