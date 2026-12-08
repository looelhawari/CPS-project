#!/usr/bin/env bash
# integration/view.sh — open the internal web UIs in your browser for the demo.
# The OT/DMZ zones are NOT published to the host (that is the security model), so
# this starts small socat relays on an out-of-band "view" bridge that forward:
#   http://127.0.0.1:1880/       -> OCC      (Railway Operations Control Center, OT 10.10.3.10:1880)
#   http://127.0.0.1:8088/       -> SEC API  (Signalling Equipment Controller,   OT 10.10.3.20:8080)
#   http://127.0.0.1:8089/ilk/   -> ILK      (Interlocking Monitoring Service,   OT 10.10.3.40:8080)
#   http://127.0.0.1:8081/guacamole/ -> Guacamole login (DMZ 10.10.2.20:8080)
# These relays are the admin plane (out of scope); a corporate user still reaches
# the OCC only through the authenticated jump host.  `view.sh stop` removes them.
set -uo pipefail
export MSYS_NO_PATHCONV=1
VNET=otgw_view
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

# The Attack Range Console (6th dashboard) runs HOST-SIDE (python), not in a
# container, because its CA-based scenarios spin up CA containers with host bind
# mounts. Start/stop it here alongside the viewers.
CONSOLE_PY="$ROOT/attacks/console/server_host.py"
start_console(){
  command -v powershell.exe >/dev/null 2>&1 || return 0
  curl -s -m2 http://127.0.0.1:8095/meta >/dev/null 2>&1 && return 0   # already up
  local win; win="$(cygpath -w "$CONSOLE_PY" 2>/dev/null || echo "$CONSOLE_PY")"
  powershell.exe -NoProfile -Command "Start-Process pythonw -ArgumentList '$win' -WindowStyle Hidden" >/dev/null 2>&1 || true
}
stop_console(){
  command -v powershell.exe >/dev/null 2>&1 || return 0
  powershell.exe -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='pythonw.exe'\" | Where-Object { \$_.CommandLine -like '*server_host.py*' } | ForEach-Object { Stop-Process -Id \$_.ProcessId -Force }" >/dev/null 2>&1 || true
}
mk(){ # name hostport targetnet targetip targetport
  docker rm -f "$1" >/dev/null 2>&1
  docker run -d --name "$1" --network "$VNET" -p "127.0.0.1:$2:$2" \
    alpine/socat tcp-listen:"$2",fork,reuseaddr tcp:"$4":"$5" >/dev/null 2>&1
  docker network connect "$3" "$1" >/dev/null 2>&1
}

if [ "${1:-start}" = "stop" ]; then
  docker rm -f view-hmi view-plc view-ilk view-guac >/dev/null 2>&1
  docker network rm "$VNET" >/dev/null 2>&1
  stop_console
  echo "[view] relays removed + attack console stopped"; exit 0
fi

docker network create "$VNET" >/dev/null 2>&1 || true
mk view-hmi  1880 ot-gateway_ot_net  10.10.3.10 1880
mk view-plc  8088 ot-gateway_ot_net  10.10.3.20 8080
mk view-ilk  8089 ot-gateway_ot_net  10.10.3.40 8080
mk view-guac 8081 ot-gateway_dmz_net 10.10.2.20 8080
start_console
sleep 2
echo "============================================================"
echo "  Open these in your browser:"
echo "   Railway OCC         ->  http://127.0.0.1:1880/        (10-page control centre)"
echo "   SEC  (railway API)  ->  http://127.0.0.1:8088/api/v1/state   (+ /healthz)"
echo "   Interlocking monitor->  http://127.0.0.1:8089/ilk/invariants (read-only)"
echo "   Firewall console    ->  http://127.0.0.1:8090/   (already published)"
echo "   Attack console      ->  http://127.0.0.1:8095/   (run the 18 attacks)"
echo "   Guacamole (login)   ->  http://127.0.0.1:8081/guacamole/"
echo "   Kibana (dashboard)  ->  http://127.0.0.1:5601   (already published)"
echo "============================================================"
echo "  (run 'bash integration/view.sh stop' to remove the relays + console)"
