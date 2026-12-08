# Demo Runbook — Railway Zero-Trust Gateway

A rehearsed, **repeatable** flow for the discussion. The headline is the
**"Unauthorised Railway Engineering Command"** story told end to end across two
layers. No SIL/ETCS/CBTC claim; be explicit that `X-OT-Role` is an application-layer
simulation control, not the security boundary.

> **Status note.** Run the 14 steps only against a lab that is actually up with the
> WS1–WS4 OT images built. If you have not run `integration/run_all.sh`, show the
> scripts and the controls, and say the end-to-end scorecards are *not yet executed*
> rather than quoting numbers. Honesty rule: never show a result you did not produce.

---

## A. Before the discussion (5 minutes)

```bash
cd /d/CPS-railway
cp -n .env.example .env ; cp -n secrets/guacdb_pw.example secrets/guacdb_pw
docker-compose -f compose.yaml up -d --build     # needs the WS1–WS4 OT images
bash scripts/host_fw_setup.sh                     # REQUIRED host firewall rule (Docker 28/29)
docker-compose -f compose.yaml ps                 # confirm everything says "Up"
```

Optional (run **before** they arrive, ~8–10 min): `bash integration/run_all.sh`
writes `integration/results/<tag>/{results.csv,scorecard_cyber.csv,scorecard_safety.csv}`.

Start the out-of-band viewers and the Attack Console:
```bash
bash integration/view.sh     # OCC 1880, SEC API 8088, ILK 8089, Guac 8081, Console 8095
```
| Interface | URL |
|---|---|
| Kibana (SIEM) | http://127.0.0.1:5601 → Dashboards → "OT Gateway — Security Monitoring" |
| OCC (control room) | http://127.0.0.1:1880/ |
| SEC API (engine state) | http://127.0.0.1:8088/api/v1/state |
| ILK (interlocking) | http://127.0.0.1:8089/ilk/zones |
| Firewall console | http://127.0.0.1:8090/ |
| Attack console (18 attacks) | http://127.0.0.1:8095/ |

---

## B. The 14-step live demo (each step has an expected outcome)

Run `bash integration/demo.sh` for the guided segmentation steps, and the Attack
Console (8095) or `COMPOSE=docker-compose bash attacks/scenarios/NN/attack.sh` for
the per-scenario steps. Say the one line, show the result.

| # | Step | Command / where | Expected outcome |
|---|---|---|---|
| 1 | **Lab is up** | `docker-compose ps` | corp, fw1, fw2, jumphost, guac, OCC, SEC, ILK, SIEM all **Up** |
| 2 | **Segmentation** — attacker on corp scans OT | demo.sh step 2 | every OT port **filtered**; the `FW1-DROP` counter moves (packet dies at the firewall) |
| 3 | **Direct bypass blocked** — corp → OCC | demo.sh step 3 | `curl` **times out**; the only way in is the gateway |
| 4 | **Legitimate access** — operator1 cert + TOTP → OCC | demo.sh step 4 | OCC answers `200` **through the jump-host tunnel**; no password ever accepted |
| 5 | **Modbus never crosses fw2** | demo.sh step 5 | `jumphost→SEC:502` **BLOCKED**; `FW2-DROP … DPT=502` logged (502 used nowhere in railway OT) |
| 6 | **Unauthorised signal command** (layer story begins) | scenario 12 | corp→SEC direct **dropped** (network); a viewer POST aspect → **403/I9** (application). Reported as two separate lines → **PREVENTED** |
| 7 | **Unauthorised route reservation** — two refusals | scenario 13 | viewer `/routes/request` → **403/I9** (who); operator unsafe route → **409 + invariant** (what). Distinct refusals → **PREVENTED** |
| 8 | **Unauthorised switch command** — I5 | scenario 14 | viewer **403**; operator moving a locked/occupied point → **409 naming I5** → **PREVENTED** |
| 9 | **Access to the Interlocking Service** (sharpest) | scenario 15 | corp **dropped**; operator1 & vendor1 **PermitOpen-refused**; **engineer1 reaches it (200)** → the authorisation difference is real → **PREVENTED** |
| 10 | **Unauthorised engineering-workstation access** | scenario 16 | corp **dropped**; non-engineer engineer-only call → **403/I9**; engineer1 allowed → **PREVENTED** |
| 11 | **Manipulated / inconsistent telemetry** — I7 | scenario 17 | inject UNKNOWN; a GREEN aspect over it is **refused (I7/I4)** — UNKNOWN never read as CLEAR → **PREVENTED** |
| 12 | **Comms loss / monitoring failure** — I8 | scenario 18 | train → `COMMUNICATION_LOST`, signals → RED/DARK (restrictive); the silent SEC source raises the **heartbeat** → **PREVENTED** |
| 13 | **The two scorecards** | `integration/results/<tag>/scorecard_*.csv` | **cybersecurity** (gateway/network/auth/resource) and **operational-safety** (interlocking invariants) shown as **separate** tables — safety and security are not one number |
| 14 | **Kibana** — the detections | http://127.0.0.1:5601 | firewall drops, login failures, cert-invalid, JIT, `RAILCMD` (403/I9), `RAILILK` (REJECTED), `RAILHB` (silent source) |

