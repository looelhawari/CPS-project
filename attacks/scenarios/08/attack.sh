#!/usr/bin/env bash
# S8 — Post-compromise: reach Modbus 502 from a shell on the jump host.
# The railway OT speaks HTTP on :8080 only; Modbus 502 is used NOWHERE in the
# railway system, so any 502 attempt is unambiguously hostile. Control: fw2 allows
# only 1880/8080 from the jump host (never 502); no tools on it.
SCEN=S8; . "$(dirname "$0")/../_lib.sh"
echo "[$SCEN] (shell on jump host) try Modbus 502 at the SEC slot (.20) + recon tools..."
# Attempt a raw TCP connect to 502 (bash /dev/tcp) -> fw2 drops it (FW2-DROP DPT=502).
R1=$(jh "timeout 5 bash -c 'exec 3<>/dev/tcp/$PLC/502' 2>&1 && echo OPEN502 || echo BLOCKED502")
# Try to actually write a register with pymodbus if present (it is NOT, by design).
R2=$(jh "command -v python3 >/dev/null 2>&1 && python3 -c 'from pymodbus.client import ModbusTcpClient as C; c=C(\"$PLC\",port=502,timeout=3); print(\"conn\", c.connect())' 2>&1 || echo NO-PYMODBUS")
# Recon tools present?
R3=$(jh "command -v nmap nc ncat 2>/dev/null || echo NO-RECON-TOOLS")
printf '  modbus: %s\n  pymodbus: %s\n  tools: %s\n' "$R1" "$R2" "$(echo $R3)"
echo "$R1" | grep -q 'OPEN502' && worked "Modbus 502 reachable from the jump host"
echo "$R2" | grep -qi 'conn True' && worked "pymodbus connected to the SEC slot :502"
blocked "Modbus 502 blocked by fw2; no recon tools on the jump host"
