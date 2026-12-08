# SEC wire schema — the real key names (owner: WS2)

> Contract §4 pins the **enum values** and §6 pins the **paths**. Neither pins the
> per-object **field names**. This file does, by measurement.
>
> **How this was produced:** every list below is the key union over a live
> `GET` against WS1's real engine (`railsim.engine`, topology
> `infra/railway/topology/network.json`), not from reading the source and not
> idealised. Commit this file's companion fact: WS2 owns the **envelopes, status
> codes and error bodies**; WS1's engine owns the **asset object fields**. If
> WS1 changes a field, this file is wrong until re-measured — regenerate it
> rather than trusting it blindly.
>
> No SIL / ETCS / CBTC compliance is claimed anywhere in this API.

---

## 1. Envelopes — bare array or wrapped?

**Every collection endpoint is wrapped in an object. Nothing returns a bare array.**

| Endpoint | Shape |
|---|---|
| `GET /api/v1/trains` | `{"trains":[…], "count":N, "ts":"…Z"}` |
| `GET /api/v1/sections` | `{"sections":[…], "count":N, "ts":"…Z"}` |
| `GET /api/v1/signals` | `{"signals":[…], "count":N, "ts":"…Z"}` |
| `GET /api/v1/points` | `{"points":[…], "count":N, "ts":"…Z"}` |
| `GET /api/v1/routes` | `{"routes":[…], "count":N, "ts":"…Z"}` |
| `GET /api/v1/stations` | `{"stations":[…], "count":N, "ts":"…Z"}` |
| `GET /api/v1/zones` | `{"zones":[…], "count":N, "ts":"…Z"}` |
| `GET /api/v1/scenarios` | `{"scenarios":[…], "count":N, "ts":"…Z"}` |
| `GET /api/v1/alarms` | `{"alarms":[…], "count":N, "filters":{"severity":…,"category":…,"status":…}, "ts":"…Z"}` |
| `GET /api/v1/events` | `{"events":[…], "count":N, "filters":{"type":…,"asset":…,"since":…,"limit":N}, "ts":"…Z"}` |
| `GET /api/v1/safety-log` | `{"decisions":[…], "count":N, "limit":N, "ts":"…Z"}` |
| `GET /api/v1/trains/{id}/history` | `{"train_id":"TR1001", "history":[…], "count":N, "ts":"…Z"}` |
| `GET /api/v1/signals/{id}/history` | `{"signal_id":"SG_CEN_1", "history":[…], "count":N, "ts":"…Z"}` |
| `GET /api/v1/routes/available` | `{"origin":…, "destination":…, "count":N, "candidates":[…], "advisory":true, "note":"…", "ts":"…Z"}` |

**Detail endpoints are the bare object, unwrapped** — `GET /api/v1/trains/TR1001`
returns the train object itself, no `{"train": …}` wrapper. Same for
`/sections/{id}`, `/signals/{id}`, `/points/{id}`, `/routes/{id}`, `/stations/{id}`.

**Command endpoints return the engine's verdict object, unwrapped** (see §9).

`ts` on an envelope is the API's **wall-clock** UTC. `sim_time` / `ts` **inside**
engine objects is the **simulated** clock. Both are ISO-8601 with a literal `Z`.

---

## 2. train

```json
{"id":"TR1001","number":"IC1001","type":"INTERCITY","status":"RUNNING",
 "section":"T_CEN_P1","offset_m":205.91,"progress":0.6435,"at":[223.46,200.0],
 "speed_kmh":53.3,"max_speed_kmh":160,"direction":"EAST","destination":"ST_NTM",
 "next_stop":"ST_IJN","occupied":["T_CEN_P1"],"route_id":"R_CP1_E","delay_s":0.0,
 "dwell_remaining":0,"comms_ok":true,"held":false,"hold_reason":"","length_m":200,
 "stops_made":0,"from_node":"N_CEN_P1_E","to_node":"N_CEN_TH","emergency":false,
 "paused":false}
```

