# The Whole Project, Explained — team study guide

Read this once and you can defend any part of the project. It covers the idea, why it
matters, every concept, the architecture, how traffic flows, the 18 attacks, the detection
pipeline, the cycles, the standards, and a big Q&A. Keep `docs/RAILWAY_CONTRACT.md` (the
frozen facts) and `docs/STATUS.md` (the status) open beside it.

> **Protected environment: a simulated railway.** The OT we defend is a railway
> signalling system — an Operations Control Center (**OCC**), a Signalling Equipment
> Controller (**SEC**) and a read-only **Interlocking Monitoring Service** — in the
> reused OT slots `10.10.3.10/.20/.40`. Earlier versions of this guide described a
> **water-tank** PLC/HMI; that is now **legacy implementation history** (retired —
> see `docs/RAILWAY_SIMULATION_DESIGN.md` §5). Where a section below still says
> "tank"/"Node-RED"/"Modbus", read it as the legacy demonstrator; the railway
> equivalent is OCC (hmi:1880), SEC (plc:8080, HTTP/JSON, **no Modbus**) and the
> interlocking service (rail-ilk:8080). Defence is now **two layers** — the
> zero-trust gateway (security) and the interlocking engine (safety) — scored
> separately. No SIL/ETCS/CBTC or safety-certification claim is made.

---

## 1. The idea in one paragraph

Critical infrastructure (power, water, **railways**) runs **OT** — Operational Technology. A
railway's signalling, interlocking and control room are high-consequence OT. Engineers and
outside vendors need **remote access** to it, and that remote access is the **#1 way attackers
get into OT**. We built the single, locked-down **doorway** between the corporate IT network
and a **simulated railway OT network**: a **Zero-Trust Secure Remote Access Gateway**.
Everything runs in Docker — no hardware. Then we **attacked our own gateway** with **18**
standard attacks and **hardened it until each attack both fails and is detected**, while a
second layer — the **interlocking engine** — refuses any *unsafe* railway command. It's a
**defend → attack → fix → measure** project, motivated by the recognised ENISA railway risk
scenario (not a claimed historical catastrophe — see `docs/FULL_REPORT.md`).

**Analogy:** think of OT as a bank vault. Instead of letting staff walk in from the street, we
force everyone through **one guarded airlock** (the jump host): you must show a **signed ID
badge** (certificate) **and** a **one-time code** (TOTP), the guard only lets you into the
**one room you're allowed into** (per-user port), your badge **expires on a timer** (just-in-
time), a **camera records** admins, and **every event is logged to a building outside the vault**
that the attacker can't reach. We then sent 11 "burglars" at it and proved they all fail.

---

## 2. Why it matters (importance)

- **Remote access = top OT attack vector.** Real incidents (Ukraine grid, Colonial Pipeline,
  water utilities) started with remote access / stolen credentials.
- **IT security ≠ OT security.** OT devices are old, can't be patched easily, speak insecure
  protocols (Modbus has no auth or encryption), and "availability" matters more than
  confidentiality. You can't just run antivirus on a PLC.
- **Standards require exactly this gateway.** NERC **CIP-005** requires an *intermediate system*
  (a jump host) with encryption + MFA for interactive remote access. IEC **62443-3-3** has
  matching requirements (FR1 Identification/Authentication, FR5 Restricted Data Flow). We follow
  **NIST SP 800-207** zero-trust principles.
- **We prove it, not just claim it.** Every control is demonstrated with a real attack that is
  blocked *and* a detection that fires — scored with numbers.

---

## 3. Core concepts (the vocabulary your examiner will use)

