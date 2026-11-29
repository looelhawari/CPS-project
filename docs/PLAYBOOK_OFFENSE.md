# Implementation Playbook — Offense, Detection & Governance (M3, M4, M5)

Everything runs against **our own** lab ([CONTRACT.md](CONTRACT.md)). Nothing here is novel
exploit code — standard, documented tooling used to prove our own controls work. Each
`attacks/scenarios/NN/attack.sh` **exits non-zero when the attack is blocked** (so
`prevented=yes`).

---

## M3 — Red team

**Attacker** (`attacks/Dockerfile`, corp 10.10.1.66): `kalilinux/kali-rolling` + `openssh-client
hydra nmap proxychains4 ncat netcat-traditional python3 python3-scapy oathtool jq curl
iproute2`, `pip install pymodbus==3.6.9`. **Weak target** (`attacks/weak-target/`,
`ubuntu:22.04`): password SSH on, all forwarding on, root login on — everything the real jump
host is not, so M3 starts Day 1 without waiting for M2.

Evidence discipline per scenario: `script -q -c '<cmd>' scenarios/NN/run.log`, and `tcpdump
-ni any -w scenarios/NN/cap.pcap` where a firewall is in play. Save `before/` and `after/`.

| # | Attack | Control (after) | Log produced |
|---|--------|-----------------|--------------|
| 1 | Direct corp→OT bypass (nmap/curl to HMI/PLC) | fw1+fw2 default deny | `FW2-DROP … SRC=10.10.1.66 DST=10.10.3.x` |
| 2 | SSH password brute force (hydra) | cert+TOTP, no passwords, fail2ban | burst of `authenticating user` + `Ban 10.10.1.66` |
| 3 | TOTP replay / guess (oathtool) | `DISALLOW_REUSE` + `RATE_LIMIT 3 30` | `Invalid verification code` / `Rate limit … exceeded` |
| 4 | SOCKS pivot `ssh -D` into OT | `PermitOpen` + `AllowTcpForwarding local` | `refused local port forward … to 10.10.3.20 port 502` |
| 5 | SSH agent-forwarding hijack | `AllowAgentForwarding no` | auditd watch on `/tmp/ssh-*` (`-k sshsock`) |
| 6 | Stolen key / expired cert reuse | cert validity window | `Certificate invalid: expired` |
| 7 | Vendor login outside JIT window | JIT signing only within window | cert-expired line + no active `grants.csv` row |
| 8 | Modbus 502 from jump host (pymodbus) | fw2 allows only 1880/8080 | `FW2-DROP … DST=10.10.3.20 DPT=502`; auditd execve of nmap/nc/apt |
| 9 | Log deletion to hide tracks | logs shipped within seconds; SIEM keeps copy | auditd PATH on `/var/log/auth.log`; source silent >5 min |
| 10 | Guacamole web login brute force (hydra) | Guacamole TOTP + lockout | repeated `Authentication attempt … failed` |
| 11 | Tunnel left open after JIT window | session reaper | `JIT-REVOKE user=vendor1 pid=<n> reason=window_ended` |

**ATT&CK for ICS** (verify codes against attack.mitre.org/matrices/ics before the viva):
1 T0846,T0840 · 2 T0859,T0812 · 3 T0859 · 4 T0886,T0846 · 5 T0859,T0866 · 6 T0859 · 7 T0859,T0886 ·
8 T0855,T0869 · 9 T0872 · 10 T0822,T0859 · 11 T0886.

---

## M4 — Detection & monitoring

**Stack** (`monitoring/elk/`): elasticsearch 8.14.3 (single-node, security off, 1g heap),
logstash 8.14.3 (grok pipeline), kibana (bound `127.0.0.1:5601`), elastalert2 2.21.0. Wazuh
single-node kept as RAM-tight fallback (`monitoring/wazuh/`).

**Ingest:** each source writes to a shared volume; the **log-shipper** (10.10.9.20) mounts
them **read-only** and Filebeat ships to Logstash `10.10.9.10:5044`. The shipper is the only
thing bridging app-zone logs into mon_net, so a compromised jump host cannot reach back.
Filebeat inputs tag `fields.source_id`: `jumphost-auth`, `jumphost-audit`, `jumphost-tlog`
(ndjson), `fw1`, `fw2`, `guac`.

**Logstash grok** (`pipeline/ot.conf`): parse sshd (Accepted/Failed/refused local port
forward/Certificate invalid/pam_google_authenticator), nftables drops (`%{WORD:fw_prefix}-DROP
… SRC= DST= … PROTO= SPT= DPT=`), and JIT lines. Add `event_type`: `forward_denied`,
`cert_invalid`, `totp`, `fw_drop`, `jit_grant`, `jit_revoke`. Output →
`elasticsearch index => "otgw-%{+YYYY.MM.dd}"`.

**Rules** (`elastalert/rules/*.yaml`), one per scenario + the flatline:
- 01 `event_type:fw_drop AND dst_ip:10.10.3.0/24 AND src_ip:10.10.1.0/24` (frequency 1/1m)
- 02 5 failures/60s per `src_ip` (`Failed` OR `authenticating user`)
- 03 3/30s per `user` (`Invalid verification code` OR `Rate limit`)
- 04 `event_type:forward_denied` (any)
- 05 `source_id:jumphost-audit AND message:"/tmp/ssh-"` (any)
- 06/07 `event_type:cert_invalid` (any; 07 also correlates "no active grant")
- 08 `event_type:fw_drop AND src_ip:10.10.2.10 AND dpt:502` (+ auditd recon execve)
- 09 **flatline** on `fields.source_id`, 5-min window — catches log deletion AND a dead shipper
- 10 5 failed web logins/60s per `src_ip` (`source_id:guac`)
- 11 `event_type:jit_revoke` (any)

**MTTD:** the M3 harness stamps `event_type:attack_marker scenario:NN` into the index at each
scenario start; `MTTD = mean(alert_time − marker_time)`. Dashboard panels: login failures,
active sessions, firewall drops by dst, JIT grants vs revokes, cert-invalid attempts, source
health (flatline), time-to-alert.

---

## M5 — Governance & integration

**STRIDE** per asset (jump host, fw1/fw2, PLC, HMI, SIEM, CA) → control that answers it.
**NIST SP 800-207** tenet mapping, stated honestly: "We implement zero-trust principles; we do
not claim a full NIST ZTA (no PDP/PEP policy engine, no device posture)." **Traceability
matrix**: control → IEC 62443-3-3 SR / NERC CIP-005 clause → test evidence (verify every SR
number against the licensed text before the paper).

**Integration harness** `integration/run_all.sh`: `docker compose down -v && up -d --build`,
settle, then per scenario stamp the attack marker, run `attack.sh` (non-zero ⇒ prevented=yes),
poll the SIEM up to 120s for a matching ElastAlert hit (⇒ detected + ttd). Emits
`results.csv: scenario,prevented,detected,ttd_seconds`. **GATE C:** all 11 rows
`prevented=yes AND detected=yes`, and the heartbeat rule fires when a source is silenced.
Reports: prevention rate, detection coverage, MTTD, and the 1-hour normal-use false-positive count.