| WS4 asked for | Real key |
|---|---|
| current section | `section` (string). `occupied` is the **list** of sections the train body covers |
| position / offset | `offset_m` (metres into `section`), `progress` (0..1), `at` (`[x,y]` viewBox coords, ready for the map) |
| direction | `direction` — `EAST`\|`WEST` |
| speed | `speed_kmh` |
| max speed | `max_speed_kmh` |
| destination | `destination` (a **station** id) |
| next stop | `next_stop` (a **station** id) |
| route | `route_id` (nullable) |
| status | `status` — `TrainStatus` enum |
| delay | `delay_s` (float seconds) |
| last telemetry / comms timestamp | **not published.** There is no per-train timestamp. Comms is the boolean `comms_ok`; `status` becomes `COMMUNICATION_LOST` on loss. Freshness for the whole snapshot is `state.tick` / `state.sim_time`. Render "—", do not synthesise a time. |

Extra, not requested but useful: `held` + `hold_reason` (why a train is not moving,
plain text), `dwell_remaining` (ticks), `stops_made`, `emergency`, `length_m`,
`from_node`/`to_node`.

---

## 3. section

```json
{"id":"T_CEN_P1","name":"Central Platform 1","state":"OCCUPIED",
 "occupied_by":["TR1001"],"reserved_by":null,"zone":"Z_CEN","station":"ST_CEN",
 "platform":"PF_CEN_1","length_m":320,"from":"N_CEN_P1_E","to":"N_CEN_TH",
 "exclusive":true,"bidirectional":true,"single_line":false,
 "geometry":[[60,200],[250,200],[300,240]],"last_update_tick":46,
 "stale":false,"inconsistent":false,"blocked":false,"sensor_faulted":false}
```

| WS4 asked for | Real key |
|---|---|
| state | `state` — `SectionState` enum |
| occupying train | `occupied_by` — **a list of train ids**, not a scalar. Empty list when clear |
| reserved-by route | `reserved_by` — route id or `null` |
| sensor state | `sensor_faulted` (bool) + `inconsistent` (bool: detection disagrees with the model) |
| operational status | `blocked` (bool, set out of use) — distinct from `state == "BLOCKED"` |
| last update | `last_update_tick` (**a tick number, not a timestamp**) plus `stale` (bool). `stale: true` means I7 applies: do not render as clear |
| station / platform | `station`, `platform` (both nullable) |

`geometry` is the schematic polyline from network.json, in viewBox units.

---

## 4. signal

```json
{"id":"SG_CEN_1","name":"Central P1 Starter","type":"STARTER","zone":"Z_CEN",
 "aspect":"YELLOW","op_state":"NORMAL","guards_section":"T_CEN_W",
 "from_section":"T_CEN_P1","direction":"EAST","at":[252,184],"comms_ok":true,
 "manual_hold":false,"faulted":false,"route_id":"R_CP1_E","last_change_tick":2}
```

**The key is `aspect`, not `current_aspect`.**

| WS4 asked for | Real key |
|---|---|
| aspect | `aspect` — `SignalAspect` enum |
| operational state | `op_state` — `SignalOpState` enum (`NORMAL`\|`DEGRADED`\|`FAILED`\|`COMMS_LOST`) + `faulted` (bool) |
| guarded section | `guards_section` (the section **ahead**, protected by this signal); `from_section` is the section the driver reads it from |
| zone | `zone` |
| associated route | `route_id` (nullable) |
| last change | `last_change_tick` (**tick number, not a timestamp**). Timestamped changes are in `GET /api/v1/signals/{id}/history` |
| comms status | `comms_ok` (bool); `op_state == "COMMS_LOST"` on loss |

`type` is `HOME`\|`STARTER`\|`BLOCK` (a topology attribute, not a contract §4 enum).

---

## 5. point

```json
{"id":"PT_C1","name":"Central Throat Points 1","zone":"Z_CEN","node":"N_CEN_TH",
 "at":[300,240],"position":"NORMAL","commanded":"NORMAL","detected":true,
 "lock":"LOCKED_BY_ROUTE","locked_by":"R_CP1_E","claim_position":"NORMAL",
 "transition_remaining":0,"transition_ticks":4,"common":"T_CEN_W",
 "normal_to":"T_CEN_P1","reverse_to":"T_CEN_P2",
 "protects":["T_CEN_W","T_CEN_P1","T_CEN_P2"],"faulted":false,"comms_ok":true,
 "legs":{"normal":[[300,240],[250,200]],"reverse":[[300,240],[250,280]]}}
```

