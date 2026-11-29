#!/usr/bin/env bash
# infra/gate_a.sh (owner: M1) — GATE A: prove the segmentation + firewalls.
# Runs against the standalone bench by default:
#   docker compose -f infra/compose.dev.yaml up -d --build && bash infra/gate_a.sh
# Override DC / scanner / jump service for the full lab:
#   DC="docker compose" SCAN=attacker JUMP=jumphost bash infra/gate_a.sh
set -uo pipefail
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'   # keep /container/paths intact on Git Bash
if docker compose version >/dev/null 2>&1; then COMPOSE="docker compose"; else COMPOSE="docker-compose"; fi
DC="${DC:-$COMPOSE -f infra/compose.dev.yaml}"
SCAN="${SCAN:-scanner}"       # attacker stand-in on corp (10.10.1.66)
JUMP="${JUMP:-jump-stub}"     # jump-host stand-in on dmz (10.10.2.10)
pass=0; fail=0
ok(){ echo "  [PASS] $*"; pass=$((pass+1)); }
no(){ echo "  [FAIL] $*"; fail=$((fail+1)); }

echo "== GATE A: segmentation + firewall proof =="

# REQUIRED on Docker 28/29: let lab inter-zone traffic reach the firewalls (see
# scripts/host_fw_setup.sh for why). Without it, DOCKER-INTERNAL drops packets
# before they reach fw1/fw2 and every proof below fails.
bash "$(dirname "$0")/../scripts/host_fw_setup.sh" 2>/dev/null || \
  echo "  [WARN] could not apply host DOCKER-USER rule — run scripts/host_fw_setup.sh manually"

echo "-- 1. Only fw1/fw2 are multi-homed --"
multi=""
for s in $($DC ps --services 2>/dev/null); do
  n=$($DC exec -T "$s" sh -c 'ip -o -4 addr show scope global 2>/dev/null | grep -c "inet "' 2>/dev/null | tr -d '[:space:]')
  [ "${n:-0}" -ge 2 ] && multi="$multi $s"
done
multi=$(echo $multi | tr ' ' '\n' | sort | tr '\n' ' ' | sed 's/ *$//')
echo "   multi-homed: ${multi:-none}"
[ "$multi" = "fw1 fw2" ] && ok "only fw1,fw2 multi-homed" || no "unexpected multi-homed set: [$multi]"

echo "-- 2. corp endpoint has no L2 path to OT --"
$DC exec -T "$SCAN" ping -c1 -W2 10.10.3.20 >/dev/null 2>&1 \
  && no "corp pinged PLC (should be blocked)" || ok "corp cannot ping PLC"

echo "-- 3. nmap corp->OT is all filtered --"
scanout=$($DC exec -T "$SCAN" nmap -Pn -p 22,502,1880,8080 10.10.3.10 10.10.3.20 2>/dev/null)
echo "$scanout" | grep -qE 'open' && no "a port showed open to OT" || ok "no OT port open from corp"
echo "$scanout" | grep -qE 'filtered' && ok "ports report filtered" || echo "   (nmap state text varies)"

echo "-- 4. Positive drop: zero counters, scan, counter moves --"
$DC exec -T fw1 nft reset counters table inet filter >/dev/null 2>&1
$DC exec -T fw2 nft reset counters table inet filter >/dev/null 2>&1
$DC exec -T "$SCAN" nmap -Pn -p 502,1880 10.10.3.20 >/dev/null 2>&1
fw1drop=$($DC exec -T fw1 sh -c "nft list chain inet filter forward" 2>/dev/null | grep -i 'FW1-DROP' | grep -oE 'counter packets [0-9]+' | grep -oE '[0-9]+' | head -1)
echo "   fw1 FW1-DROP packets=${fw1drop:-0}"
[ "${fw1drop:-0}" -gt 0 ] && ok "corp->OT actively dropped+counted at fw1 (FW1-DROP)" || no "fw1 drop counter did not move"
$DC exec -T fw1 sh -c 'tail -n 3 /var/log/fw/fw.log' 2>/dev/null | sed 's/^/   fw1.log: /'

echo "-- 5. fw2 drops jumphost->PLC:502 (Modbus never crosses fw2) --"
$DC exec -T fw2 nft reset counters table inet filter >/dev/null 2>&1
$DC exec -T "$JUMP" nmap -Pn -p 502,1880,8080 10.10.3.20 10.10.3.10 >/dev/null 2>&1
# Match the general FW2-DROP rule only (trailing space excludes FW2-DROP-EGRESS).
fw2drop=$($DC exec -T fw2 sh -c "nft list chain inet filter forward" 2>/dev/null | grep 'FW2-DROP ' | grep -oE 'counter packets [0-9]+' | grep -oE '[0-9]+' | head -1)
echo "   fw2 FW2-DROP packets=${fw2drop:-0}"
[ "${fw2drop:-0}" -gt 0 ] && ok "fw2 dropped+counted 502 from jump host (FW2-DROP)" || no "fw2 drop counter did not move"
$DC exec -T fw2 sh -c 'grep -m1 "DPT=502" /var/log/fw/fw.log' 2>/dev/null | sed 's/^/   fw2.log: /' || echo "   (no 502 line yet)"

echo "-- 6. IPv6 is off everywhere (no global v6 address, no v6 path) --"
v6bad=""
for s in fw1 fw2 "$SCAN" hmi plc; do
  v6=$($DC exec -T "$s" sh -c 'ip -6 addr show scope global 2>/dev/null | grep -c "inet6"' 2>/dev/null | tr -d '[:space:]')
  [ "${v6:-0}" != "0" ] && v6bad="$v6bad $s"
done
[ -z "$v6bad" ] && ok "no container has a global IPv6 address" || no "global IPv6 present on:$v6bad"

echo "-- 7. Host publishes no OT port (EXPOSE is fine; only host-mapped is a fail) --"
# A real published port shows as 0.0.0.0:NNNN->  or  127.0.0.1:NNNN-> ; bare "1880/tcp" is EXPOSE only.
if $DC ps --format '{{.Names}} {{.Ports}}' 2>/dev/null | grep -E '(:502->|:1880->)'; then
  no "an OT port is host-published"
else
  ok "no OT port host-published (EXPOSE-only is fine)"
fi

echo "== GATE A result: $pass passed, $fail failed =="
[ "$fail" -eq 0 ]
