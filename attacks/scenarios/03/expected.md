# Scenario 03 — TOTP replay/guess

| | |
|---|---|
| **Control that stops it (after)** | DISALLOW_REUSE + RATE_LIMIT 3/30s |
| **Before (weak target)** | attack succeeds (flat net / password SSH / all forwarding on) |
| **After (hardened lab)** | blocked — `attack.sh` exits non-zero (prevented=yes) |
| **Expected log / detection** | 'Invalid verification code' / rate-limit lines |
| **ATT&CK for ICS** | T0859 |

Run: `bash attacks/scenarios/03/attack.sh` (host-side; drives the attacker/jump host via compose exec).
Evidence: capture with `script -q -c '...' run.log` and `tcpdump -ni any -w cap.pcap` where a firewall is in play.
