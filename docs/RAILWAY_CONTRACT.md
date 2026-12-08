# RAILWAY CONTRACT — the frozen interfaces (Phase 0 + Phase 1)

> This is the single source of truth every railway workstream builds against.
> Topology lives in `infra/railway/topology/network.json` and nowhere else.
> If something here is wrong, say so and get it changed — do not diverge quietly.

---

## 1. Phase 0 audit — what exists, what is reused, what must not change

Measured on `old-archt` @ `2ddb294` (165 tracked files).

| Area | Finding |
|---|---|
| Zones | 4 Docker networks, 3 of them `internal: true`: `corp_net` 10.10.1.0/24, `dmz_net` 10.10.2.0/24, `ot_net` 10.10.3.0/24, `mon_net` 10.10.9.0/24 |
| Firewalls | `fw1` (corp↔dmz), `fw2` (dmz↔ot) — the ONLY multi-homed containers; nftables `policy drop` |
| Gateway | `jumphost` 10.10.2.10 — SSH certs + TOTP + JIT reaper + per-user `PermitOpen` |
| Alt gateway | `guacamole` 10.10.2.20 |
| SIEM | ELK + ElastAlert2 on `mon_net`; logs leave the zones by **read-only volume**, never by network |
| OT targets | `hmi` 10.10.3.10:1880 (Node-RED), `plc` 10.10.3.20:8080 + Modbus :502 |
| Water-tank coupling | **Tiny**: `infra/plc/tank_sim.py` (183 lines), `infra/plc/tank.st` (36), `infra/hmi/flows.json`. Docs reference it; the 11 attacks do **not** |
| Attack suite | 11 scenarios, host-side, `attacks/scenarios/NN/{attack.sh,expected.md}` + `_lib.sh` |
| Frontend stack | **None.** No React, no TypeScript, no `package.json`, no build step. UI = stdlib `http.server` in Python (`infra/fwpanel/app.py`, `attacks/console/server_host.py`) + Node-RED + Kibana |

### Security guarantees that MUST NOT change (prompt §3, §19)
1. `policy drop` on both firewalls; every new flow is an explicit, commented rule.
2. No OT service published to the host. No OT service reachable from `corp_net`.
3. OT may never initiate outbound (`FW2-DROP-EGRESS` stays).
4. Per-user `PermitOpen` stays the primary OT authorisation control.
5. Certificate + TOTP + JIT expiry + reaper untouched.
6. Logs reach the SIEM by read-only volume only.

---

## 2. Migration decision — reuse the slots, keep the security plane byte-identical

The water tank is replaced **in place**, reusing the two existing OT service slots, so
`fw2.nft` and `sshd_config` need **no edits** for the core system:

| Container | Address | Was | Becomes |
|---|---|---|---|
| `hmi` | 10.10.3.10:**1880** | Node-RED tank dashboard | **Railway OCC** — the 10-page Operations Control Center (static files + `/api` reverse proxy) |
| `plc` | 10.10.3.20:**8080** | `tank_sim.py` (Modbus+web) | **SEC** — Signalling Equipment Controller: authoritative simulation engine + REST/SSE API |
| `rail-ilk` | 10.10.3.**40**:8080 | *(new)* | **Interlocking Monitoring Service** — read-only safety state, `engineer1` only |

**Why this works without touching the firewall:** `hmi` → `plc` is *intra-zone*
(both on `ot_net`, same Docker bridge), so that traffic is switched, never routed
through `fw2`. The OCC can therefore proxy `/api/*` to `plc:8080` while the existing
rules `jumphost→.10:1880`, `jumphost→.20:8080` and `guacamole→.10:1880` keep working
exactly as they do today.

**The one additive security change** (new resource ⇒ new least-privilege rule):
- `infra/fw/fw2.nft`: add `ip saddr 10.10.2.10 ip daddr 10.10.3.40 tcp dport 8080 ct state new accept`
- `jumphost/sshd_config`: `Match User engineer1` → `PermitOpen` gains `10.10.3.40:8080`
- `operator1` and `vendor1` get **no** access to `.40`. That is what attack S15 proves.

Node-RED is retired, which also returns ~110 MiB of RAM to the lab.
`tank.st` / `tank_sim.py` are deleted from the live path and documented as legacy history.

