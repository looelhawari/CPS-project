# Zero-Trust Secure Remote Access Gateway for OT — Full Technical Report

**Course:** Cyber-Physical Security · **Institution:** Arab Academy for Science, Technology & Maritime Transport (AAST) — College of Computing and Technology
**Deliverable:** Idea, architecture and implementation (detailed)

---

## 0. Executive summary

Remote access is the single most common way attackers get into an Operational Technology (OT)
network: a vendor laptop, a stolen VPN credential, a flat network between the corporate side and
the plant floor. This project designs, builds, runs and **attacks** a software-only lab that puts a
single, hardened, **zero-trust gateway** between an IT/corporate zone and a simulated OT network,
then proves the gateway holds up against **11 standard attacks** — each one both **prevented** and
**detected**.

The whole system is **software only**, runs in **Docker** on a laptop (Windows 11 + WSL2, 8 GB), and
is fully reproducible from a single command (or one double-click of `OT_Gateway.exe`). It implements
the zero-trust principles of **NIST SP 800-207**, the IT/OT boundary concept of **IEC 62443-3-3** and
**NERC CIP-005** (Purdue Level 3.5), and maps every attack to **MITRE ATT&CK for ICS**.

**Headline results:** segmentation proof 8/8, gateway-auth proof 6/6, attack scorecard **11/11
prevented and 11/11 detected**, mean time to detect ≈ **21–25 s**, log-tamper heartbeat **PASS**.

---

## 1. The idea — what problem this solves

### 1.1 Why OT remote access is the problem
Industrial control systems (PLCs, HMIs) were built for reliability, not security. Their protocols —
here **Modbus TCP (port 502)** — have **no authentication and no encryption**: anyone who can reach
the port can read and write control registers. Historically these networks were "air-gapped", but
real plants now need **remote access** for vendors, engineers and operators. That remote access is
exactly the path attackers abuse (Ukraine 2015/2016, many ransomware OT incidents).

### 1.2 The thesis
> If remote access is the way in, then make the remote-access gateway the **only** way in, give it
> **zero-trust** properties, and **monitor** it so thoroughly that any attempt is both stopped and
> seen.

### 1.3 What "zero trust" means here (NIST SP 800-207, applied)
- **No trust from network location.** Being on the corporate network grants nothing.
- **Per-user, per-resource access.** Each user may reach only the specific host:port they need.
- **Strong identity, every time.** Every login needs a **CA-signed certificate AND a TOTP code** —
  two independent factors — and no password is ever accepted.
- **Time-limited (just-in-time).** Access certificates are valid only for an approved window; a
  **session reaper** kills sessions when the window ends.
- **Assume breach + full monitoring.** Logs leave the sources immediately to a separate SIEM; a
  heartbeat fires if a source goes silent.

We are **honest about scope**: this is zero-trust *principles*, not a full NIST ZTA (there is no
dynamic policy engine and no device-posture/health check). Section 12 states the limits plainly.

---

## 2. Threat model (STRIDE + attacker position)

**Attacker position:** an adversary who already has a foothold on the **corporate network**
(10.10.1.0/24) — a phished workstation or a malicious insider — and wants to reach and manipulate the
**OT process** (the water tank). A secondary position is **post-compromise of the jump host** itself.

| STRIDE | Threat in this lab | Primary control |
|---|---|---|
| **S**poofing | Fake identity / stolen password | SSH **certificates** + **TOTP**; no passwords |
| **T**ampering | Alter the OT process / delete logs | Modbus kept inside OT; logs shipped read-only to SIEM |
| **R**epudiation | "It wasn't me" | Per-user certs, recorded admin shell (tlog), full SIEM trail |
| **I**nformation disclosure | Reach OT services / pivot | Two default-deny firewalls, per-user `PermitOpen` |
| **D**enial of service | — (explicitly out of scope) | Noted as a limitation |
| **E**levation of privilege | Forward-only account → shell/pivot | `nologin` accounts, `AllowTcpForwarding local`, no agent forwarding |

Full detail: `docs/THREAT_MODEL_STRIDE.md`.

