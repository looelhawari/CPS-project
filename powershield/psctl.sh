#!/usr/bin/env bash
# psctl — PowerShield OT profile control.
#
# WHY THIS EXISTS
# Docker's VM on this machine has 7.43 GiB (measured; see ADR-001). The platform
# does not fit as one always-on stack, so "Full Security Platform" is a SEQUENCE
# of profiles rather than a single deployment. This script is the enforcement
# point for that: it brings up named profiles across the two compose projects,
# prints the budgeted cost before doing anything, and refuses a combination that
# exceeds the budget unless you pass --force.
#
# It also papers over a local quirk: `docker compose` (the CLI plugin) is broken
# on this machine while standalone `docker-compose` works. Every entry point
# should probe rather than hardcode.
#
#   bash powershield/psctl.sh budget            # show the measured table
#   bash powershield/psctl.sh up twin           # electrical + protection only
#   bash powershield/psctl.sh up platform       # twin + defence plane + console
#   bash powershield/psctl.sh up gateway        # the existing zero-trust lab
#   bash powershield/psctl.sh up full           # platform + gateway
#   bash powershield/psctl.sh status
#   bash powershield/psctl.sh down [profile]
#
# Budget figures come from `docker stats` on this machine and are recorded in
# docs/powershield/RESOURCE_BUDGET.md. They are measurements, not estimates; if
# you change the stack, re-measure with `psctl measure` and update both.
set -uo pipefail
cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'

PS_FILE="powershield/compose.powershield.yaml"
GW_FILE="compose.yaml"

# --- Compose front end: probe, never hardcode -------------------------------
if docker compose version >/dev/null 2>&1; then
  COMPOSE="docker compose"
elif docker-compose version >/dev/null 2>&1; then
  COMPOSE="docker-compose"
else
  echo "FATAL: neither 'docker compose' nor 'docker-compose' works. Is Docker running?" >&2
  exit 1
fi

# --- Budget -----------------------------------------------------------------
# MiB of resident memory, measured on this machine. See RESOURCE_BUDGET.md.
VM_TOTAL_MIB=7608          # 7 790 808 kB as reported by the Docker VM
HEADROOM_MIB=900           # kernel, page cache and build scratch

declare -A COST=(
  # Measured 2026-12-08 with `psctl measure`. See RESOURCE_BUDGET.md.
  [twin]=160               # ps-electrical 76 + ps-protection ~30, plus margin (PROVISIONAL)
  [platform]=320           # twin + backend 69 + postgres 42 + collector 14 + detector 15 + console 7
  [gateway]=3900           # 17 containers; ES 1736 + logstash 777 + kibana 518 + guacamole 464 dominate
  [full]=4200              # gateway + platform, measured at 4005 MiB; 200 MiB margin
)

# CPU, not RAM, turned out to be the tighter constraint on this machine: the VM
# has 8 cores (800%) and a settling ELK alone drew ~650%. RAM for the full
# profile is only 60% of the available budget. These are advisory because CPU
# bursts are transient, but a profile that pins every core makes every latency
# measurement - MTTD especially - meaningless.
declare -A CPU_PCT=(
  [twin]=180               # pandapower runpp loop; investigate, 2 Hz should cost less
  [platform]=260
  [gateway]=650            # transient: ES indexing + Kibana optimise at startup
  [full]=900               # OVER 800% during ELK startup; settles afterwards
)

declare -A DESC=(
  [twin]="Industrial twin only: electrical sim + protection relays (zone E)"
  [platform]="Twin + defence plane: backend, Postgres, collector, detector, console"
  [gateway]="The existing zero-trust remote-access lab, 17 containers incl. ELK"
  [full]="platform + gateway together"
)

PS_SERVICES_TWIN="ps-electrical ps-protection"
PS_SERVICES_PLANE="ps-postgres ps-backend ps-collector ps-detector ps-console"

usage() {
  cat <<EOF
psctl — PowerShield OT profile control

  up <profile> [--force]   bring a profile up
  down [profile]           stop a profile (default: everything PowerShield)
  status                   what is running, with live memory
  budget                   the measured budget table
  measure                  re-measure what is running now and print a table row

profiles:
EOF
  for p in twin platform gateway full; do
    printf '  %-10s %s\n' "$p" "${DESC[$p]}"
  done
}

running_mib() {
  # Total resident MiB of all running containers, via docker stats.
  local ids
  ids=$(docker ps -q)
  [ -z "$ids" ] && { echo 0; return; }
  docker stats --no-stream --format '{{.MemUsage}}' $ids 2>/dev/null \
    | awk -F' / ' '{
        v=$1
        if (v ~ /GiB/)      { sub(/GiB/,"",v); s += v*1024 }
        else if (v ~ /MiB/) { sub(/MiB/,"",v); s += v }
        else if (v ~ /KiB/) { sub(/KiB/,"",v); s += v/1024 }
        else if (v ~ /B/)   { sub(/B/,"",v);   s += v/1048576 }
      } END { printf "%d", s }'
}