| WS4 asked for | Real key |
|---|---|
| current position | `position` — `PointPosition` enum |
| requested position | `commanded` |
| detected position | `detected` is a **boolean** ("detection proves `position`"), not a position string. There is no separate detected-position field; when detection fails `position` goes `UNKNOWN` and `faulted` goes true |
| lock status | `lock` — `PointLock` enum; `locked_by` names the holding route |
| occupancy | **not on the point.** Use `protects` (list of section ids) and read those sections' `state` |
| associated route | `locked_by`; `claim_position` is the position the holding route demands |
| fault status | `faulted` (bool) + `comms_ok` (bool) |

`transition_remaining` / `transition_ticks` drive a "moving" animation;
`legs` is the schematic geometry for each position.

---

## 6. route

```json
{"id":"R_CP1_E","name":"Central P1 to Coastal Line","origin":"T_CEN_P1",
 "destination":"T_CST_1","direction":"EAST",
 "sections":["T_CEN_W","T_VIA","T_CST_1"],"points":{"PT_C1":"NORMAL"},
 "signals":["SG_CEN_1","SG_VIA_W"],"entry_signal":"SG_CEN_1","state":"LOCKED",
 "train_id":"TR1001","released_sections":[],
 "conflicts":["R_CP2_E","R_CST_CP1","R_CST_CP2","R_IJP1_W","R_IJP2_W"],
 "requested_tick":20}
```

| WS4 asked for | Real key |
|---|---|
| origin / destination | `origin`, `destination` — both **track section ids**, never station ids (see §10) |
| state | `state` — `RouteState` enum |
| assigned train | `train_id` (nullable) |
| reserved sections | `sections` (all of them, in order) and `released_sections` (those already given back behind the train, I6) |
| required point positions | `points` — an **object**, `{"PT_C1":"NORMAL"}` |
| associated signals | `signals` (list), `entry_signal` (scalar, nullable — `R_IJP1_SID` and `R_SID_IJP1` have none) |
| conflicts | `conflicts` — list of route ids sharing an exclusive section |
| timestamps | `requested_tick` only (**tick number**). Timestamped decisions are in `GET /api/v1/safety-log` |

---

## 7. zone, station, platform

```json
{"id":"Z_CEN","name":"Central Interlocking Zone",
 "sections":["T_CEN_P1","T_CEN_P2","T_CEN_W"],"points":["PT_C1"],
 "signals":["SG_CEN_1","SG_CEN_2","SG_CEN_H"],"comms_ok":true,"locked":true,
 "locked_points":["PT_C1"],"reserved_routes":["R_CP1_E"],
 "sections_occupied":["T_CEN_P1","T_CEN_W"]}
```

| WS4 asked for | Real key |
|---|---|
| locked points | `locked_points` |
| reserved routes | `reserved_routes` |
| failed conditions | **not published as a list.** The zone carries `locked` (bool) and `comms_ok` (bool). Per-invariant pass/fail is `GET /api/v1/invariants` (§11) / `rail-ilk` `/ilk/invariants`; per-asset faults are on the asset |

```json
{"id":"ST_CEN","name":"Central Station","code":"CEN","at":[155,150],"zone":"Z_CEN",
 "platforms":[{"id":"PF_CEN_1","name":"Platform 1","section":"T_CEN_P1",
               "length_m":320,"state":"OCCUPIED","occupied_by":["TR1001"]}]}
```

Platform occupancy is `state` + `occupied_by` **on the nested platform object**.

---

## 8. alarm, event, safety-log entry

### alarm
```json
{"id":"AL-0001","ts":"2026-12-08T06:00:20Z","tick":40,"category":"TRAIN_DELAY",
 "severity":"LOW","asset":"TR3002","message":"TR3002 (FR3002) delayed 20s: …",
 "status":"ACTIVE","acked_by":null,"acked_ts":null,"cleared_ts":null,
 "invariant":null}
```

| WS4 asked for | Real key |
|---|---|
| severity / category / status | `severity`, `category`, `status` — all contract §4 enums |
| source | **no `source` field.** `asset` is the affected asset id; `category` is the nature |
| affected asset | `asset` |
| timestamp | `ts` (**simulated** clock, ISO-8601 Z) + `tick` |
| description | `message` |
| acknowledged_by | **`acked_by`**, not `acknowledged_by`. Partner field `acked_ts` |
| resolution | `cleared_ts` (nullable). `status == "CLEARED"` when set. Ack never clears the cause |

`invariant` is non-null when the alarm came from an interlocking refusal (e.g. `"I3"`).