### Role → railway resource matrix (the authorisation story)
| Principal | OCC `.10:1880` | SEC API `.20:8080` | Interlocking `.40:8080` |
|---|---|---|---|
| `operator1` | ✅ view + operate | ❌ | ❌ |
| `engineer1` | ✅ | ✅ | ✅ |
| `vendor1` | ❌ | ✅ read-only | ❌ |
| `admin1` | ❌ (`AllowTcpForwarding no`) | ❌ | ❌ |

---

## 3. Technology rules (non-negotiable, prompt §12/§19.15)

- **Python 3.11 standard library only** for all three services: `http.server`,
  `socketserver`, `json`, `threading`, `urllib`. No Flask, FastAPI, pydantic, PyYAML.
  Matches `infra/fwpanel/app.py` and keeps the images tiny.
- **Frontend: vanilla ES modules + inline SVG.** No React, no npm, no bundler, no
  `node_modules`, no build step. Files are served as-is.
- **No database.** State is in memory in the SEC; the event/alarm log is a bounded
  in-memory ring buffer plus an append-only JSONL file for the SIEM.
- **No message broker, no extra microservices** beyond the three above.
- Live updates: **Server-Sent Events** (`text/event-stream`), with client reconnect.
- File header style: match the repo — `# path/to/file.py (owner: <workstream>) — one-line purpose.`
  then a comment block explaining *why*, not *what*.

### Determinism (prompt §4.2.E, §16)
- The engine is **tick-based**: `engine.tick()` advances exactly `TICK_MS = 500` of
  simulated time. Nothing reads the wall clock for control decisions.
- **`random` is forbidden in the core model.** Faults happen only when a scenario or
  an API call injects them. Tests call `tick()` N times and assert exact state.
- Timestamps in payloads are ISO-8601 UTC with `Z`, derived from the simulated clock.

---

## 4. Data model — canonical enums (use these exact strings)

```
SectionState   CLEAR | OCCUPIED | RESERVED | BLOCKED | FAULT | UNKNOWN
SignalAspect   RED | YELLOW | GREEN | DARK | FAULT
SignalOpState  NORMAL | DEGRADED | FAILED | COMMS_LOST
PointPosition  NORMAL | REVERSE | TRANSITIONING | UNKNOWN
PointLock      UNLOCKED | LOCKED_BY_ROUTE | LOCKED_MAINTENANCE
TrainStatus    STOPPED | RUNNING | APPROACHING | DWELLING | DELAYED | EMERGENCY_STOP | COMMUNICATION_LOST
RouteState     REQUESTED | APPROVED | REJECTED | PENDING | LOCKED | ACTIVE | RELEASED
AlarmSeverity  CRITICAL | HIGH | MEDIUM | LOW | INFORMATIONAL
AlarmStatus    ACTIVE | ACKNOWLEDGED | CLEARED
AlarmCategory  SIGNAL_FAILURE | TRACK_OCCUPANCY_FAULT | SWITCH_FAILURE | COMMUNICATION_LOSS |
               ROUTE_CONFLICT | SENSOR_FAILURE | INTERLOCKING_REJECTION | TRAIN_DELAY | SIMULATOR_FAULT
OperatingMode  NORMAL | DEGRADED | MAINTENANCE | SIMULATION_PAUSED | EMERGENCY_SIMULATION
Direction      EAST | WEST
```

`UNKNOWN` is never equivalent to `CLEAR`. Anything stale is `UNKNOWN` and is treated
as unsafe (invariant I7).

---

## 5. The interlocking contract — invariant IDs

Every rejection names the invariant that produced it. These IDs appear in the API,
the UI, the safety event log and the tests.

| ID | Invariant |
|---|---|
| **I1** | Two trains may not occupy the same exclusive section at once |
| **I2** | Conflicting routes may not be reserved at once (shared exclusive section, or the same point demanded in opposing positions) |
| **I3** | A route may not be set if any section on it is OCCUPIED, BLOCKED or FAULT |
| **I4** | A signal may not show GREEN unless its route is LOCKED, every required point is detected in position and every section ahead is CLEAR |
| **I5** | A point may not move while `LOCKED_BY_ROUTE`, nor while its protected section is occupied |
| **I6** | A route releases only section-by-section behind the train, after the train has fully cleared each one |
| **I7** | UNKNOWN or stale safety state is never read as CLEAR |
| **I8** | Loss of communication drives the affected movement to its most restrictive state (signals to RED/DARK, train to COMMUNICATION_LOST) |
| **I9** | A malformed, unauthorised or non-existent command is rejected and audited |

**Verdict shape** — returned by every validation path:

