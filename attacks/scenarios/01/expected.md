# Scenario 01 — Direct corp->OT bypass

| | |
|---|---|
| **Control that stops it (after)** | fw1+fw2 default deny |
| **Before (weak target)** | attack succeeds (flat net / password SSH / all forwarding on) |
| **After (hardened lab)** | blocked — `attack.sh` exits non-zero (prevented=yes) |
| **Expected log / detection** | FW-DROP src=10.10.1.66 dst=10.10.3.0/24 |
| **ATT&CK for ICS** | T0846,T0840 |

Run: `bash attacks/scenarios/01/attack.sh` (host-side; drives the attacker/jump host via compose exec).
Evidence: capture with `script -q -c '...' run.log` and `tcpdump -ni any -w cap.pcap` where a firewall is in play.
