# Scenario 05 — SSH agent-forwarding hijack

| | |
|---|---|
| **Control that stops it (after)** | AllowAgentForwarding no |
| **Before (weak target)** | attack succeeds (flat net / password SSH / all forwarding on) |
| **After (hardened lab)** | blocked — `attack.sh` exits non-zero (prevented=yes) |
| **Expected log / detection** | auditd watch on /tmp/ssh-* (-k sshsock) |
| **ATT&CK for ICS** | T0859,T0866 |

Run: `bash attacks/scenarios/05/attack.sh` (host-side; drives the attacker/jump host via compose exec).
Evidence: capture with `script -q -c '...' run.log` and `tcpdump -ni any -w cap.pcap` where a firewall is in play.
