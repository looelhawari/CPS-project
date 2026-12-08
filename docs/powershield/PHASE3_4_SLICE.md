# PowerShield OT — Phase 3/4 vertical slice: platform foundation + protection loop

**Status:** built and verified on 2026-12-08. Separate compose project; the existing
gateway lab is untouched.
**Covers:** ADR-000 decision 1 (vertical slice first) and decision 8 (sequence 3→4→6→7→8).

> Everything below that is marked **verified** was observed on this machine and the
> captured output is quoted. Everything marked **not implemented** is registered in
> code and returns an explicit failure rather than a fabricated success.

---

## 1. What this slice is

The thinnest end-to-end path through the architecture that still exercises every
layer it claims:

```
electrical twin  ──┐
                   ├─► NDJSON on a shared volume ─(read-only)─► collector ─► backend ─┐
protection relays ─┘        [ zone E ]                            [ zone F ]           │
                                                                                       ▼
                                                              detection engine ──► incident
                                                                     │                 │
                                                                     └──► Safety Guard ─┴─► response
```

Run it:

```bash
docker compose -f powershield/compose.powershield.yaml up -d --build
docker compose -f powershield/compose.powershield.yaml down          # tear down
```

## 2. Components

| Service | Zone | Role | Dependencies |
|---|---|---|---|
| `ps-electrical` | E | pandapower substation twin (quasi-static) | pandapower |
| `ps-protection` | E | deterministic IEC 60255 relays (50/51/27/59) | **stdlib only** |
| `ps-collector` | F | reads the event volume **read-only**, pushes to the backend | stdlib only |
| `ps-backend` | F | normalized event store, correlation, incidents, Safety Guard, SOAR | FastAPI, SQLAlchemy, asyncpg |
| `ps-postgres` | F | platform database, `scram-sha-256`, no published port | postgres:17-alpine |
| `ps-detector` | F | detection engine: process-aware + atomic layers | stdlib only |

Four of six services carry no third-party dependency at all, which keeps the
protection loop's dependency surface — and therefore its attack surface — minimal.

## 3. The three architectural properties, and how each is enforced

### 3.1 The platform never operates the process

`platform/backend/app/safety.py` is the single gate. Three mechanisms, in order:

1. **`FORBIDDEN_ACTIONS`** — 20 action types (open/close/trip/reclose a breaker,
   change or disable protection, publish GOOSE, write SV, MMS operate, modify the
   electrical model, inject a fault…) that can never execute. There is no approval
   path and no override flag.
2. **Deny by default** — an action type absent from the policy table is denied.
3. **Target-derived escalation** — a normally-automatic action escalates to human
   approval when its target resolves to a process/protection asset, zone D/E, an
   automation/process subnet, an IEC 61850 logical node or data object, or a
   breaker naming convention. So a forged request still cannot reach the process.

Plus **fail-closed**: any evaluation error yields `deny`, and `require_clearance()`
is the only sanctioned precondition for dispatch.

**Verified** (HTTP, against the running stack):

```
>>> open_breaker on CB_F1
   status : denied | tier: 0 | verdict: deny
   reason : 'open_breaker' is in FORBIDDEN_ACTIONS: the security platform may never
            operate or reconfigure the electrical process
   reason : no approval path exists for this action class

>>> pwn_the_substation            (unclassified)
   status : denied | tier: 0 | verdict: deny
   reason : 'pwn_the_substation' is not in the policy table; unclassified actions are denied

>>> tag_asset on IED_F1_PROT      (tier 1 action, protection target)
   status : awaiting_approval | tier: 3 | verdict: require_approval   [policy 1.0.0]
   reason : target asset safety_class=protection
   reason : target asset in sensitive zone E
   reason : escalated to tier 3: target is safety-sensitive
```

Approval, rejection and replay:

```
>>> APPROVE action 9 (tag_asset on the protection relay)
   status: executed | tier: 3
>>> REJECT action 8 (block_source_ip on the process bus)
   status: denied        result: {"ok": false, "error": "rejected by approver", ...}
>>> re-approving the already-decided action 8
   {"detail":"action is 'denied', not awaiting approval"}   HTTP 409
```

Approval **re-classifies** at approval time rather than trusting the stored
verdict, so a target whose safety class changed in the interim cannot be acted on
under a stale clearance.

**30/30 unit tests pass** (`powershield/platform/backend` → `python -m unittest discover -s tests`),
including policy-integrity tests that fail if a future edit marks a
device-touching action as harmless or puts a process action in the permitted table.

### 3.2 Protection is independent of security

