# Scenario 10 — Guacamole web brute force (hydra)

| | |
|---|---|
| **Control that stops it (after)** | Guacamole TOTP + lockout |
| **Before (weak target)** | attack succeeds (flat net / password SSH / all forwarding on) |
| **After (hardened lab)** | blocked — `attack.sh` exits non-zero (prevented=yes) |
| **Expected log / detection** | repeated failed web logins from one IP |
| **ATT&CK for ICS** | T0822,T0859 |

Run: `bash attacks/scenarios/10/attack.sh` (host-side; drives the attacker/jump host via compose exec).
Evidence: capture with `script -q -c '...' run.log` and `tcpdump -ni any -w cap.pcap` where a firewall is in play.
