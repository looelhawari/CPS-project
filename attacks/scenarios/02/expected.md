# Scenario 02 — SSH password brute force (hydra)

| | |
|---|---|
| **Control that stops it (after)** | cert+TOTP, no passwords, fail2ban |
| **Before (weak target)** | attack succeeds (flat net / password SSH / all forwarding on) |
| **After (hardened lab)** | blocked — `attack.sh` exits non-zero (prevented=yes) |
| **Expected log / detection** | >5 'authenticating user' from one IP in 60s; fail2ban Ban |
| **ATT&CK for ICS** | T0859,T0812 |

Run: `bash attacks/scenarios/02/attack.sh` (host-side; drives the attacker/jump host via compose exec).
Evidence: capture with `script -q -c '...' run.log` and `tcpdump -ni any -w cap.pcap` where a firewall is in play.
