# API Documentation — SEC and Interlocking Monitoring Service

Two HTTP services inside `ot_net`. Both are Python 3.11 stdlib only (`http.server`),
no framework, no database (contract §3). All timestamps are ISO-8601 UTC with `Z`.

- **SEC** (Signalling Equipment Controller) — `plc:8080`, base `/api/v1`. Read
  endpoints are GET and side-effect free; command endpoints are POST and are
  authorised by role. Every POST is audited whether it succeeds or fails.
- **Interlocking Monitoring Service** — `rail-ilk:8080`, base `/ilk`. Read-only;
  **no POST**; never accepts a command (contract §7).

> **The `X-OT-Role` header is NOT the security boundary.** It is an
> application-layer role *for the simulation*, demonstrating least privilege
> *inside* the OT app. The real controls are the per-user `PermitOpen` list, the
> nftables `policy drop` on fw1/fw2, and the SSH certificates on the gateway. A
> client that can already reach `plc:8080` can set any header it likes; the SEC
> says so plainly rather than overclaiming (contract §6, `infra/railway/api/roles.py`).

## 1. Roles and capabilities (`X-OT-Role`)

| Role | Capabilities | Set how |
|---|---|---|
| `viewer` | `read` (GET only) | explicit, or any **unrecognised** value (least privilege) |
| `operator` | `read`, `operate` (routes, signals, points, alarm ack, normal train commands) | explicit, or **default** when no header |
| `engineer` | `read`, `operate`, `simctl` (simulation control + scenario), `inject` (fault injection: `COMMS_LOSS`/`COMMS_RESTORE`) | explicit |

An unknown role string collapses to `viewer`, **never** to the default. The OCC
proxy sets `X-OT-Role` from `?role=`; absent that, the SEC behaves as an
`operator` console (the slot the HMI used to be).

## 2. Status codes (contract §6)

| Code | Meaning | Body |
|---|---|---|
| `200` | command accepted | the verdict object (for safety commands) or the resource |
| `400` | malformed body | `{"error":"BAD_REQUEST","message":...,"status":400}` — audited I9 |
| `403` | role not permitted | `{"error":"ROLE_NOT_PERMITTED",...}` — audited I9 |
| `404` | unknown asset | `{"error":"NOT_FOUND",...}` — audited I9 |
| `409` | rejected by interlocking | **the verdict object** (a *successful* safety refusal, not a server error) |
| `422` | bad enum value | `{"error":...,"status":422}` — audited I9 |

## 3. SEC — read endpoints (GET, `read`, side-effect free)

| Path | Returns |
|---|---|
| `/healthz` | `{"ok":true,"uptime_s":N,"tick":N}` |
| `/api/v1/topology` | the `network.json` model, as loaded |
| `/api/v1/state` | full live state snapshot (see §5) |
| `/api/v1/stream` | **SSE**: `event: state` every tick, plus `event: alarm`, `event: safety` |
| `/api/v1/trains` · `/trains/{id}` · `/trains/{id}/history` | train list / detail / movement timeline |
| `/api/v1/sections` · `/sections/{id}` | track sections |
| `/api/v1/signals` · `/signals/{id}` · `/signals/{id}/history` | signals |
| `/api/v1/points` · `/points/{id}` | points / switches |
| `/api/v1/routes` · `/routes/{id}` | routes with state + conflicts |
| `/api/v1/routes/available?origin=&destination=` | candidate routes + pre-validation |
| `/api/v1/stations` · `/stations/{id}` | stations + platform occupancy |
| `/api/v1/zones` | interlocking zones + lock state |
| `/api/v1/alarms?severity=&category=&status=` | operational alarms |
| `/api/v1/events?type=&asset=&since=&limit=` | unified operational event log |
| `/api/v1/safety-log?limit=` | every interlocking decision, with invariant IDs |
| `/api/v1/scenarios` | the 10 simulation scenarios + definitions |
| `/api/v1/simulation` | mode, tick, speed, paused, scenario |