---

## 3. Architecture

### 3.1 Network zones (the Purdue model, simplified)

```
          ┌─────────────────────────────────────────────────────────────────────┐
          │                         ADMIN / MONITORING PLANE                      │
          │   Kibana 5601   ElasticSearch   Logstash   ElastAlert2   Filebeat     │
          │          Firewall Console 8090      Attack Console 8095               │
          └─────────────────────────────────────────────────────────────────────┘
                 ▲ (logs arrive by READ-ONLY volume — no network path in)

 CORP ZONE (IT)              DMZ (Level 3.5)                 OT ZONE (plant floor)
 10.10.1.0/24               10.10.2.0/24                     10.10.3.0/24
 ┌───────────────┐   fw1    ┌────────────────────┐   fw2    ┌────────────────────┐
 │ corp-ws       │ ───────▶ │ jump host 10.10.2.10│ ──────▶ │ HMI  10.10.3.10:1880│
 │ attacker .66  │ default  │  (SSH cert + TOTP)  │ default │ PLC  10.10.3.20:502 │
 │               │  DENY    │ guacamole 10.10.2.20│  DENY   │      + web :8080    │
 └───────────────┘          └────────────────────┘         └────────────────────┘
      only allowed:               only allowed:
   corp→jump:22 (SSH)      jump→HMI:1880, jump→PLC:8080,
   corp→guac:8080 (web)    guac→HMI:1880   (502 NEVER crosses)
```

Four Docker networks, three of them `internal: true` (no NAT, no outside route), so the **only** path
between zones is a **multi-homed firewall container**. `mon_net` is non-internal purely so Docker can
publish Kibana to `127.0.0.1`; the "no path from the app zones into monitoring" property is preserved
by **topology** (no firewall is multi-homed onto `mon_net`; logs arrive only by read-only volume), not
by the flag.

### 3.2 Components (17 containers)

| Zone | Container(s) | Role |
|---|---|---|
| corp | `corp-ws`, `attacker` | legitimate workstation; red-team box (10.10.1.66) |
| boundary | `fw1`, `fw2` | nftables default-deny firewalls (IT→DMZ, DMZ→OT) |
| dmz | `jumphost` | the zero-trust SSH gateway |
| dmz | `guacamole`, `guacd`, `guacdb`, `guac-route` | browser-based alternative gateway |
| dmz→ca | (air-gapped) `ca` | offline SSH certificate authority |
| ot | `hmi` | Node-RED operator HMI (tank gauge) |
| ot | `plc` | tank PLC: Modbus 502 + web dashboard |
| mon | `elasticsearch`, `logstash`, `kibana`, `elastalert`, `log-shipper` | ELK SIEM + read-only shipper |
| admin | `fwpanel` | Firewall Control Console (out-of-band) |
| host | *(host-side python)* | Attack Range Console (host-side, drives the scenarios) |

### 3.3 The out-of-band problem (and the host firewall rule)
Docker's `internal: true` networks drop cross-zone packets in the kernel's `DOCKER-INTERNAL` chain
**before** they reach fw1/fw2, which would make the firewalls look like they "work" for the wrong
reason. `scripts/host_fw_setup.sh` adds one `DOCKER-USER` rule — *accept lab inter-zone traffic
10.10.0.0/16 and let fw1/fw2 enforce policy* — so the firewalls do the real work and we can prove it
with their own drop counters. This is a required setup step and is honestly documented.

---

## 4. The five controls (in depth)

### 4.1 Segmentation — two default-deny firewalls
Both firewalls are **nftables** with `policy drop` and stateful `ct state established,related accept`.

