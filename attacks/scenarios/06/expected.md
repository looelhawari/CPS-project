# Scenario 06 — Stolen key / expired cert reuse

| | |
|---|---|
| **Control that stops it (after)** | cert validity window |
| **Before (weak target)** | attack succeeds (flat net / password SSH / all forwarding on) |
| **After (hardened lab)** | blocked — `attack.sh` exits non-zero (prevented=yes) |
| **Expected log / detection** | 'Certificate invalid: expired' |
| **ATT&CK for ICS** | T0859 |

Run: `bash attacks/scenarios/06/attack.sh` (host-side; drives the attacker/jump host via compose exec).
Evidence: capture with `script -q -c '...' run.log` and `tcpdump -ni any -w cap.pcap` where a firewall is in play.