| Term | What it means here |
|------|--------------------|
| **OT / ICS** | Operational Technology / Industrial Control Systems — the PLC + HMI. |
| **SEC** | Signalling Equipment Controller — the authoritative tick-based simulation engine + REST/SSE API on `plc:8080` (HTTP/JSON, Python stdlib). *Legacy: this slot was the water-tank PLC on Modbus 502.* |
| **OCC** | Operations Control Center — the operator's control-room UI on `hmi:1880` (static pages + `/api` proxy). *Legacy: a Node-RED dashboard.* |
| **Interlocking** | The **safety authority**: refuses unsafe movements with a named invariant **I1–I9** and a verdict object. A read-only **Interlocking Monitoring Service** mirrors it on `rail-ilk:8080` (engineer1 only). |
| **Invariant (I1–I9)** | A safety rule the interlocking enforces (e.g. I3 no route over an occupied section; I5 no point move while locked; I7 UNKNOWN never read as CLEAR; I8 comms loss → restrictive). |
| **Modbus** | 1979 industrial protocol with no auth/encryption. It is **used nowhere** in the railway OT (the SEC speaks HTTP), so fw2 still drops any 502 — scenario 8. *Legacy: the tank spoke Modbus 502.* |
| **X-OT-Role** | The SEC's application-layer least-privilege header (viewer/operator/engineer). An **in-app simulation control, NOT the security boundary** — the gateway is. |
| **Purdue model** | Layered OT reference model. The jump host sits at **Level 3.5** — the IT/OT boundary (the DMZ). |
| **Zero Trust (NIST 800-207)** | "Never trust, always verify." No trust from network *location*; access is **per-user, per-resource, time-limited, verified every session, and monitored**. |
| **Jump host / bastion** | The single intermediate box you must log into first; it's the only path into OT. |
| **MFA** | Multi-Factor Auth. Ours = **certificate (something you have) + TOTP (something you have, time-based code)**. No passwords at all. |
| **SSH certificate** | A public key **signed by our CA** with a **validity window** and allowed **principals** (usernames). Unlike a raw key, it **expires** and carries identity. |
| **CA** | Certificate Authority — signs the certs. Ours is **air-gapped** (no network); its private key never touches the jump host. |
| **TOTP** | Time-based One-Time Password (Google Authenticator) — a 6-digit code that changes every 30 s. |
| **JIT access** | Just-In-Time: a vendor's certificate is signed **only for the approved window** (e.g., 1 hour). Outside it, the cert is expired = no access. |
| **Session reaper** | A background job that **kills open sessions** when their JIT window ends (a cert expiring doesn't close an *already-open* connection). |
| **PermitOpen** | An sshd setting: this user may port-forward to **only these IP:port targets** — the single most important OT control. |
| **Firewall (nftables)** | Default-**DROP** packet filter. Ours log every drop and keep counters so we can **prove** the drop happened. |
| **Segmentation** | Splitting the network into zones so a breach in one doesn't reach another. |
| **SIEM** | Security Information & Event Management — collects logs and raises alerts (our **ELK**: Elasticsearch + Logstash + Kibana + ElastAlert). |
| **Heartbeat / flatline** | An alert that fires when a log **source goes silent** (so deleting logs is itself detected). |

---

## 4. Architecture (the map)

Four isolated Docker networks (zones). **Only the two firewalls touch more than one zone.**

```
   CORP  10.10.1.0/24               DMZ  10.10.2.0/24                OT  10.10.3.0/24
 ┌──────────────────────┐        ┌───────────────────────┐       ┌────────────────────────┐
 │ corp-ws   .10        │        │ jumphost   .10 :22    │       │ hmi (Node-RED) .10 :1880│
 │ attacker  .66        │        │ guacamole  .20 :8080  │       │ plc (tank)     .20 :502 │
 │                      │        │ guacd/guacdb (.21/.22)│       │                 + :8080 │
 └──────────┬───────────┘        └──────────┬────────────┘       └───────────┬────────────┘
            │                               │                                │
        ┌───┴────┐  corp<->dmz          ┌───┴────┐  dmz<->ot                 │ (Modbus 502
        │  fw1   │  .1 / .1    DROP      │  fw2   │  .254 / .1   DROP         │  stays INSIDE
        └───┬────┘  + log FW1-DROP      └───┬────┘  + log FW2-DROP           │  OT only)
            └───────────────────────────────┴────────────────────────────────┘
                      ^ only fw1 & fw2 are multi-homed = the only paths between zones

   MON 10.10.9.0/24 :  Logstash .10(5044) · Elasticsearch .11(9200) · Kibana .12(5601) ·
                       ElastAlert .13 · log-shipper .20
   CA : a separate container with NO network at all (air-gapped). Signs certificates.

   Logs leave each box through READ-ONLY volumes -> log-shipper -> SIEM.
   There is NO network path from the app zones into MON, and none from anywhere into the CA.
```

**Firewall policy (default deny everywhere):**

| Firewall | Allows (everything else dropped + logged) |
|----------|-------------------------------------------|
| **fw1** (corp↔dmz) | corp → jumphost:22 · corp → guacamole:8080 |
| **fw2** (dmz↔ot) | jumphost → hmi:1880 · jumphost → plc:8080 · guacamole → hmi:1880 |
| **fw2 egress** | OT may **never** start an outbound connection (logged `FW2-DROP-EGRESS`) |

**Modbus 502 appears in NO allow rule → it can never cross fw2.** That's how "Modbus stays
inside OT" is enforced, not just promised.

**Test accounts (least privilege):**

| User | May forward to | Auth | Shell |
|------|----------------|------|-------|
| operator1 | hmi:1880 only | cert + TOTP | none (forward-only) |
| engineer1 | hmi:1880 + plc:8080 | cert + TOTP | none |
| vendor1 | plc:8080 only, **JIT 1h** | cert + TOTP | none |
| admin1 | **no OT forwarding** | cert + TOTP | **recorded** shell (tlog) |

---

## 5. The flow — what happens on a legitimate login (step by step)

1. operator1 runs `ssh` to the jump host with a **private key + CA-signed certificate** and a
   **local forward** request (`-L hmi:1880`).
2. The packet goes corp → **fw1**. fw1 sees corp→jumphost:22 → **allow + forward** into the DMZ.
3. sshd on the jump host runs **two stages in order** (`AuthenticationMethods
   publickey,keyboard-interactive`):
   - **Stage 1 — publickey:** the cert must be signed by our CA, not expired, carry a principal
     listed for operator1, and not be revoked. *Fail here and PAM is never even reached.*
   - **Stage 2 — PAM/TOTP:** PAM asks only for the 6-digit code (`pam_google_authenticator`,
     no password path). Wrong/old code → denied.
4. Both pass → operator1 is in, but it's a **forward-only** account (`nologin`, `ForceCommand`),
   so there's **no shell** — only a tunnel.
5. The tunnel target is checked against **PermitOpen**: operator1 may open **only** 10.10.3.10:1880.
6. Traffic to the HMI goes jumphost → **fw2**. fw2 sees jumphost→hmi:1880 → **allow**. The HMI
   answers. Everything else (e.g. Modbus 502) falls through to **FW2-DROP**.
7. Every step is logged (sshd VERBOSE + PAM) → auth.log → shipped to the SIEM.

**The point:** to reach the HMI you need a valid **cert AND code**, you can touch **only your
allowed port**, and it's all **recorded**. Reaching OT any other way is dropped at a firewall.

---

## 6. The 5 security design decisions (the pillars — know these cold)

1. **Traffic really goes through the firewalls.** Networks are isolated; endpoints route via the
   firewall's address; we **prove** blocking with drop counters + packet captures, not "no route."
2. **One login flow: certificate, then TOTP.** Two **independent** factors, ANDed, in order.
   No password ever works. (Proven by 3 failure tests in GATE B.)
3. **Just-in-time access, including open sessions.** CA is air-gapped; certs valid only for the
   window; a **reaper kills sessions** when the window ends (attack #11). Early cancel =
   `revoked_keys`.
4. **Logs leave before an attacker can touch them.** Read-only volumes → separate SIEM; root on
   the jump host can delete the local file but the SIEM already has it; a **heartbeat** detects
   silence.
5. **Safe, repeatable testing.** The PLC tank **clamps 0–100 %** so no attack can drive the
   process anywhere dangerous; every run starts from a clean `up`.

---

## 7. The 18 attacks (the test matrix — the heart of the evaluation)

Scenarios **1–11** test the gateway/identity plane (mechanics unchanged; only the
asset names were reworded to OCC/SEC). Scenarios **12–18** test the railway OT at
**two layers**: the gateway refusal (network/identity) *and* the interlocking refusal
(safety invariant). The two are scored on **separate** scorecards. Full table:
`docs/ATTACK_MAP.md`. (The legacy table below lists the original 11.)

Each attack runs **before** (against a deliberately weak target: password SSH, all forwarding
on) where it **succeeds**, and **after** (against the hardened gateway) where it's **blocked and
detected**. Prevention and detection are scored **separately** — a blocked attack that raises no
alert is a *detection miss*, not a pass.

| # | Attack | Control that stops it | How it's detected |
|---|--------|-----------------------|-------------------|
| 1 | Direct corp→OT (skip the jump host) | fw1/fw2 default deny | firewall drop, corp src → OT dst |
| 2 | SSH password brute force (hydra) | no passwords (cert+TOTP), fail2ban | >5 auth failures from one IP in 60 s |
| 3 | TOTP replay / guess | `DISALLOW_REUSE` + rate limit 3/30 s | repeated invalid-code lines |
| 4 | SOCKS pivot `ssh -D` to scan all OT | `AllowTcpForwarding local` + `PermitOpen` | "refused … port forward" |
| 5 | SSH agent-forwarding hijack | `AllowAgentForwarding no` | auditd/inotify watch on `/tmp/ssh-*` |
| 6 | Stolen key reused (expired cert) | cert validity window | "Certificate invalid: expired" |
| 7 | Vendor logs in outside JIT window | JIT signing only within window | cert-expired + no active grant row |
| 8 | Modbus 502 from a shell on the jump host | fw2 allows only 1880/8080; no tools on it | `FW2-DROP … DPT=502` from jumphost |
| 9 | Delete auth.log to hide tracks | logs shipped in seconds; SIEM keeps a copy | source goes silent → heartbeat fires |
| 10 | Guacamole web login brute force | Guacamole TOTP + lockout | repeated failed web logins |
| 11 | Tunnel left open after JIT window | **session reaper** | `JIT-REVOKE … reason=window_ended` |

**ATT&CK for ICS** techniques covered: T0846, T0840, T0859, T0812, T0886, T0866, T0855, T0869,
T0822, T0872 (see `attacks/ATTACK_MAP.md`).

**Result: 11/11 prevented AND 11/11 detected, mean-time-to-detect ~20–30 s.**

---

## 8. The detection pipeline (how an attack becomes an alert)

```
 sshd/PAM, firewalls (ulogd), Guacamole, JIT scripts
        │  write logs to files on shared volumes
        ▼
 log-shipper (Filebeat)  -- mounts the volumes READ-ONLY, one-way --
        │  ships to
        ▼
 Logstash (grok)  -- parses each line, tags event_type (fw_drop, auth_fail, totp, cert_invalid,
        │           forward_denied, jit_grant/revoke, sshsock, guac_auth_fail) + src_ip/user/dpt
        ▼
 Elasticsearch  (index otgw-*)
        │
        ▼
 ElastAlert (11 rules + 1 flatline heartbeat)  -- one rule per scenario; fires an alert record
        ▼
 Kibana dashboard  +  run_all.sh scores detected=yes / time-to-detect
```

**Why logs leave by volume, not network:** if the SIEM were reachable over the network from the
jump host, a compromised jump host could attack or blind it. Read-only volumes are a **one-way**
path: logs flow out, nothing flows in.

---

## 9. The cycles (how the project "moves")

- **Project cycle — Defend → Attack → Fix → Measure.** Build a control, attack it, fix what
  the attack reveals, measure prevention + detection. Repeat. This is the whole philosophy.
- **The login/session cycle.** Request access → approver signs a time-boxed cert (JIT-GRANT) →
  user logs in (cert+TOTP) → forwards to one allowed port → window ends → reaper kills the
  session (JIT-REVOKE) → logs land in the SIEM.
- **The JIT lifecycle.** `grant` (sign cert + CSV row + JIT-GRANT line) → use → `window_ended`
  (reaper revoke) **or** `manual` (revoke.sh adds to revoked_keys).
- **The test/acceptance cycle.** `docker compose up` → `host_fw_setup.sh` → re-issue fresh certs
  → for each of 11 scenarios: stamp a marker, run `attack.sh` (exits non-zero = prevented), poll
  the SIEM for the alert (= detected + time) → write `results.csv`.
- **The control plane vs data plane.** The **CA** (control plane: who may get access) is
  air-gapped and separate from the **jump host** (data plane: who is using access) — so
  compromising the jump host cannot mint new access.

---

## 10. Who built what (the 5 roles)

| Member | Owns | Folder(s) |
|--------|------|-----------|
| **M1** Network & OT architect | 4 networks, fw1/fw2, OT targets, Guacamole, root compose | `infra/`, `gateway-alt/` |
| **M2** Identity & access | jump host, sshd+PAM, CA, JIT, reaper, tlog, auditd, fail2ban | `jumphost/`, `ca/` |
| **M3** Red team | attacker box, weak target, 11 scenarios, ATT&CK map | `attacks/` |
| **M4** Detection | ELK, log-shipper, grok pipeline, 11 rules + heartbeat, Kibana dashboard | `monitoring/` |
| **M5** Governance & integration | STRIDE, standards mapping, traceability, run_all, paper | `docs/`, `integration/` |

Everyone built against **frozen contracts** (`docs/CONTRACT.md`) so nobody waited on anyone —
each part has a standalone `compose.dev.yaml` bench.

---

## 11. Standards mapping (say "alignment with evidence," not "compliance")

| Control | IEC 62443-3-3 | NERC CIP-005 | NIST 800-207 |
|---------|---------------|--------------|--------------|
| Cert + TOTP MFA | SR 1.1 / 1.2 | R2 (MFA) | tenets 3, 6 |
| Network segmentation | SR 5.1 | R1 (ESP) | tenets 1, 2 |
| Least-privilege forwarding | SR 2.1 | — | tenet 4 |
| Encrypted remote access | SR 4.1 / 4.3 | R2 | tenet 2 |
| Monitoring / logging | SR 6.1 / 6.2 | R1/R2 | tenets 5, 7 |
| Time-bound access | SR 2.1 | — | tenet 6 |

We **implement zero-trust principles**; we **do not claim a full NIST ZTA** (no policy engine,
no device posture). Honesty about the gap is part of the grade.

---

## 12. Key numbers (memorize these)

- **4** zones, **2** firewalls (the only multi-homed containers), **15** containers.
- **11** attacks: **11/11 prevented**, **11/11 detected**, **MTTD ≈ 20–30 s**.
- **GATE A 8/8**, **GATE B 6/6**, heartbeat **PASS**.
- Auth = **certificate THEN TOTP**, **0** passwords accepted.
- Modbus **502** crosses fw2 in **0** rules.

---

## 13. Big Q&A — be ready for anything

**"This is just SSH. What's OT about it?"** The jump host is the IT/OT boundary (Purdue 3.5).
Targets are a real PLC runtime + HMI; Modbus is never reachable from outside OT; CIP-005 and
62443 both specifically govern this boundary.

**"Is this really zero trust?"** We apply the *principles* (no location trust, per-user/per-
resource, time-limited, re-verified each session, monitored). We don't claim a full NIST ZTA —
no PDP/PEP policy engine, no device posture. We state that.

**"What happens to an open session when access expires?"** A cert expiring doesn't close an
already-open SSH session, so the **reaper** kills it within ~60 s and logs `JIT-REVOKE`
(attack #11).

**"Why not a VPN?"** A VPN drops you onto the subnet — you can reach everything. Ours gives each
user **specific ports only**, with MFA, time limits and logging.

**"What if the jump host itself is compromised?"** Attack #8: fw2 allows only 2 web ports from
it, **Modbus 502 is blocked**, it has **no attack tools**, its logs are **already in the SIEM**,
and the **CA key isn't on it** — so you can't mint new access.

**"How do you *prove* the firewall blocks (vs. just being unreachable)?"** We zero the counters,
run the scan, and show the **drop counter increment + the log line** (demo step 2). "Unreachable
because of a missing route doesn't count."

**"Why certificate + TOTP and not a password + hardware key?"** Course rules: software only, no
hardware. Certificates + TOTP give two independent software factors. FIDO2 is future work.

**"Does TOTP stop phishing?"** Not fully — a real-time phishing proxy can relay a code. But short
cert windows + JIT + per-port limits keep the damage small even then.

**"How do you AND the two factors (not OR)?"** `AuthenticationMethods publickey,keyboard-
interactive` runs them in order: no valid cert → PAM is never consulted → the TOTP prompt never
even appears (GATE B test 3 proves it).

**"How is the CA protected?"** It runs in a container with **no network at all** (air-gapped).
Its private key never reaches the jump host, so a compromised jump host can't sign new certs.

**"How do you detect log deletion?"** Logs are shipped within seconds to a separate SIEM, so the
copy survives. Deletion makes the source go **silent** → the **flatline/heartbeat** rule fires.

**"What's the biggest technical risk?"** Routing Docker traffic through firewall *containers*.
Docker's `internal` isolation actually drops cross-zone packets before they reach the firewall,
so we add one `DOCKER-USER` host rule to let traffic *reach* the firewalls (which still enforce
and log everything). It's documented.

**"How do you measure success?"** 18 attacks, prevention + detection scored separately on two scorecards (security vs. operational safety), plus
detection coverage, mean time to detect, and false alarms during normal use (`results.csv`).

**"Can 5 people really work in parallel?"** Yes — frozen contracts on day 1, a stand-in for every
dependency, and one integration session a week; each folder has its own dev bench.

---

## 14. Honest limitations (say these before they're found)

- **OpenPLC → pymodbus.** OpenPLC_v3's source has broken, inconsistent dependencies on current
  systems, so the PLC runs a small **pymodbus** program executing our **`tank.st`** control logic
  — identical Modbus 502 + web 8080 + 0–100 % clamp, fully reproducible. `tank.st` is the
  documented control program; `Dockerfile.openplc` keeps the failed attempt as evidence.
- **auditd → inotify.** The WSL2 kernel blocks the Linux audit subsystem for containers, so the
  jump host uses an **inotify** fallback that emits the same `sshsock` events for attack #5;
  attack #8 is detected by the firewall drop and #9 by the heartbeat.
- **mon_net is not `internal`.** Docker can't publish a host port (Kibana demo, ES harness) from
  an internal-only network. The "no path from app zones into monitoring" property is kept by
  **topology** (no firewall bridges to mon; logs arrive only by read-only volume), not the flag.
- **Lab security off for the demo** (ES security disabled, Kibana on localhost). Stated in the
  paper; a real deployment would enable TLS + auth and push logs to an append-only store.

---

## 15. Where to look in the repo

- `docs/CONTRACT.md` — the frozen facts (IPs, ports, users, exact log strings).
- `docs/STATUS.md` — the acceptance results + reproduce steps + gotchas.
- `docs/DEMO_RUNBOOK.md` — how to run the live demo + talking points.
- `docs/PLAYBOOK_INFRA.md` / `PLAYBOOK_OFFENSE.md` — the *why* behind each config/command.
- `docs/THREAT_MODEL_STRIDE.md`, `NIST_800-207_MAPPING.md`, `TRACEABILITY.md` — governance.
- `attacks/scenarios/NN/` — each attack's script + expected result.
- `monitoring/elk/` — the pipeline + the detection rules (11 gateway + 3 railway: RAILCMD/RAILILK/RAILHB).

**Golden rule for the viva:** every line is commented and has a *why*. "Claude wrote it" is not
an answer — read the `# Why` note next to it and you can explain it.
