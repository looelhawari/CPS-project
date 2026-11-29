# Scenario 04 — SOCKS pivot (ssh -D)

| | |
|---|---|
| **Control that stops it (after)** | AllowTcpForwarding local + PermitOpen |
| **Before (weak target)** | attack succeeds (flat net / password SSH / all forwarding on) |
| **After (hardened lab)** | blocked — `attack.sh` exits non-zero (prevented=yes) |
| **Expected log / detection** | 'refused local port forward ... to :502' |
| **ATT&CK for ICS** | T0886,T0846 |

Run: `bash attacks/scenarios/04/attack.sh` (host-side; drives the attacker/jump host via compose exec).
Evidence: capture with `script -q -c '...' run.log` and `tcpdump -ni any -w cap.pcap` where a firewall is in play.