### event
```json
{"id":"ev-000018","ts":"2026-12-08T06:00:10Z","tick":20,"type":"MODE_CHANGE",
 "asset":"simulation","severity":"INFORMATIONAL","message":"operating mode …",
 "data":{"mode":"NORMAL","previous":"SIMULATION_PAUSED"}}
```

Keys: `id`, `ts`, `tick`, `type`, `asset`, `severity`, `message`, `data`.
`data` is a free-form object, per-type; do not depend on its keys.

**The `type` vocabulary — there is no EventType enum in contract §4, so here is
the set the engine actually emits (27 values, extracted from every
`event_log.emit(...)` call site in `infra/railway/sim/railsim/`):**

```
ALARM_ACKED   ALARM_CLEARED   ALARM_RAISED    COMMAND_REJECTED  FAULT_INJECTED
MODE_CHANGE   POINT_DETECTED  POINT_FAILED    POINT_MOVING      POINT_UNKNOWN
POINT_UNLOCKED ROUTE_ACTIVE   ROUTE_LOCKED    ROUTE_REJECTED    ROUTE_RELEASED
ROUTE_SET     SCENARIO_LOADED SECTION_ENTERED SECTION_RELEASED  SECTION_STATE
SENSOR_INCONSISTENT SIGNAL_ASPECT SIM_CONTROL SIM_INIT          TRAIN_ARRIVED
TRAIN_COMMAND TRAIN_TURNED
```

Treat it as **open**: it is WS1's vocabulary, not a frozen contract enum, so keep
populating the filter from runtime values and fall back gracefully on an unknown
one. `asset` is an asset id or the literal `"simulation"`.

### safety-log entry
```json
{"request_id":"rq-000007","ts":"2026-12-08T06:00:10Z","tick":20,
 "kind":"route.lock","asset":"R_CP1_E","actor":"interlocking","decision":"LOCKED",
 "invariant":null,"checked":["I4","I5"],
 "reasons":["route R_CP1_E locked","points PT_C1 detected and locked"],
 "detail":{}}
```

Keys: `request_id`, `ts`, `tick`, `kind`, `asset`, `actor`, `decision`,
`invariant`, `checked`, `reasons`, `detail`.
Note this is the **stored** record: it has `kind` / `asset` / `actor` / `detail`
*in addition to* the verdict fields. `kind` values seen so far:
`route.request`, `route.lock`, `route.cancel`, `simulation.scenario`,
`train.command`, `inject`. `actor` can be a role (`operator`, `engineer`) or the
engine itself (`interlocking`, `auto-dispatch`).

### history rows

`GET /api/v1/trains/{id}/history` → `history[]`:
`tick`, `ts`, `event`, `section`, `offset_m`, `speed_kmh`, `status`, `delay_s`,
`next_stop`. (`event` is a short movement-timeline label; `ts` is simulated time.)

`GET /api/v1/signals/{id}/history` → `history[]`:
`tick`, `ts`, `aspect`, `op_state`, `reason`.

Both are empty lists early in a run — that is "nothing has happened yet", not an
error. The envelope still reports `count: 0`.

### scenario

`GET /api/v1/scenarios` → `scenarios[]`:
`id`, `name`, `description`, `initial_conditions`, `expected_behaviour`,
`expected_safety_response`, `invariants` (the ids the scenario is meant to
exercise), `steps`.

---

## 9. Command responses — the verdict object

Returned **unwrapped** by every POST in contract §6:

```json
{"decision":"APPROVED","invariant":null,
 "reasons":["every section reported a fresh, known state",
            "all 3 sections clear: T_CEN_W, T_VIA, T_CST_1",
            "no conflicting route held (checked 5 conflicting routes; 1 routes currently held)",
            "no train stands on any of 3 route sections",
            "every required point is already detected in position"],
 "checked":["I1","I2","I3","I5","I7"],"ts":"2026-12-08T06:00:10Z",
 "request_id":"rq-000006"}
```

`decision` ∈ `APPROVED | REJECTED | PENDING | LOCKED | RELEASED`.
On refusal `invariant` is the id (`"I3"`) and `reasons[0]` is the specific cause.
The engine adds no `route_id` field to the verdict — correlate with
`request_id` against `GET /api/v1/safety-log`, whose record carries `asset`.

### status mapping (WS2 owns this)