cmd_budget() {
  echo "Docker VM total      : ${VM_TOTAL_MIB} MiB  (measured; see ADR-001)"
  echo "Reserved headroom    : ${HEADROOM_MIB} MiB  (kernel, page cache, build scratch)"
  echo "Available to profiles: $((VM_TOTAL_MIB - HEADROOM_MIB)) MiB"
  echo
  echo "VM cores             : 8  (800% in docker stats terms)"
  echo
  printf '%-10s %10s %8s   %s\n' PROFILE "RAM" "CPU" DESCRIPTION
  for p in twin platform gateway full; do
    printf '%-10s %7s MiB %7s%%   %s\n' \
      "$p" "${COST[$p]:-?}" "${CPU_PCT[$p]:-?}" "${DESC[$p]}"
  done
  echo
  echo "Currently running    : $(running_mib) MiB"
  echo
  echo "NOTE: RAM is comfortable (full = 60% of available). CPU is the tighter"
  echo "      constraint - a settling ELK alone drew ~650% of 800%. Do not take"
  echo "      latency measurements while ELK is still starting up."
  echo
  echo "On-demand only, never in a continuous profile:"
  echo "  Kibana, Zeek, Suricata, ML training, the attack range, full-rate SV capture."
  echo "  Start, use, stop. Reports must describe the platform that way."
}

cmd_measure() {
  echo "Measured now: $(running_mib) MiB total across $(docker ps -q | wc -l) containers"
  echo
  docker stats --no-stream --format '{{.MemUsage}}|{{.CPUPerc}}|{{.Name}}' $(docker ps -q) 2>/dev/null \
    | awk -F'|' '{printf "%-14s %-8s %s\n", $1, $2, $3}' | sort -k3
  echo
  echo "Paste the total into docs/powershield/RESOURCE_BUDGET.md and update COST[] above."
}

check_budget() {
  local profile=$1 force=$2
  local cost=${COST[$profile]:-0}
  local avail=$((VM_TOTAL_MIB - HEADROOM_MIB))
  if [ "$cost" -eq 0 ]; then
    echo "[!] no measured budget recorded for '$profile' — proceeding, then run 'psctl measure'"
    return 0
  fi
  echo "[*] profile '$profile' budget ${cost} MiB of ${avail} MiB available"
  if [ "$cost" -gt "$avail" ]; then
    if [ "$force" = "1" ]; then
      echo "[!] OVER BUDGET by $((cost - avail)) MiB — proceeding because --force was given."
      echo "[!] Expect OOM kills. Any result from this run is suspect and must not be reported."
      return 0
    fi
    echo "[FATAL] '$profile' needs ${cost} MiB but only ${avail} MiB is available." >&2
    echo "        Run a smaller profile, or re-read ADR-001 option B, or pass --force" >&2
    echo "        and accept that the run's results are not trustworthy." >&2
    return 1
  fi
  return 0
}

cmd_up() {
  local profile=${1:-} force=0
  shift || true
  [ "${1:-}" = "--force" ] && force=1
  case "$profile" in
    twin|platform|gateway|full) ;;
    *) echo "unknown profile '${profile:-}'" >&2; usage; exit 2 ;;
  esac

  check_budget "$profile" "$force" || exit 1

  case "$profile" in
    twin)
      $COMPOSE -f "$PS_FILE" up -d --build $PS_SERVICES_TWIN
      ;;
    platform)
      $COMPOSE -f "$PS_FILE" up -d --build
      ;;
    gateway)
      $COMPOSE -f "$GW_FILE" up -d
      echo "[*] applying the host DOCKER-USER rule (inter-zone traffic needs it)"
      bash scripts/host_fw_setup.sh 2>/dev/null \
        || echo "[WARN] run scripts/host_fw_setup.sh manually — firewalls cannot forward without it"
      ;;
    full)
      $COMPOSE -f "$GW_FILE" up -d
      bash scripts/host_fw_setup.sh 2>/dev/null || true
      $COMPOSE -f "$PS_FILE" up -d --build
      ;;
  esac
  echo
  cmd_status
}

cmd_down() {
  local profile=${1:-platform}
  case "$profile" in
    twin|platform) $COMPOSE -f "$PS_FILE" down ;;
    gateway)       $COMPOSE -f "$GW_FILE" down ;;
    full)          $COMPOSE -f "$PS_FILE" down; $COMPOSE -f "$GW_FILE" down ;;
    *) echo "unknown profile '$profile'" >&2; exit 2 ;;
  esac
}

cmd_status() {
  local ps_n gw_n
  ps_n=$(docker ps --filter 'name=powershield-' -q | wc -l)
  gw_n=$(docker ps --filter 'name=ot-gateway-' -q | wc -l)
  echo "powershield : ${ps_n} containers"
  echo "ot-gateway  : ${gw_n} containers"
  echo "memory      : $(running_mib) MiB of $((VM_TOTAL_MIB - HEADROOM_MIB)) MiB available"
  echo
  echo "consoles (all loopback-bound):"
  [ "$ps_n" -gt 0 ] && echo "  http://127.0.0.1:8099/   PowerShield security operations console"
  [ "$gw_n" -gt 0 ] && cat <<'EOF'
  http://127.0.0.1:1880/tank   Node-RED HMI
  http://127.0.0.1:8088/       PLC dashboard
  http://127.0.0.1:8090/       Firewall control console
  http://127.0.0.1:8095/       Attack range console (started by integration/view.sh)
  http://127.0.0.1:8081/guacamole/  Guacamole
  http://127.0.0.1:5601/       Kibana
EOF
  true
}

case "${1:-}" in
  up)      shift; cmd_up "$@" ;;
  down)    shift; cmd_down "$@" ;;
  status)  cmd_status ;;
  budget)  cmd_budget ;;
  measure) cmd_measure ;;
  *)       usage ;;
esac