## 4. SEC — command endpoints (POST, audited)

All request bodies are JSON. The **authz** column is the minimum role; a lesser
role gets `403` (I9). The **safety** column is the invariant the interlocking may
cite on a `409`.

| Path | Request | Response | Authz | Safety / errors |
|---|---|---|---|---|
| `/api/v1/routes/request` | `{origin,destination,train_id?}` | verdict | `operate` | `409` I1/I2/I3; `422` bad id |
| `/api/v1/routes/{id}/cancel` | `{}` | verdict (`RELEASED`) | `operate` | `404`; `409` if not releasable |
| `/api/v1/signals/{id}/aspect` | `{aspect}` ∈ RED/YELLOW/GREEN/DARK/FAULT | verdict | `operate` | `409` **I4**; `422` bad aspect; `404` |
| `/api/v1/points/{id}/position` | `{position}` ∈ NORMAL/REVERSE | verdict | `operate` | `409` **I5**; `422` (TRANSITIONING/UNKNOWN not commandable); `404` |
| `/api/v1/trains/{id}/command` | `{command}` ∈ PAUSE/RESUME/STOP/EMERGENCY_STOP/COMMS_LOSS/COMMS_RESTORE | verdict/ack | `operate` (COMMS_LOSS/COMMS_RESTORE need `inject`→engineer) | `422` bad command; `404` |
| `/api/v1/alarms/{id}/ack` | `{by}` | ack (acknowledges only; never clears the cause) | `operate` | `404` |
| `/api/v1/simulation/control` | `{action}` ∈ START/PAUSE/RESUME/RESET/SPEED, `{speed?}` | sim state | `simctl`→engineer | `422` bad action/speed (0.1–50.0) |
| `/api/v1/simulation/scenario` | `{scenario_id}` | sim state | `simctl`→engineer | `404`/`422` bad scenario |

### `GET /api/v1/state` response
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

### Verdict object (returned by every validation path)
```json
{ "decision":"APPROVED", "invariant":null,
  "reasons":["all 3 sections clear","PT_C1 free and detected NORMAL"],
  "checked":["I1","I2","I3","I4","I5"],
  "ts":"2026-12-08T14:03:11Z", "request_id":"rq-000147" }
```
On refusal: `decision:"REJECTED"`, `invariant:"I3"`, `reasons[0]` = the specific
cause. `decision` ∈ `APPROVED | REJECTED | PENDING | LOCKED | RELEASED`.

## 5. Interlocking Monitoring Service — `rail-ilk:8080`, base `/ilk` (read-only)

| Path | Returns |
|---|---|
| `/healthz` | liveness |
| `/ilk/zones` | per-zone lock state, locked points, reserved routes |
| `/ilk/invariants` | the I1–I9 table with current pass/fail |
| `/ilk/decisions?limit=` | the safety decision log, mirrored from the SEC |

It polls the SEC inside `ot_net` and exposes **no** POST. Reachable only by
`engineer1` through the jump host (the one additive `PermitOpen` + fw2 rule); corp
cannot reach it at all. This is attack scenario 15.

## 6. Audit (what the SIEM ingests)

The SEC appends one JSON object per line to `/var/log/railway/railway.jsonl`
(`infra/railway/api/audit.py`); the SIEM mounts that volume **read-only**. There
is no syslog, no HTTP shipper, no socket — OT may not initiate outbound (contract
§1, FW2-DROP-EGRESS). Record `type` ∈ `safety_decision | safety_refusal |
authz_denied | command_invalid | command_accepted | alarm | engine_error |
service_start | service_stop`; fields include `status`, `role`, `raw_role`,
`role_recognised`, `method`, `path`, `decision`, `invariant`, `request_id`,
`sim_time`, `ts`, `service`. The SIEM rules that read these are documented in
`docs/ATTACK_MAP.md` and `monitoring/elk/elastalert/rules/12..14`.