**fw1 (IT→DMZ) forward chain:**
```
ip saddr 10.10.1.0/24 ip daddr 10.10.2.10 tcp dport 22   accept   # corp → jump host SSH
ip saddr 10.10.1.0/24 ip daddr 10.10.2.20 tcp dport 8080 accept   # corp → Guacamole web
log prefix "FW1-DROP " group 1 counter drop                        # everything else
```
**fw2 (DMZ→OT) forward chain:**
```
ip saddr 10.10.2.10 ip daddr 10.10.3.10 tcp dport 1880 accept     # jump → HMI
ip saddr 10.10.2.10 ip daddr 10.10.3.20 tcp dport 8080 accept     # jump → PLC web
ip saddr 10.10.2.20 ip daddr 10.10.3.10 tcp dport 1880 accept     # Guacamole → HMI
ip saddr 10.10.3.0/24 log prefix "FW2-DROP-EGRESS " counter drop  # OT may not initiate out
log prefix "FW2-DROP " group 2 counter drop                        # everything else
```
**Modbus 502 is never in an allow rule** → it can never cross fw2. Drops are logged via **NFLOG +
ulogd** and counted, so we prove the firewall *actively dropped* a packet (a missing route would not
increment a counter).

### 4.2 One login flow — certificate + TOTP, least privilege (the jump host)
`sshd_config` enforces two factors and no passwords:
```
TrustedUserCAKeys /etc/ssh/user_ca.pub
AuthenticationMethods publickey,keyboard-interactive:pam   # cert AND TOTP — both required
PubkeyAuthentication yes
PasswordAuthentication no
AllowAgentForwarding no        # defeats agent-socket hijack (attack 5)
AllowTcpForwarding local       # only -L local forwards, never -R or -D (dynamic/SOCKS)
X11Forwarding no
```
Per-user **least-privilege forwarding** and forward-only accounts:
```
Match Group fwd-only           # operator1, engineer1, vendor1
    PermitTTY no
    ForceCommand /usr/sbin/nologin     # a stolen session cannot become a shell
Match User operator1  → PermitOpen 10.10.3.10:1880              # HMI only
Match User engineer1  → PermitOpen 10.10.3.10:1880 10.10.3.20:8080  # HMI + PLC web
Match User vendor1    → PermitOpen 10.10.3.20:8080             # PLC web only
Match User admin1     → AllowTcpForwarding no                  # manages the box, never tunnels to OT; recorded shell (tlog)
```
A compromised operator account can therefore open **one** tunnel to **one** port — and nothing else.

### 4.3 Just-in-time access — an air-gapped certificate authority
The CA (`ca/compose.ca.yaml`) runs **air-gapped** (its own isolated network, no route to the zones)
and its private key never leaves it. Scripts:
- `setup_ca.sh` — generates the user/host CA key pairs (`ca/store`).
- `enroll_key.sh <user> <minutes>` — issues a user certificate valid for a bounded window.
- `sign_access.sh <user> <ticket> <minutes> <approver>` — **JIT grant**: signs a short-lived access
  cert tied to an approval, emitting a `JIT-GRANT` log line.
- `revoke.sh` — revocation.

A certificate **expiring does not close an already-open session**, so a **session reaper** on the jump
host kills sessions when their window ends and logs `JIT-REVOKE … reason=window_ended` (attack 11).

### 4.4 Tamper-evident monitoring — the SIEM
**ELK 8.14.3** + **ElastAlert2 2.21.0**. Sources write logs to shared volumes; a **Filebeat**
`log-shipper` mounts those volumes **read-only** and ships to **Logstash** (grok parsing) →
**Elasticsearch** (index `otgw-*`) → **Kibana** dashboard *"OT Gateway — Security Monitoring"*.
Because logs leave the source within seconds and the shipper is read-only, **deleting a log on a
compromised host does not erase the evidence** (attack 9). Eleven ElastAlert rules (one per scenario)
run on `otgw-*`:

| Rule | Type | Fires on |
|---|---|---|
| S01 direct corp→OT | frequency | burst of FW-DROP from corp to OT |
| S02 ssh brute force | frequency | repeated SSH auth failures |
| S03 totp abuse | frequency | repeated keyboard-interactive failures |
| S04 forward denied | any | PermitOpen / forwarding refusal |
| S05 agent socket hunt | any | auditd `sshsock` watch trips |
| S06 cert invalid | any | certificate rejected |
| S07 outside jit window | any | login with expired/!active cert |
| S08 modbus from jumphost | any | FW2-DROP with DPT=502 |
| **S09 source silent** | **flatline** | **a log source goes quiet (heartbeat)** |
| S10 guacamole brute force | frequency | repeated Guacamole login failures |
| S11 jit revoke window ended | any | `JIT-REVOKE reason=window_ended` |

