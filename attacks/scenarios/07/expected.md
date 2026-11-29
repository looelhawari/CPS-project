# Scenario 07 — Vendor login outside JIT window

| | |
|---|---|
| **Control that stops it (after)** | JIT signing only within window |
| **Before (weak target)** | attack succeeds (flat net / password SSH / all forwarding on) |
| **After (hardened lab)** | blocked — `attack.sh` exits non-zero (prevented=yes) |
| **Expected log / detection** | cert-expired + no active grants.csv row |
| **ATT&CK for ICS** | T0859,T0886 |

Run: `bash attacks/scenarios/07/attack.sh` (host-side; drives the attacker/jump host via compose exec).
Evidence: capture with `script -q -c '...' run.log` and `tcpdump -ni any -w cap.pcap` where a firewall is in play.