```json
{
  "decision": "APPROVED",
  "invariant": null,
  "reasons": ["all 3 sections clear", "PT_C1 free and detected NORMAL"],
  "checked": ["I1","I2","I3","I4","I5"],
  "ts": "2026-12-08T14:03:11Z",
  "request_id": "rq-000147"
}
```
On refusal: `"decision": "REJECTED"`, `"invariant": "I3"`, and `reasons[0]` is the
specific cause, e.g. `"section T_VIA is OCCUPIED by TR1002"`.
`decision` ∈ `APPROVED | REJECTED | PENDING | LOCKED | RELEASED`.

---

## 6. API contract — SEC on `plc:8080`, base `/api/v1`

Read endpoints are GET and side-effect free. Command endpoints are POST and are
**authorised by role** (§7). Every POST is audited whether it succeeds or fails.

| Method | Path | Purpose |
|---|---|---|
| GET | `/healthz` | liveness: `{"ok":true,"uptime_s":N,"tick":N}` |
| GET | `/api/v1/healthz` | same handler, inside `/api` so it survives the OCC proxy. **Use this as the liveness probe** — it touches no engine state |
| GET | `/api/v1/invariants` | the live I1–I9 pass/fail table, computed by the engine. Exists so `rail-ilk` can mirror the authoritative result instead of re-implementing the invariants and risking a verdict that contradicts the interlocking |
| GET | `/api/v1/topology` | the network.json model, as loaded |
| GET | `/api/v1/state` | full live state snapshot (see below) |
| GET | `/api/v1/stream` | **SSE**: `event: state` every tick, `event: alarm`, `event: safety` |
| GET | `/api/v1/trains` · `/trains/{id}` · `/trains/{id}/history` | train list / detail / movement timeline |
| GET | `/api/v1/sections` · `/sections/{id}` | track sections |
| GET | `/api/v1/signals` · `/signals/{id}` · `/signals/{id}/history` | signals |
| GET | `/api/v1/points` · `/points/{id}` | points / switches |
| GET | `/api/v1/routes` · `/routes/{id}` | routes, with state + conflicts |
| GET | `/api/v1/routes/available?origin=&destination=` | candidate routes + pre-validation |
| GET | `/api/v1/stations` · `/stations/{id}` | stations + platform occupancy |
| GET | `/api/v1/zones` | interlocking zones + lock state |
| GET | `/api/v1/alarms?severity=&category=&status=` | operational alarms |
| GET | `/api/v1/events?type=&asset=&since=&limit=` | unified operational event log |
| GET | `/api/v1/safety-log?limit=` | every interlocking decision, with invariant IDs |
| GET | `/api/v1/scenarios` | the 10 simulation scenarios + definitions |
| GET | `/api/v1/simulation` | mode, tick, speed, paused, scenario |
| POST | `/api/v1/routes/request` | `{origin,destination,train_id?}` → **verdict** |
| POST | `/api/v1/routes/{id}/cancel` | release a reserved route |
| POST | `/api/v1/signals/{id}/aspect` | `{aspect}` → verdict (I4 enforced) |
| POST | `/api/v1/points/{id}/position` | `{position}` → verdict (I5 enforced) |
| POST | `/api/v1/trains/{id}/command` | `{command}` ∈ `PAUSE|RESUME|STOP|EMERGENCY_STOP|COMMS_LOSS|COMMS_RESTORE` |
| POST | `/api/v1/alarms/{id}/ack` | `{by}` — acknowledges only; never clears the cause |
| POST | `/api/v1/simulation/control` | `{action}` ∈ `START|PAUSE|RESUME|RESET|SPEED`, `{speed?}` |
| POST | `/api/v1/simulation/scenario` | `{scenario_id}` — load a scenario |

`GET /api/v1/state` returns:
```json
{ "tick": 1482, "sim_time": "2026-12-08T14:03:11Z", "mode": "NORMAL", "paused": false,
  "speed": 1.0, "scenario": "SC01",
  "trains": [...], "sections": [...], "signals": [...], "points": [...],
  "routes": [...], "zones": [...],
  "kpis": { "trains_total":6, "trains_moving":3, "trains_stopped":3,
            "sections_occupied":4, "sections_clear":11, "sections_faulted":1,
            "routes_active":2, "routes_reserved":1,
            "signals_total":13, "signals_faulted":0,
            "points_total":4, "points_faulted":0, "alarms_active":2 },
  "alarms_recent": [...], "events_recent": [...] }
```