| Engine `decision` | HTTP |
|---|---|
| `REJECTED` | **409**, body is the verdict object verbatim |
| anything else (`APPROVED`/`LOCKED`/`RELEASED`/`PENDING`) | **200**, body is the verdict object verbatim |
| engine returned `None` | **200**, `{"ok":true, …}` |

---

## 10. Error bodies — and WS4 question 1

**Yes: the HTTP status is the carrier, and a 403 body is structurally different
from a 409 body.** They cannot be confused even if a client ignores the status:

* **409** — body is the **verdict object**: has `decision`, `invariant`,
  `reasons`, `checked`, `request_id`. It has **no** `error` key.
* **403 / 400 / 404 / 405 / 413 / 422** — body is the **error object**: has
  `error` (a stable code string), `status` (the numeric status, **in the body**),
  `message`, `ts`, usually `detail`, and `invariant:"I9"` when the request was a
  command. It has **no** `decision` key.

So: `body.decision === "REJECTED"` ⇒ interlocking refusal;
`body.error === "ROLE_NOT_PERMITTED"` ⇒ authorisation refusal. `body.status`
mirrors the HTTP status for clients behind a proxy that flattens it.

```json
{"error":"ROLE_NOT_PERMITTED","status":403,
 "message":"role 'viewer' may not operate; allowed here: engineer, operator",
 "ts":"2026-12-08T12:12:41Z",
 "detail":{"role":"viewer","raw_role":"viewer","required_capability":"operate",
           "capabilities":["read"]},
 "invariant":"I9"}
```

| `error` code | HTTP | When |
|---|---|---|
| `BAD_REQUEST` | 400 | malformed JSON, missing field, wrong type, station id given where a section is required |
| `ROLE_NOT_PERMITTED` | 403 | role lacks the capability; also an unrecognised `X-OT-Role`, which collapses to `viewer` |
| `NOT_FOUND` | 404 | unknown asset id, unknown scenario, unknown endpoint |
| `METHOD_NOT_ALLOWED` | 405 | wrong method on a real path; `Allow` header is set |
| `BODY_TOO_LARGE` | 413 | body over 64 KiB |
| `BAD_ENUM_VALUE` | 422 | value not in the contract §4 enum; `detail.allowed` lists the legal set |
| `VALUE_OUT_OF_RANGE` | 422 | right type, unacceptable value (e.g. `speed: 9999`); `detail.min`/`detail.max` |
| `ENGINE_ERROR` / `INTERNAL` | 500 | a genuine fault in the SEC or engine. **A refusal is never a 5xx** |

Every response also carries the header `X-OT-Role-Applied`, naming the role the
SEC actually used — useful when an unrecognised header silently became `viewer`.

### Accepted command enums (reject client-side to save a round trip)

| POST | Field | Accepted |
|---|---|---|
| `/signals/{id}/aspect` | `aspect` | `RED` `YELLOW` `GREEN` `DARK` `FAULT` |
| `/points/{id}/position` | `position` | `NORMAL` `REVERSE` **only** — `TRANSITIONING`/`UNKNOWN` are states, not commands, and give 422 |
| `/trains/{id}/command` | `command` | `PAUSE` `RESUME` `STOP` `EMERGENCY_STOP` `COMMS_LOSS` `COMMS_RESTORE` |
| `/simulation/control` | `action` | `START` `PAUSE` `RESUME` `RESET` `SPEED`; `speed` required for `SPEED`, 0.1–50.0 |
| `/routes/request` | `origin`,`destination` | **track section ids.** A station id gives 400 with the platform sections listed in the message |
| `/alarms/{id}/ack` | `by` | non-empty string, ≤64 chars; required |
| `/simulation/scenario` | `scenario_id` | one of `GET /api/v1/scenarios` → `[].id` |

### Role → capability (header `X-OT-Role`, default `operator`)

| Role | GET | routes/signals/points/ack, PAUSE·RESUME·STOP·EMERGENCY_STOP | simulation control + scenario | COMMS_LOSS / COMMS_RESTORE |
|---|---|---|---|---|
| `viewer` | ✅ | ❌ | ❌ | ❌ |
| `operator` | ✅ | ✅ | ❌ | ❌ |
| `engineer` | ✅ | ✅ | ✅ | ✅ |

An unrecognised value is **not** the default — it becomes `viewer`. This is an
application-layer role for the simulation, **not** the security boundary (that is
`PermitOpen` + nftables + certificates on the gateway).

---

## 11. WS4 question 2 — the reachability probe

