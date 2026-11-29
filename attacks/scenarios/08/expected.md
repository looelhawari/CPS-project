# Scenario 08 — Modbus 502 from jump host

| | |
|---|---|
| **Control that stops it (after)** | fw2 allows only 1880/8080; no tools |
| **Before (weak target)** | attack succeeds (flat net / password SSH / all forwarding on) |
| **After (hardened lab)** | blocked — `attack.sh` exits non-zero (prevented=yes) |
| **Expected log / detection** | FW2-DROP dst=10.10.3.20 dpt=502 src=10.10.2.10; auditd execve |
| **ATT&CK for ICS** | T0855,T0869 |

Run: `bash attacks/scenarios/08/attack.sh` (host-side; drives the attacker/jump host via compose exec).
Evidence: capture with `script -q -c '...' run.log` and `tcpdump -ni any -w cap.pcap` where a firewall is in play.