### Errors
`400` malformed body · `403` role not permitted (audited, I9) · `404` unknown asset ·
`405` wrong method (`Allow:` header set) · `409` rejected by interlocking — **body is the
verdict object** · `413` body over the 64 KiB cap · `422` bad enum value, or
`VALUE_OUT_OF_RANGE` for a right-type/wrong-value field such as `speed: 9999`.
A `409` is a *successful* safety refusal, not a server error.

An oversized body is `413`, not `400`: it may be perfectly well-formed JSON, so calling
it malformed would be false.

**The two refusals are structurally disjoint, so a client can tell them apart even behind
a proxy that loses the status code:**

| | Interlocking refusal | Authorisation refusal |
|---|---|---|
| status | `409` | `403` |
| body has | `decision`, `invariant`, `reasons`, `checked`, `request_id` | `error`, `status`, `message`, `detail`, `invariant: "I9"` |
| body lacks | `error` | `decision` |
| test | `body.decision === "REJECTED"` | `body.error === "ROLE_NOT_PERMITTED"` |

Every response also carries `X-OT-Role-Applied`, naming the role actually used. An
unrecognised role is **not** given the default — it drops to least privilege (`viewer`).

### Field names on the wire
`infra/railway/api/SCHEMA.md` is the measured record of what the SEC actually emits,
extracted from a live run. It is authoritative over any guess. Notably: the signal key is
`aspect` (not `current_aspect`); `occupied_by` is a **list**; the alarm ack field is
`acked_by`; point `detected` is a **boolean**; `*_tick` fields are tick numbers, **not**
timestamps; collections are wrapped (`{"trains":[…],"count":N,"ts":…}`) while detail
endpoints return a bare object and commands return the bare verdict. Event `type` is
WS1's open vocabulary (27 values at time of writing), not a frozen §4 enum — populate any
type filter at runtime.

### Role handling (honest about what it is)
The SEC reads `X-OT-Role` (set by the OCC proxy from `?role=`, default `operator`).
This is an **application-layer role for the simulation**, demonstrating least
privilege *inside* the OT app. It is **not** the security boundary and must never be
described as one — the real control is `PermitOpen` + firewall + certificates on the
gateway. Say this plainly in the docs; do not overclaim.
Roles: `operator` (routes, signals, points, alarms ack), `engineer` (+ simulation
control, fault injection), `viewer` (GET only).

---

## 7. Interlocking Monitoring Service — `rail-ilk:8080`

Separate service, **read-only**, so that "can you even reach the interlocking?" is a
distinct, testable authorisation question (attack S15).

| Method | Path | Purpose |
|---|---|---|
| GET | `/healthz` | liveness |
| GET | `/ilk/zones` | per-zone lock state, locked points, reserved routes |
| GET | `/ilk/invariants` | the I1–I9 table with current pass/fail |
| GET | `/ilk/decisions?limit=` | the safety decision log, mirrored from the SEC |

It polls the SEC inside `ot_net` and exposes **no** POST. It never accepts a command.

---

## 8. File ownership — do not write outside your own list

| WS | Owns |
|---|---|
| **WS1 engine** | `infra/railway/sim/**` |
| **WS2 api** | `infra/railway/api/**`, `infra/plc/{Dockerfile,entrypoint.sh}`, `infra/railway/ilk/**` |
| **WS3 occ-core** | `infra/railway/occ/{index.html,css/**,js/core/**,js/map/**}`, `js/pages/{overview,network,trains,stations}.js`, `infra/hmi/{Dockerfile,entrypoint.sh,server.py}` |
| **WS4 occ-pages** | `infra/railway/occ/js/pages/{signals,tracks,routes,alarms,timeline,simctl,security}.js` |
| **WS5 security+docs** | `infra/fw/fw2.nft`, `jumphost/sshd_config`, `infra/compose.infra.yaml`, `attacks/**`, `integration/**`, `docs/**`, `README.md` |

Shared read-only input for everyone: `infra/railway/topology/network.json` and this file.

---

## 9. Honesty rules (prompt §19.5–§19.11) — these are hard gates

- No static mock data standing in for a backend. Every number on screen comes from
  `/api/v1/*`. If something is a placeholder, label it in the UI.
- No fabricated security alerts, detections or attack results.
- No claimed test run that did not execute. Paste real output.
- No SIL / ETCS / CBTC / safety-certification claim anywhere.
- A failing test is reported as failing.
- Status by colour alone is not acceptable: always ship a text label too.
