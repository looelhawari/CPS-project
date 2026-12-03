# Demo Runbook — how to present & discuss

A simple, rehearsed flow for the discussion. One driver script does the live demo; the rest
is what to **say** and the questions you'll likely get.

---

## A. Before the discussion (5 minutes, do this first)

Open a terminal in the project folder (`d:\CPS`) and run:

```bash
cd /d/CPS
docker-compose -f compose.yaml up -d          # make sure all 15 containers are up
bash scripts/host_fw_setup.sh                 # REQUIRED host firewall rule
docker-compose -f compose.yaml ps             # confirm everything says "Up"
```

Optional but recommended — have fresh numbers ready (takes ~8–10 min, so run it *before* they
arrive), it writes `integration/results/latest.csv`:

```bash
bash integration/run_all.sh
```

Open **Kibana** in a browser so it's ready to show: <http://127.0.0.1:5601> → **Dashboards** →
**"OT Gateway — Security Monitoring"**.

---

## A2. Web interfaces to SHOW in a browser

The OT/DMZ web UIs are **not** published to your PC (that's the security model — you reach them
only through the gateway). To display them during the demo, start the out-of-band viewers:

```bash
bash integration/view.sh          # start viewers   (bash integration/view.sh stop  to remove)
```

Then open in a browser:

| Interface | URL | What it shows |
|-----------|-----|---------------|
| **Kibana** (SIEM dashboard) | <http://127.0.0.1:5601> → Dashboards → "OT Gateway — Security Monitoring" | login failures, firewall drops, JIT, cert-invalid, source health |
| **HMI** (Node-RED tank) | <http://127.0.0.1:1880/tank> | the live tank gauge + pump/alarm (the OT process) |
| **PLC** (tank + control) | <http://127.0.0.1:8088/> | animated tank, live level %, pump/alarm, and Pump ON/OFF/AUTO buttons |
| **Firewall console** (admin) | <http://127.0.0.1:8090/> | live fw1/fw2 drop counters, recent blocked packets, and reversible traffic toggles |
| **Attack console** (demo) | <http://127.0.0.1:8095/> | the 11 attacks — each with its commands, a **Run** button, live output, and PREVENTED/SUCCEEDED |
| **Guacamole** (alt gateway) | <http://127.0.0.1:8081/guacamole/> | the browser gateway login (TOTP enabled) |

The **Attack console** is the easiest way to run attacks in front of the examiner: click **Prepare / reset**
once, then for each attack read the card (what it does, the control, the expected detection, the ATT&CK
codes), optionally **Show commands** to display the real `attack.sh`, and **Run attack** — the output
streams live and ends in a green **PREVENTED** banner. It runs the exact same host-side scripts as
`run_all.sh`. (Scenario 11 takes ~2–3 min; it waits out the JIT window.)

The **Firewall console** is an out-of-band admin plane: it drives nftables in fw1/fw2 through the
Docker management API, so it has no network path into any security zone. Its toggles only add or
remove clearly-marked `PANEL-*` rules; **"Restore secure defaults"** deletes them all and returns
both firewalls to the frozen contract. Good live moment: flip **Modbus 502** on and show the attack
succeed, then restore and show it blocked again — the firewall is the only thing that changed.

Kibana is the headline visual. The HMI gauge is the "this is a real OT process" moment. Say:
*"These live on the OT/DMZ networks and are not exposed to any PC — I'm viewing them from the
admin plane; a corporate user reaches the HMI only through the authenticated jump host."*

## B. The live demo (one command)

```bash
bash integration/demo.sh
```

It pauses between steps — **press Enter** when you're ready for the next one, and talk while
each result is on screen. Here is each step and the one line to say:

1. **"Here is the whole lab."** 15 containers: corp workstation, attacker, two firewalls, the
   DMZ jump host + Guacamole, the OT HMI + PLC, and the SIEM.
2. **"The attacker on the corporate network cannot reach OT."** nmap shows every OT port
   *filtered*, and — the important part — the packet **dies at the firewall**: you see the
   `FW1-DROP` counter go up and the drop logged. *"Being unreachable because of a missing route
   doesn't count; we prove the firewall actively dropped it."*
3. **"A direct connection from corp to the HMI just times out."** The only way in is the gateway.
4. **"This is the legitimate path."** operator1 logs in with a **CA-signed certificate AND a
   TOTP code** (two independent factors), and is allowed to forward to **only** the HMI port.
   The HMI answers `200` **through the jump-host tunnel**. *"No password is ever accepted."*
5. **"Modbus never leaves OT."** Even with a shell on the jump host, a connection to the PLC's
   Modbus port 502 is dropped by the second firewall — you see the `FW2-DROP … DPT=502` line.