`sim/protection/relays.py` imports only the standard library — no HTTP client, no
platform module. The relay service exposes **no** trip, close or setting-change
endpoint; `POST /reset` clears latched flags and explicitly does not close any
breaker. `GET /settings` is read-only and says so.

**Verified: 21/21 unit tests pass** (`powershield/sim/protection`), including:

* the IDMT characteristic matches `t = TMS·k/((I/Is)^α − 1)` to 9 decimal places
  across all four IEC 60255-151 curves and 5 current multiples;
* the disc-integration model converges to the characteristic time within one tick;
* **grading holds** — at a 1.8 kA feeder fault the feeder relay operates before the
  incomer, with >0.2 s margin;
* nominal load (0.13 kA, 1.01 pu) for 10 s trips nothing;
* a relay taken out of service never trips, even at 10 kA and 0.1 pu;
* a 0.5 s voltage dip under a 1.0 s delay does not trip;
* a test that greps `relays.py` and fails if it ever gains a security import.

### 3.3 Monitoring has no route into OT

Events cross on a **read-only filesystem**, not a socket — the same pattern the
existing gateway already uses for firewall and jump-host logs, reused rather than
replaced. The process zone appends NDJSON; zone F mounts that volume read-only.

**Verified:**

```
backend -> 10.10.5.10:9101  HTTP 000      (curl exit 28 = timeout, no route)
ps-backend networks:        powershield_ps_mon_net 10.10.8.10     (only)
collector mounts:           powershield_ps_events -> /ingest rw=false
```

`ps_process_bus` is `internal: true`, so Docker adds no NAT and no outside route,
and no container is multi-homed across the two zones.

## 4. Process-aware detection — the actual differentiator

A conventional rule can say *a control command happened*. It cannot say whether the
command made **engineering sense**. `ps-detector` joins the cyber event stream to the
twin's state and asks what a substation engineer would ask: *was there a fault? did
any element pick up? did a relay trip?*

| Rule | Layer | What it catches |
|---|---|---|
| `PS-PROC-001` | process_aware | Breaker opened with no fault, no pickup, no trip |
| `PS-PROC-002` | process_aware | Command claims `source=protection`, but no relay tripped |
| `PS-PROC-003` | process_aware | Relay tripped but the breaker never opened (blocked trip / failure to clear) |
| `PS-ATOM-001` | atomic | Safety Guard denied a forbidden action — something tried to drive the process *through the platform* |

**Verified — the discrimination test.** Three breaker openings were injected; the
only difference between them was the electrical context:

```
CB_F2  trip by IED_F2_PROT, then opened (fault active)
   -> "breaker CB_F2 opened and is explained (relay=IED_F2_PROT, 1.57s ago, fault=True)
       - no detection"                                              ← correct silence

CB_F1  opened, source=manual, healthy system
   -> DETECTION PS-PROC-001  severity 90

CB_F3  opened, source=protection, but no relay tripped
   -> DETECTION PS-PROC-002  severity 95                            ← forged attribution
```

The resulting incident, with its evidence intact:

```
title        : Breaker opened with no electrical cause
severity     : 90 | status: open | stage: impair_process_control
asset        : CB_F4 | process_impact: True
-- PS-PROC-001 (process_aware, conf 85)
   Breaker CB_F4 opened (source claimed: 'scada') with no fault active, no protection
   element picked up and no relay trip. Nothing in the power system asked for this
   breaker to open.
   claimed_source:        scada
   fault_active_at_event: False
   protection_picked_up:  []
   protection_tripped:    []
   mitre_ics: ['T0855', 'T0831']
```

### 4.1 The above was not enough, and the live loop proved it

The discrimination test in §4 passed while the engine was still wrong. It fed the
detector events in causal order, because that is the order they are written in by
hand. The first run against the **live** loop — a real pandapower fault, a real IDMT
trip, a real breaker operation — produced **two false positives on a textbook
protection operation**.

The cause was an ordering assumption in the ingest path, which no test in §4 could
reach. The full diagnosis, the four-part fix (deferred judgement, symmetric
causality memory, batch ordering by timestamp, and a clearance timeout that can no
longer be set below the causality window) and the reason it stayed hidden are in
[`EVIDENCE_INTEGRITY.md` EI-004](EVIDENCE_INTEGRITY.md). It is recorded there rather
than summarised away here because the lesson is the valuable part: *tests written
from the same mental model as the code cannot falsify that model.*

**Re-verified in both directions** against the live loop. Relaxing a rule until the
false positive disappears is not a fix, so the benign case and all three attack
cases were re-run:

