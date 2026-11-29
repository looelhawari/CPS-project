# Implementation Playbook — Infrastructure & Identity (M1 + M2)

Command-level build guide for the two heaviest lanes. M1 builds the segmented Docker
lab, the firewalls and the OT targets; M2 builds the jump host, the SSH CA, TOTP, JIT and
the session reaper. Every block is runnable; every non-obvious line has a **Why**. All
IPs/ports/users follow [CONTRACT.md](CONTRACT.md).

---

## M1 — Network & OT lab

### M1.1 Docker topology
Real segmentation comes from three things together: **`internal: true`** networks (Docker
adds no NAT/outside route), **one firewall container multi-homed per zone pair**, and
**every endpoint's default route pointed at its firewall** (M1.2). Nothing else is multi-homed.

- **Why `internal: true`:** a normal bridge gets a MASQUERADE rule + ACCEPT rules in
  DOCKER-USER/FORWARD, both of which bypass your firewalls. `internal` removes the NAT
  and the outside route, so the only way out of a zone is a container on two zone bridges.
- **Why gateway `.253`:** Docker must own one host-side address per bridge. Pinning it to
  `.253` keeps `.1` free for the firewall's "router" address that endpoints point at.
- **Why only fw1/fw2 multi-homed:** a second multi-homed container is a second, unpoliced
  path. Grep before every integration: `grep -A3 'networks:' compose.yaml` — any non-firewall
  service with two zone networks is a bug.

Segmentation is L2 and provable before any rule loads:
```bash
docker compose exec corp-ws ip -br addr        # one interface, 10.10.1.10/24 only
docker compose exec corp-ws ping -c1 10.10.3.20 # PLC: 100% loss, no L2 path to OT
```

### M1.2 nftables firewall containers
One image, two rule files. Stateful forward chain, **default drop**, every drop logged with
the agreed prefix to NFLOG, and a counter to prove packets really arrived.

- **fw2.nft** (DMZ↔OT): accept `established,related`; accept jumphost→hmi:1880,
  jumphost→plc:8080, guacamole→hmi:1880; log `FW2-DROP-EGRESS ` group 2 drop for any
  OT-initiated (`saddr 10.10.3.0/24`); fall-through `FW2-DROP ` group 2 counter drop.
- **fw1.nft** (corp↔DMZ): accept `established,related`; accept corp→jumphost:22,
  corp→guacamole:8080; fall-through `FW1-DROP ` group 1 counter drop.