6. **"The scorecard."** 11 attacks, each **prevented** and **detected** — `11/11` and `11/11`.
7. **Switch to Kibana** and show the dashboard: login failures, firewall drops by destination,
   JIT grants vs revokes, cert-invalid attempts, source health.

If you want to show ONE attack live end-to-end, run e.g. the JIT reaper (attack #11):
```bash
COMPOSE=docker-compose bash attacks/scenarios/11/attack.sh
```
*"We grant the vendor a 1-minute window, open a tunnel, and idle past expiry. A certificate
expiring does not close an open session — so a reaper kills it within ~60 s and logs
`JIT-REVOKE … reason=window_ended`."* (It prints `BLOCKED` at the end = the control worked.)

---

## C. The 60-second summary (say this up front)

> "Remote access is the most common way into an OT network. We built the gateway that is the
> **only** path from IT into a simulated OT network, then attacked it ourselves with 11 standard
> attacks and hardened it until each one both **fails and is detected**. It uses zero-trust
> principles from NIST 800-207: no trust from network location, access per user and per
> resource, time-limited, checked at every login, and fully monitored. We don't claim a full
> NIST ZTA — we're honest about the gaps."

The five controls, in one breath each:
1. **Segmentation** — two default-deny nftables firewalls; traffic really goes through them (we
   show the drop counters move).
2. **One login flow** — a CA-signed certificate **then** TOTP, never a password; per-user
   `PermitOpen` so each user can reach only their ports.
3. **Just-in-time access** — the CA is air-gapped; certificates are valid only for the approved
   window, and a reaper kills sessions when the window ends.
4. **Logs leave before an attacker can touch them** — read-only volumes to a separate SIEM; a
   heartbeat fires if a source goes silent.
5. **Safe, repeatable testing** — the PLC tank clamps 0–100 %; every run is from a clean `up`.

---

## D. Likely questions & short answers

- **"This is just SSH. What's OT about it?"** The jump host is the IT/OT boundary (Purdue Level
  3.5), which NERC CIP-005 and IEC 62443-3-3 both address. The targets are a real PLC runtime
  and an HMI, and Modbus is never reachable from outside OT.
- **"Is this really zero trust?"** We apply the principles — no trust from location, per-user
  per-resource access, time-limited, re-checked at every login, monitored. We don't claim a full
  NIST ZTA (no policy engine, no device posture); we say so.
- **"What happens to an open session when access expires?"** A certificate expiring doesn't close
  an open SSH session, so a **session reaper** kills it within ~60 s — that's attack #11.
- **"Why not a VPN?"** A VPN puts the user on the network, so they can reach the whole subnet.
  Ours gives each user specific ports only, with MFA, time limits and logging.
- **"What if the jump host itself is hacked?"** Attack #8: the second firewall allows only two
  web ports from it, Modbus is blocked, the jump host has no attack tools, its logs are already
  in the SIEM, and the CA private key isn't on it.
- **"How do you prove the firewall is doing the blocking?"** We zero the counters, scan, and show
  the drop counter move plus the log line — a missing route wouldn't count (demo step 2).
- **"Does TOTP stop phishing?"** Not fully — a real-time proxy could relay a code. But short
  certificate windows, JIT, and per-port limits keep the damage small even then.
- **"How do you measure success?"** 11 attacks, prevention and detection scored separately, plus
  detection coverage, mean time to detect (~20–30 s here), and false alarms during normal use.
- **"Why this line?"** (they will ask about a config line) — every config is commented; the
  `docs/PLAYBOOK_*.md` files have a *why* for the important ones.

### Two honest limitations to mention before they find them
- The PLC runs a **pymodbus** program that executes our `tank.st` control logic (real Modbus 502,
  real clamp) because OpenPLC's source has broken dependencies on current systems — same testable
  behaviour, fully reproducible.
- **auditd** can't run in Docker-on-WSL2 (the kernel blocks it), so the jump host uses an inotify
  fallback that emits the same `sshsock` events; attack #8 is detected by the firewall drop and
  #9 by the heartbeat.

---

## E. If something misbehaves on the day
- Login demo fails with "connection refused" → the attacker was **fail2ban-banned** by an earlier
  brute-force test. `demo.sh` clears it automatically; or run:
  `docker-compose exec jumphost fail2ban-client unban --all`
- Nothing reaches OT / allowed paths fail → re-run `bash scripts/host_fw_setup.sh`.
- "Permission denied (publickey)" → a user cert expired; `demo.sh` re-issues them, or run the
  four `enroll_key.sh … 720` lines from `docs/STATUS.md`.
- Full reset: `docker-compose -f compose.yaml up -d` then `bash scripts/host_fw_setup.sh`.