### 4.5 Safe, repeatable testing
The PLC tank logic **clamps 0–100 %** (nothing dangerous is representable), every run starts from a
clean `up`, and the whole suite is one command. This makes the attacks safe to run live in front of
an examiner.

---

## 5. Implementation detail by component

### 5.1 Firewalls (`infra/fw`, Alpine 3.20)
nftables rulesets (`fw1.nft`, `fw2.nft`), `ulogd` + `ulogd-json` for NFLOG drop logging to
`/var/log/fw/fw.log`, `conntrack-tools`, `tcpdump`. Multi-homed onto two zones each; own the `.1`
router address each zone's hosts point at.

### 5.2 Jump host (`jumphost`, Debian 12)
OpenSSH server with the config in §4.2; `libpam-google-authenticator` for TOTP; **fail2ban**
(aggressive) to ban brute-forcers; **auditd** (with an **inotify** fallback because the WSL2 kernel
blocks auditd in-container) watching `/tmp` for agent-socket hunts; **tlog** recording admin1's shell;
**rsyslog** shipping `auth.log` to the SIEM volume. Forward-only users are created with
`-s /usr/sbin/nologin`.

### 5.3 Certificate authority (`ca`, Alpine 3.20)
Air-gapped `ssh-keygen`-based CA; keys and issued certs in a `0700` bind-mounted `ca/store`; JIT
signing scripts under `ca/jit`.

### 5.4 Browser gateway (`gateway-alt`)
**Apache Guacamole 1.5.5** (`guacamole` web app + `guacd` proxy) backed by **PostgreSQL 16**, with
**TOTP** enabled. Login = `guacadmin` / `guacadmin` + TOTP. Its stored connections SSH **into the
hardened jump host**, which refuses passwords — so clicking a connection shows **"Log in failed"**,
which is the control working (the browser path is subject to the same cert+TOTP policy). A
`guac-route` sidecar restores the DMZ→corp return path.

### 5.5 OT devices
- **PLC** (`infra/plc`, Python 3.11 + **pymodbus 3.6.9**): runs the control logic of `tank.st`
  (IEC 61131-3) — hysteresis pump control (on < 40 %, off > 80 %) with a hard 0–100 % clamp — as a
  **Modbus TCP server on :502** (holding reg 0 = level×100, coil 0 = pump, coil 1 = hi-alarm) plus a
  **web dashboard on :8080** (animated tank, live level/pump/alarm, Modbus register table, and
  AUTO/MANUAL **pump control buttons**). OpenPLC_v3 was attempted (`Dockerfile.openplc`) but its
  source build fails on current systems; pymodbus reproduces identical, testable semantics.
- **HMI** (`infra/hmi`, Node-RED 3.1): a live **SVG tank gauge** at `/tank`, built from **core
  Node-RED nodes only** (`http in/response`, `template`, `http request`, `function`) for a reliable
  build — it polls the PLC web page and renders level/pump/alarm.

### 5.6 SIEM (`monitoring`)
ELK 8.14.3 as in §4.4; ElastAlert2 rules under `monitoring/`; Kibana dashboard provisioned.

### 5.7 The two admin dashboards (added for the live demo)
- **Firewall Control Console** (`admin/compose.fwpanel.yaml`, Python 3.12 + docker SDK, port 8090):
  shows live fw1/fw2 drop counters, allowed paths and recent blocked packets, and offers **reversible
  traffic toggles** (open Modbus 502; cut corp→Guacamole; cut corp→SSH) plus **Restore secure
  defaults**. It drives nftables via the **Docker API** (no network path into any zone) and only ever
  adds/removes rules tagged `PANEL-*`, so the frozen contract is never touched.