| # | Stimulus | Expected | Observed |
| --- | --- | --- | --- |
| A | Legitimate 3ph fault at `BUS_F2` → trip → breaker clears | no detection | `opened and is explained (relay=IED_F2_PROT, 0.35s ago)` — **0 detections** |
| B | `CB_F3` opened `source=hmi`, healthy system | PS-PROC-001 | fired, sev 90 |
| C | `CB_F4` opened `source=protection`, no trip | PS-PROC-002 | fired, sev 95 |
| D | Real fault at `BUS_F3`, `CB_F3` mechanism failed | PS-PROC-003 | fired 25 s after the trip, sev 85 |
| E | PS-PROC-001 then PS-PROC-002 on one breaker | one incident, headline = worse rule | incident 9, title escalated |

Case D required a capability the twin did not have: a breaker that acknowledges a
command and does not move. `POST /breaker_mechanism` now models that, because
`PS-PROC-003` had until then **never fired correctly** — only as the false positive
above. The rule is deliberately *not* keyed on the twin's resulting
`breaker_failed_to_operate` event, since a trip command blocked on the wire
produces no such event at all.

Two consequences worth stating plainly:

* **The timing constants are not independent.** `PS_CLEAR_TIMEOUT_S` must exceed
  `PS_CAUSE_WINDOW_S`, or the engine can only generate false positives. The detector
  warns at startup if they are ever configured otherwise.
* **The twin's new capability is a plant control, not a protection one.** It is
  readable at `GET /breaker_mechanism` and deliberately **absent from `GET /state`**,
  which is the endpoint the protection module polls. A relay must not be able to
  look up whether a breaker will actually operate; it can only infer that from the
  current it asked to be interrupted. This keeps hard constraint 4 intact.

### 4.2 The incident headline tracks the worst rule, not the first

Found while verifying case E. Incident correlation groups detections on one asset,
but the title was frozen at whichever detection opened the incident — so a chain
that began with `PS-PROC-001` (severity 90) and escalated to `PS-PROC-002`
(severity 95) still advertised the lesser finding in the incident list, which is
the only text an analyst sees while triaging.

The incident now carries `worst_detection_severity` and re-titles when a more
severe detection joins. It is tracked separately from `severity` on purpose:
`severity` also receives the multi-stage escalation bonus, and comparing against it
would let that bonus outrank every later detection and freeze the headline again.

```
after PS-PROC-001 (sev 90):  id 9 | severity 90 | worst 90 | Breaker opened with no electrical cause
after PS-PROC-002 (sev 95):  id 9 | severity 95 | worst 95 | Breaker command forged as protection-originated
```

Adding the column needed a schema change against a database already holding
evidence. `create_all` creates missing tables but never alters an existing one, so
the column would have been silently absent. `db.py` now applies a short list of
idempotent additive statements and seeds the new column from the detections already
on record — verified non-destructive, all 8 prior incidents intact with correct
values (incident 6: `severity 100`, `worst 95` — the multi-stage bonus correctly
excluded). This is **not** a migration system; see limitation 11.

## 5. The Tier-1 playbook, and what it deliberately does not do

`PB-PROC-EVIDENCE` runs automatically on a process-aware detection:
`snapshot_evidence` then `notify_operator`. **Verified:**

```
DETECTION PS-PROC-001 -> incident 5 (severity 90, stage impair_process_control)
action snapshot_evidence -> status=executed tier=1 verdict=allow
action notify_operator   -> status=executed tier=1 verdict=allow
```

Note what is absent: nothing closes the breaker, resets the relay or changes a
setting. Those are in `FORBIDDEN_ACTIONS` and would be refused — and the refusal
would itself raise `PS-ATOM-001`. **The obvious remediation is denied by design**,
which is the point: a security platform that can restore the power system can also
be used to disrupt it.

## 6. A correction made during verification (policy 1.0.0 → 1.1.0)

The first run exposed a real design fault. Because *every* action on a
process/protection target escalated to human approval, the automatic response to a
breaker-manipulation attack could not even **raise an operator alarm** until a human
approved the alarm — useless precisely in the worst case:

```
DETECTION PS-PROC-001 -> incident 1
action snapshot_evidence -> status=awaiting_approval tier=3 verdict=require_approval
action notify_operator   -> status=awaiting_approval tier=3 verdict=require_approval
```

Policy 1.1.0 adds an `observational` flag: an action exempt from target escalation
only if it touches **nothing but the platform's own records** — it does not reach
the device, consume its resources, or alter traffic to it. Exactly three qualify:
`notify_operator`, `snapshot_evidence`, `tag_asset`.

