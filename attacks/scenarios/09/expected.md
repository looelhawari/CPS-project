# Scenario 09 — Log deletion/tampering

| | |
|---|---|
| **Control that stops it (after)** | logs shipped in seconds; SIEM copy; heartbeat |
| **Before (weak target)** | attack succeeds (flat net / password SSH / all forwarding on) |
| **After (hardened lab)** | blocked — `attack.sh` exits non-zero (prevented=yes) |
| **Expected log / detection** | auditd PATH on /var/log/auth.log; source silent >5m |
| **ATT&CK for ICS** | T0872 |

Run: `bash attacks/scenarios/09/attack.sh` (host-side; drives the attacker/jump host via compose exec).
Evidence: capture with `script -q -c '...' run.log` and `tcpdump -ni any -w cap.pcap` where a firewall is in play.