- **Attack Range Console** (`attacks/console/server_host.py`, host-side Python, port 8095): lists the
  11 scenarios with what each does, the control, the expected detection and the MITRE codes; shows the
  **real `attack.sh` commands**; **runs** each attack live, streams the output, and reports
  **PREVENTED / SUCCEEDED**. It runs host-side (not containerized) because the CA-based scenarios
  (07/11) launch CA containers with host bind mounts, which cannot be done from inside a container.

---

## 6. The 11 attacks (MITRE ATT&CK for ICS)

| # | Attack | Control that stops it | Expected detection | ATT&CK (ICS) |
|---|---|---|---|---|
| 1 | Direct corp→OT bypass (nmap/curl) | fw1+fw2 default deny | FW-DROP src=10.10.1.66 | T0846, T0840 |
| 2 | SSH password brute force (hydra) | no passwords; cert+TOTP; fail2ban | auth failures → ban | T0859, T0812 |
| 3 | TOTP replay / guess | DISALLOW_REUSE + rate limit | keyboard-interactive failures | T0859 |
| 4 | SOCKS pivot into OT (ssh -D) | `AllowTcpForwarding local` + `PermitOpen` | forwarding denied; fw2 drop | T0886, T0846 |
| 5 | SSH agent-forwarding hijack | `AllowAgentForwarding no` | auditd `sshsock` watch trips | T0859, T0866 |
| 6 | Stolen key after cert expiry | certs valid only in window | cert-invalid | T0859 |
| 7 | Vendor outside JIT window | JIT cert expired outside window | auth denied; no JIT-GRANT | T0859, T0886 |
| 8 | Modbus 502 from the jump host | fw2 allows only 1880/8080; no tools on host | FW2-DROP DPT=502 | T0855, T0869 |
| 9 | Log deletion / tampering | read-only shipping; SIEM copy; heartbeat | evidence survives; flatline | T0872 |
| 10 | Guacamole web brute force (hydra) | Guacamole TOTP | login failures from .66 | T0822, T0859 |
| 11 | Tunnel left open after window | session reaper (~60 s) | `JIT-REVOKE reason=window_ended` | T0886 |

Each `attack.sh` exits **non-zero when blocked** (so the harness records `prevented=yes`) and zero
only if the attack actually succeeds against the hardened lab. Full mapping: `attacks/ATTACK_MAP.md`.

---

## 7. Verification & results

The build follows **STEP 0 → TRACK A → TRACK B → TRACK C → FINAL** with a green **gate** at each
stage:

| Gate | What it proves | Result |
|---|---|---|
| **GATE A** | Segmentation — every blocked path is blocked, every allowed path works, drops are counted | **8/8** |
| **GATE B** | Gateway auth — cert+TOTP required, password refused, per-user PermitOpen, reaper kills expired sessions | **6/6** |
| **GATE C** | Attack suite — 11 attacks, prevention and detection scored separately | **11/11 prevented · 11/11 detected** |

**Mean time to detect (MTTD):** ≈ **21–25 s** across runs (most detections in 2–20 s; the JIT-reaper
case is ~140 s by design because it waits out the window). **Heartbeat (flatline) test: PASS.**
Results are written to `integration/results/latest.csv` and timestamped folders; `integration/run_all.sh`
is the harness.

---

## 8. The six dashboards (what the examiner sees)

| # | Dashboard | URL | Purpose |
|---|---|---|---|
| 1 | HMI (tank gauge) | `http://127.0.0.1:1880/tank` | the live OT process (operator view) |
| 2 | PLC (tank + pump) | `http://127.0.0.1:8088/` | controller dashboard with control buttons |
| 3 | **Firewall Console** | `http://127.0.0.1:8090/` | live drop counters + reversible traffic toggles |
| 4 | **Attack Console** | `http://127.0.0.1:8095/` | run the 11 attacks live, see commands + result |
| 5 | Guacamole | `http://127.0.0.1:8081/guacamole/` | browser gateway login (TOTP) |
| 6 | Kibana | `http://127.0.0.1:5601` | SIEM dashboard (drops, auth failures, JIT, heartbeat) |