The bar is deliberately high. `increase_logging` and `capture_pcap` are **not**
observational, because raising an IED's log level consumes that IED's CPU and
arranging a capture may mean touching a device or a span port. Two added tests fail
if a future edit marks a device-touching action observational, and the forbidden
check still runs first, so the exemption can never reach the process.

## 7. Resilience — verified by accident, kept as evidence

The backend was restarted mid-run while the detector was streaming:

```
WARNING GET /api/v1/events?after_id=42&limit=200 failed: ConnectionRefusedError(111)
WARNING GET /api/v1/events?after_id=42&limit=200 failed: ConnectionRefusedError(111)
INFO    stats {'events_seen': 42, 'detections': 6, ...} cursor=42
WARNING DETECTION PS-PROC-001 -> incident 5
```

The detector retried, kept its cursor and lost no events. The collector applies the
same discipline: offsets advance only after a successful POST, so a backend outage
produces backpressure rather than data loss.

## 8. Honest limitations

1. ~~**`ps-electrical` is not in this commit.**~~ **Closed.** The twin is in and the
   loop has been exercised end to end against a live pandapower 3.5.6 model: a 3ph
   fault at `BUS_F1` drove feeder current from 0.119 kA to 6.178 kA (×51.9), the
   ANSI 50 element tripped, `CB_F1` opened, the faulted feeder was isolated and the
   20 kV busbar recovered from 0.7008 pu to 1.0117 pu. Closing this gap is what
   exposed EI-004 — see §4.1. The remaining physics limitations are item 6 below.
2. **No IEC 61850 yet.** Breaker commands in this slice carry a `source` field
   rather than arriving as MMS or GOOSE. `PS-PROC-002` therefore catches a forged
   *claim* of protection origin, not a cryptographically or protocol-level forged
   frame. The 61850 transport is a separate work item being de-risked in parallel.
3. **Correlation window is coarse.** `PS_CAUSE_WINDOW_S` defaults to 15 s against a
   2 Hz twin. An attacker who opens a breaker inside the window of a genuine,
   unrelated trip on the *same* breaker would be masked.
4. **A breaker *close* is not analysed.** Closing onto a fault is a real scenario
   these rules do not yet cover.
5. **11 of 16 SOAR executors are not implemented.** They are registered and return
   `{"ok": false, "error": "not_implemented", "blocked_on": "..."}`, and the action
   is recorded as **failed**. Nothing reports a response it did not perform.
6. **Protection timing is not protection-grade.** Default tick is 5 Hz for the relay
   loop and 2 Hz for the twin; no CT/VT transients, no harmonic restraint, no
   directional or differential elements. Trip times below ~1 tick cannot be resolved.
7. **No schema migrations.** Tables are created with `metadata.create_all` plus a
   short list of idempotent `ADD COLUMN IF NOT EXISTS` statements in `db.py` (§4.2).
   That covers **added columns only** — a rename or a retype would be silently
   skipped against an existing database. Alembic is needed for anything more.
8. **No authentication on the platform API.** It is bound to `127.0.0.1` only. API
   authentication is Phase 5 work and must be closed before the Phase 10 checklist.
9. **ELK is not yet wired to this project.** The slice uses its own Postgres event
   store; integration with the existing ELK stack is a later, explicit step.
10. **Detection metrics have not been measured.** Rules were exercised with
    hand-built positive and negative cases plus the five live cases in §4.1, which
    demonstrates the mechanism but is not a precision/recall/FPR evaluation. Five
    cases is not a false-positive rate, and EI-004 is a standing reminder that the
    benign cases are the ones that find defects. Those numbers come from the Phase 9
    experiments and will not be quoted before then.
11. **No breaker-failure protection (ANSI 50BF).** The twin can now model a breaker
    that fails to operate and the detector reports it, but nothing clears the fault:
    graded upstream backup needs tens of seconds at the currents involved. The
    protection scheme is therefore not complete, and must not be described as such.
12. **Judgement is deferred by 20 s.** Detection of a breaker anomaly is now
    deliberately delayed by `PS_JUDGE_DELAY_S` so corroborating evidence can arrive
    (§4.1). This is a correctness-for-latency trade made knowingly: any MTTD quoted
    for these rules must state that it includes the deferral.

## 9. Environment note

`docker compose` (the CLI plugin) failed on this machine during the session with
`docker: unknown command: docker compose`, while the plugin binary was present in
`resources/cli-plugins` and the engine was healthy (29.4.1). Standalone
`docker-compose` v5.1.3 works and was used throughout. This matters beyond this
slice: the existing lab's scripts and the attack console all use `COMPOSE="docker
compose"`, so they would fail in the same state. Worth re-checking after a full
Docker Desktop restart before any demo.