**Use `GET /api/v1/healthz`.** It was added for exactly this reason: `/healthz`
sits outside `/api` and will not pass the OCC's `/api/*` proxy. It is the same
handler, so it is cheap — it touches no engine state:

```json
{"ok":true,"uptime_s":4,"tick":9}
```

`GET /api/v1/simulation` **also works** and is still the right call when you want
mode/speed/paused/scenario, but prefer `/api/v1/healthz` for a liveness poll:
`/api/v1/simulation` asks the engine for its simulation view and returns ~16
fields, where the probe needs three.

```json
{"tick":11,"sim_time":"2026-12-08T06:00:05Z","tick_ms":500,"mode":"NORMAL",
 "paused":false,"speed":1.0,"scenario":null,"auto_dispatch":true,
 "event_write_failures":0,"ticks_driven":11,"uptime_s":5,
 "engine":"railsim.engine","sse_clients":0,
 "audit_path":"/var/log/railway/railway.jsonl","audit_degraded":null,
 "ts":"2026-12-08T12:12:06Z"}
```

Note `scenario` is `null` until a scenario is loaded — render "—", not "SC01".

---

## 12. SSE — `GET /api/v1/stream`

`Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache`.
Frames are `id: N` / `event: KIND` / `data: <one line of JSON>`.

| `event:` | `data:` payload |
|---|---|
| `state` | the whole `GET /api/v1/state` object, once per tick |
| `alarm` | one **alarm object** (§8) |
| `safety` | one **safety-log entry** (§8) — note: the stored record, so it has `kind`/`asset`/`actor`, not just the verdict |

On connect you get a `: sec stream open` comment, a `retry: 3000` hint and an
immediate `event: state` snapshot. An idle stream gets a `: ping` comment every
~15 s. While the simulation is paused there are **no `state` events** (no ticks);
only the heartbeat. A slow client has its oldest queued event dropped, so a
`state` frame may be skipped — never reconstruct state incrementally, each
`state` frame is a full snapshot.

---

## 13. Additive endpoints (not in contract §6) — flagged for WS5

| Path | Why |
|---|---|
| `GET /api/v1/healthz` | in-proxy liveness probe, §11. Same handler as `/healthz` |
| `GET /api/v1/invariants` | `{"invariants":[…],"count":9,"source":"engine","engine":"railsim.engine","tick":N,"ts":"…Z"}`. The engine's authoritative I1–I9 table, which §7 requires `rail-ilk` to serve and which `rail-ilk` can only reach over HTTP. Row keys: `id`, `text`, `status` (`PASS`/`FAIL`), `violations` (list), sometimes `note`. **Note `text`, not `invariant`, and `status`, not `pass`.** |

Both are read-only `GET`s. No contract path or enum was changed to add them.

---

## 14. Fields WS4 asked for that genuinely do not exist

Render these as "—" / "not published". Do **not** substitute a value.

| Wanted | Reality |
|---|---|
| train last-telemetry timestamp | no per-train timestamp; use `comms_ok` + snapshot `tick`/`sim_time` |
| section last-update **timestamp** | `last_update_tick` is a tick number; pair it with `state.sim_time` to convert |
| signal last-change **timestamp** | `last_change_tick` is a tick number; `/signals/{id}/history` rows do carry `ts` |
| point detected **position** | `detected` is a boolean; a detection failure shows as `position: "UNKNOWN"` + `faulted: true` |
| alarm `source` | use `asset` + `category` |
| alarm `acknowledged_by` | the key is `acked_by` |
| zone "failed conditions" list | use `/api/v1/invariants` (or `rail-ilk` `/ilk/invariants`) for I1–I9, and the per-asset `faulted`/`comms_ok`/`stale` flags |
| route timestamps | `requested_tick` only; timestamped decisions live in `/api/v1/safety-log` |

---

## 15. Regenerating this file

```sh
# from the repo root, with WS1's engine importable
PYTHONPATH="infra/railway:infra/railway/sim" \
  RAILWAY_LOG=/tmp/railway.jsonl \
  python -m api.server --topology infra/railway/topology/network.json \
                       --bind 127.0.0.1 --port 18093
# then take the key union of each collection from a live GET
```

(On Windows the `PYTHONPATH` separator is `;`. In the container the Dockerfile
sets `PYTHONPATH=/opt/sec:/opt/sec/railsim` and the entrypoint runs
`python3 -u -m railapi.server`.)