**The headline, said once (steps 6–12):** *"Trains are moving. An unauthorised
engineering user tries to reach a railway control resource — the gateway refuses or
confines them. A separate command that is allowed but unsafe is refused by the
interlocking for violating an invariant. ELK records the security event; the OCC
shows the operational refusal. Two independent layers, end to end."*

---

## C. The 60-second summary (say up front)

> "Remote access is the most common way into an OT network, and railway signalling
> is a high-consequence target. We built the gateway that is the **only** path from
> IT into a **simulated railway**, then attacked it with 18 standard attacks and
> hardened it until each one fails and is detected. Two layers: the zero-trust
> gateway decides **who can reach what**; the interlocking engine refuses any
> **unsafe** movement with a named invariant. We score them separately. We apply
> NIST 800-207 principles and are explicit about the gaps, and we make **no** SIL,
> ETCS or CBTC claim. We're motivated by a recognised ENISA risk scenario — not by a
> claimed historical catastrophe."

---

## D. Likely questions
- **"Is `X-OT-Role` your security?"** No — it's an application-layer least-privilege
  control *inside* the simulation. The boundary is `PermitOpen` + firewalls +
  certificates. Scenario 15 shows the real difference.
- **"What's the difference between the 403 and the 409?"** `403` = who you are
  (authorisation, I9). `409` = what you asked for is unsafe (interlocking, I1–I8).
  Scenario 13 shows both, kept distinct.
- **"Has a cyberattack ever crashed a train?"** There are documented railway cyber
  incidents (Lodz tram 2008, Denmark supplier 2022, Poland radio-stop 2023, Iran
  2021) and a recognised ENISA risk scenario, but **no confirmed catastrophic train
  crash directly caused by a cyberattack has been publicly established.** We're
  motivated by the risk scenario, not a claimed catastrophe.
- **"Where did the water tank go?"** Retired; the railway replaced it in the same OT
  slots. See `docs/RAILWAY_SIMULATION_DESIGN.md` §5.

## E. If something misbehaves
- Login demo "connection refused" → attacker fail2ban-banned by an earlier brute
  force: `docker-compose exec jumphost fail2ban-client unban --all` (demo.sh clears
  it automatically).
- Allowed paths fail → re-run `bash scripts/host_fw_setup.sh`.
- "Permission denied (publickey)" → a user cert expired; re-issue with the four
  `enroll_key.sh … 720` lines (see `docs/STATUS.md`).
- Teardown: `bash integration/view.sh stop` then `docker-compose down`.