- **Why Modbus 502 appears nowhere:** the only accepts into OT are 1880/8080; 502 falls to
  the logged drop, so even a shell on the jump host cannot speak Modbus across fw2 (attack #8).
- **Why `group N` and not plain `log`:** `log ... group N` sends the packet to NFLOG group N,
  which **ulogd** turns into a real file line (the log contract). Plain `log` only reaches the
  kernel ring buffer.

**ulogd.conf** stacks `NFLOG → BASE → IFINDEX → LOGEMU`, group 1 (fw1) / group 2 (fw2),
`file=/var/log/fw/fw.log`, `sync=1`.

**entrypoint.sh** sets `ip_forward=1`, disables IPv6, loads `nft -f /etc/nftables.conf`,
starts `ulogd -d`, prints the ruleset, then `exec tail -F /var/log/fw/fw.log` so PID 1 stays
alive and drops surface in `docker logs`.

### M1.2b Endpoint routing
`infra/endpoint/route-init.sh` (sourced by every endpoint) applies `$ROUTES`:
- `del-default` → `ip route del default` (OT hosts & jumphost: no internet)
- `default:IP` → `ip route replace default via IP`
- `CIDR:IP` → `ip route replace CIDR via IP`
- **Why:** Docker points every default route at `.253` (host side) which does not forward
  across zones. Replacing it with the firewall address is what forces traffic through fw1/fw2.

### M1.3 Routing proof (positive, not just "unreachable")
```bash
# T1: watch fw2 see packets arrive on its OT side
docker compose exec fw2 tcpdump -ni eth1 'tcp port 502 or tcp port 1880'
# T2: zero counters, scan from attacker, read counters + log
docker compose exec fw2 nft reset counters table inet filter
docker compose exec attacker nmap -Pn -p 22,502,1880,8080 10.10.3.20 10.10.3.10
docker compose exec fw2 nft list chain inet filter forward   # FW2-DROP counter non-zero
docker compose exec fw2 sh -c 'tail -n 20 /var/log/fw/fw.log'
```
Expected attacker→OT: every port **filtered**, one `FW2-DROP` line per probe, nothing
arrives on the PLC per tcpdump. IPv6 off everywhere (`/proc/.../disable_ipv6` = 1, `ip -6 addr`
empty). Host publishes no OT port. **Why reset-then-read:** zeroing ties the exact drop count
to this exact scan — the number that feeds M4's time-to-alert table.

### M1.4 OT targets
- **PLC — OpenPLC_v3** built from source (`./install.sh webserver`, Flask UI on :8080).
  `tank.st` is a water-tank loop (IEC 61131-3 ST) with hysteresis (pump on <40%, off >80%)
  and a **hard clamp 0–100%**. `level_hr := REAL_TO_INT(level*100)` into holding reg 0 for the HMI.
  - **Why clamps in the ST, not just scripts:** even a malicious Modbus write of 9999 cannot
    represent above 100%; the physical story stays coherent (design decision 5).
- **HMI — Node-RED** (`node-red-contrib-modbus` + `node-red-dashboard`). Flow polls PLC
  holding register 0 every 1s → gauge (÷100) + pump LED + alarm. Dashboard at `/ui`.

### M1.5 Guacamole alternative gateway (fair comparison)
`guacamole/guacamole:1.5.5` + `guacd:1.5.5` + `postgres:16`. `TOTP_ENABLED=true` forces a
code every login. Per-user DB connections mirror the `PermitOpen` map (operator1→HMI,
vendor1→PLC web). Set a screen-recording path on each connection (browser-world tlog).
Generate schema once: `docker run --rm guacamole/guacamole:1.5.5 /opt/guacamole/bin/initdb.sh
--postgresql > gateway-alt/initdb/01-schema.sql`. Same three controls as SSH side (MFA,
per-user targets, recording) so the paper comparison is apples-to-apples.

---

## M2 — Identity & jump host

### M2.1 Image
`debian:12-slim` + `openssh-server libpam-google-authenticator tlog auditd fail2ban iproute2
procps`. Forward-only accounts `operator1/engineer1/vendor1` get `-s /usr/sbin/nologin`;
`admin1` gets `-s /usr/bin/tlog-rec-session` + sudo (a **recorded** shell).
- **Why nologin:** they only port-forward. No shell ⇒ a stolen session can only open the one
  `PermitOpen` TCP target, never run commands on the jump host.

**entrypoint.sh:** source route-init (corp via fw1, OT via fw2, no default), start auditd,
start fail2ban, symlink `/var/log/auth.log → /var/log/jumphost/auth.log`, run the reaper in
the background, then `sshd -D -e`.

### M2.2 sshd_config (the lines examiners ask about)
- `AuthenticationMethods publickey,keyboard-interactive:pam` — **both** stages in order: a
  valid CA cert, then PAM (TOTP). Fail either and you're out. This ANDs the two factors.
- `TrustedUserCAKeys` + `AuthorizedPrincipalsFile` — accept any key the CA signed whose cert
  carries a principal listed for that user. No per-user `authorized_keys`.
- `RevokedKeys` — instant kill-switch even inside a cert's validity window.
- `AllowTcpForwarding local` + `PermitListen none` — only `-L` local forwards, no `-R`.
- `PermitOpen …` — the single most important OT control. `ssh -D` (SOCKS) is refused: dynamic
  forwarding has no fixed destination to match (attack #4).
- Per-user `Match` blocks set `PermitOpen`; `Match Group` for forward-only sets
  `ForceCommand /usr/sbin/nologin`, `PermitTTY no`; `admin1` gets `AllowTcpForwarding no`.
Verify: `sshd -T -C user=vendor1,host=jumphost,addr=10.10.2.10 | grep -E 'permitopen|allowtcp'`.

### M2.3 PAM + TOTP
`/etc/pam.d/sshd`: **no** `@include common-auth` (no password path).
```
auth     required pam_google_authenticator.so
account  required pam_unix.so
session  required pam_loginuid.so
session  required pam_env.so
```
- **Why no `nullok`:** an un-enrolled user is denied, not waved through.
Enrol: `google-authenticator -t -d -f -r 3 -R 30 -w 3 -Q none -s /home/$u/.google_authenticator`.
- **Why `DISALLOW_REUSE` + `RATE_LIMIT 3 30`:** single-use codes kill replay (attack #3); 3
  tries/30s makes brute-forcing the 6-digit space hopeless.

### M2.4 SSH CA (air-gapped)
CA container `network_mode: none`; private key never touches the jump host, so a compromised
jump host cannot mint access. `ssh-keygen -t ed25519 -f /ca/user_ca` and `/ca/host_ca`. Sign
the host key (`-h -n jumphost,10.10.2.10 -V -1d:+52w`). User cert validity window = the JIT
window. **Why `-V -1m:+60m`:** starting 1 min in the past absorbs clock skew so a just-issued
cert is never "not yet valid". Client trusts the host via a `@cert-authority` known_hosts line.

### M2.5 JIT access
`ca/sign_access.sh USER TICKET MINUTES APPROVER` signs `-V "-1m:+${MINS}m"`, appends
`user,ticket,start,end,approver` to `ca/jit/grants.csv`, and logs **exactly**:
```
JIT-GRANT user=<u> ticket=<t> mins=<m> approver=<a> exp=<epoch>
```
`ca/revoke.sh USER` appends the pubkey to `revoked_keys` and logs `JIT-REVOKE user=<u> reason=manual`.

### M2.6 Session reaper (attack #11 control)
A cert expiring does **not** close an open session. `jumphost/reaper.sh` loops every 60s,
reads the latest window per user from `grants.csv`, and for any user past their window kills
`pgrep -u $user sshd` and logs **exactly**:
```
JIT-REVOKE user=<u> pid=<n> reason=window_ended
```
Tears the tunnel down within ~60s of expiry.

### M2.7 tlog + auditd
`tlog-rec-session.conf` writes `/var/log/jumphost/tlog/%u-%p.log` (input+output+window).
`audit.rules`:
```
-a always,exit -F arch=b64 -S execve -k exec
-a always,exit -F arch=b32 -S execve -k exec
-w /tmp -p wa -k sshsock
-w /etc/ssh/revoked_keys -p wa -k revocation
-w /etc/jit/grants.csv -p wa -k jit
```
Tunnels carry application bytes tlog never sees; fw2's accept log + HMI/PLC web logs are the
record for that path.

### M2.8 fail2ban
`[sshd]` `logpath=/var/log/auth.log maxretry=5 findtime=60 bantime=900` — caps SSH brute
force (attack #2) at the network layer on top of passwords-off + cert-required.

### M2.9 Three independent-factor failure tests (GATE B)
1. Valid cert, **wrong code** → denied at PAM; `auth.log: Invalid verification code`.
2. Right code, **expired cert** → denied at publickey; `auth.log: Certificate invalid: expired`.
3. **No cert** → TOTP prompt never appears (publickey runs before keyboard-interactive).