The OT/DMZ web UIs are **not** published to the host (that is the security model); `integration/view.sh`
starts out-of-band `socat` relays on an admin bridge so they can be shown in a browser during the demo.

---

## 9. Technology stack (summary)

Docker + Compose on Windows 11/WSL2 · **nftables + ulogd** (firewalls) · **OpenSSH + SSH CA +
libpam-google-authenticator (TOTP) + fail2ban + auditd + tlog + rsyslog** (jump host) · **Apache
Guacamole 1.5.5 + PostgreSQL 16** (browser gateway) · **pymodbus 3.6.9** (PLC/Modbus) · **Node-RED
3.1** (HMI) · **Elastic Stack 8.14.3 + ElastAlert2 2.21.0** (SIEM) · **Python docker SDK** (firewall
console) · offense: **nmap, hydra, proxychains4, scapy, oathtool, sshpass** · launcher: **C# / .NET**.
Full version-accurate inventory: `docs/TECH_STACK.md`.

---

## 10. How to run

**One double-click:** `OT_Gateway.exe` brings up all 17 containers + the host firewall rule + the
viewers + the two consoles, opens the 6 dashboards, runs the 11 attacks and prints the scorecard.

**By hand:**
```bash
docker-compose -f compose.yaml up -d      # bring up the lab
bash scripts/host_fw_setup.sh             # required host firewall rule
bash integration/view.sh                  # start viewers + attack console
bash integration/run_all.sh               # run the 11 attacks → results/latest.csv
bash integration/demo.sh                  # narrated live demo
```
Requirements: Docker Desktop running + Git for Windows. Demo script: `docs/DEMO_RUNBOOK.md`.

---

## 11. Repository structure

```
compose.yaml                 root assembly (networks, includes)
infra/      fw/ hmi/ plc/ endpoint/ scanner/     firewalls + OT devices
jumphost/                    the zero-trust SSH gateway
ca/                          air-gapped certificate authority (+ JIT scripts)
gateway-alt/                 Guacamole browser gateway
monitoring/                  ELK SIEM + ElastAlert rules
attacks/     scenarios/01..11, console/           the 11 attacks + attack console
admin/                       firewall console (fwpanel)
integration/                 run_all.sh, demo.sh, view.sh, results/
scripts/     host_fw_setup.sh
docs/        CONTRACT.md, PLAYBOOK_*, THREAT_MODEL_STRIDE.md, NIST_800-207_MAPPING.md,
             TRACEABILITY.md, DEMO_RUNBOOK.md, TECH_STACK.md, FULL_REPORT.md (this file)
submission/  the PPT + Word report + launcher source
OT_Gateway.exe               one-button launcher
```

---

## 12. Limitations (stated honestly)

- **Not a full NIST ZTA.** We apply the *principles* (no location trust, per-resource access,
  time-limited, re-checked each login, monitored) but there is **no dynamic policy engine** and **no
  device-posture / health attestation**.
- **PLC runtime.** OpenPLC_v3's source build fails on current systems, so the PLC runs a **pymodbus**
  program executing the same `tank.st` control logic (identical Modbus 502 behaviour + clamp), fully
  reproducible.
- **auditd on WSL2.** The WSL2 kernel blocks auditd in-container, so the jump host uses an **inotify**
  fallback that emits the same `sshsock` events.
- **TOTP vs real-time phishing.** TOTP does not fully stop a real-time relay proxy; short cert
  windows, JIT and per-port limits keep the blast radius small even then.
- **DoS is out of scope** by design.

---

## 13. Conclusion

The project demonstrates, end-to-end and reproducibly, that a **single hardened zero-trust gateway**
plus **thorough monitoring** can make remote access into an OT network both **safe** and **observable**:
every one of 11 standard attacks is prevented *and* detected, segmentation is proven by the firewalls'
own drop counters, and the design maps cleanly onto NIST SP 800-207, IEC 62443, NERC CIP-005 and MITRE
ATT&CK for ICS — while being honest about what it does and does not claim.
