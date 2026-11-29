# Scenario 11 — Tunnel open after JIT window

| | |
|---|---|
| **Control that stops it (after)** | session reaper |
| **Before (weak target)** | attack succeeds (flat net / password SSH / all forwarding on) |
| **After (hardened lab)** | blocked — `attack.sh` exits non-zero (prevented=yes) |
| **Expected log / detection** | JIT-REVOKE user=vendor1 pid=<n> reason=window_ended |
| **ATT&CK for ICS** | T0886 |

Run: `bash attacks/scenarios/11/attack.sh` (host-side; drives the attacker/jump host via compose exec).
Evidence: capture with `script -q -c '...' run.log` and `tcpdump -ni any -w cap.pcap` where a firewall is in play.
