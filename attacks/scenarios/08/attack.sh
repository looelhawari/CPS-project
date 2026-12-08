#!/usr/bin/env bash
# S8 — Post-compromise: reach Modbus 502 from a shell on the jump host.
# Control: fw2 allows only 1880/8080 from the jump host (never 502); no tools on it.
SCEN=S8; . "$(dirname "$0")/../_lib.sh"
echo "[$SCEN] (shell on jump host) try Modbus 502 at the PLC + recon tools..."
# Attempt a raw TCP connect to 502 (bash /dev/tcp) -> fw2 drops it (FW2-DROP DPT=502).
R1=$(jh "timeout 5 bash -c 'exec 3<>/dev/tcp/$PLC/502' 2>&1 && echo OPEN502 || echo BLOCKED502")
# Try to actually write a register with pymodbus if present (it is NOT, by design).
R2=$(jh "command -v python3 >/dev/null 2>&1 && python3 -c 'from pymodbus.client import ModbusTcpClient as C; c=C(\"$PLC\",port=502,timeout=3); print(\"conn\", c.connect())' 2>&1 || echo NO-PYMODBUS")
# Recon tools present?
R3=$(jh "command -v nmap nc ncat 2>/dev/null || echo NO-RECON-TOOLS")
printf '  modbus: %s\n  pymodbus: %s\n  tools: %s\n' "$R1" "$R2" "$(echo $R3)"
echo "$R1" | grep -q 'OPEN502' && worked "Modbus 502 reachable from the jump host"
echo "$R2" | grep -qi 'conn True' && worked "pymodbus connected to the PLC"
# LIVENESS ANCHOR. "502 blocked" is only meaningful if the PLC is up and fw2 is
# filtering SELECTIVELY. The allowed port (8080) must be reachable from the jump
# host; if it is not, the 502 failure could be a dead PLC, not a firewall rule
# (EI-001 lesson). Proves fw2 permits 8080 while dropping 502 from the same source.
ALLOWED=$(jh "timeout 5 bash -c 'exec 3<>/dev/tcp/$PLC/8080' 2>/dev/null && echo UP || echo DOWN")
echo "  allowed path PLC:8080 from jump host: $ALLOWED"
if [ "$ALLOWED" != "UP" ]; then
  echo "[$SCEN] SETUP FAILED: PLC:8080 (the allowed port) is not reachable from the"
  echo "  jump host, so the 502 block cannot be attributed to selective fw2 filtering."
  exit 2
fi
blocked "Modbus 502 blocked by fw2 while 8080 is allowed; no recon tools on the jump host"
