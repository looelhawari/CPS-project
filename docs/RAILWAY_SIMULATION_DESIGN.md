# Railway Simulation Design

The protected environment is a **simulated regional railway**, "Coastal & Northern
Lines". It describes no real location or equipment and claims no SIL/ETCS/CBTC
compliance (see `infra/railway/topology/network.json` → `meta.disclaimer`). The
topology lives in that one JSON file and nowhere else; the engine, the OCC map and
the interlocking all read it and agree by construction.

## 1. The network (from `network.json`)

- **2 lines** — Coastal (`LINE_CST`) and Northern (`LINE_NOR`).
- **4 interlocking zones** — Central (`Z_CEN`), Harbour Viaduct single-line
  (`Z_VIA`), Industrial Junction (`Z_IJN`), North Terminal (`Z_NTM`).
- **3 stations** — Central (CEN), Industrial Junction (IJN, with a maintenance
  siding), North Terminal (NTM).
- **16 track sections**, **4 points** (PT_C1, PT_I1, PT_I2, PT_N1), **13 signals**,
  **17 routes**, **6 trains** (intercity, regional, freight, maintenance).
- Geometry is schematic (viewBox `0 0 1800 480`) — a line diagram, not a map.

## 2. The engine (SEC core, `infra/railway/sim/railsim/`)

- **Tick-based and deterministic** (contract §3): `engine.tick()` advances exactly
  `TICK_MS = 500` of simulated time. Nothing reads the wall clock for a control
  decision, and `random` is forbidden in the core model. Faults happen only when a
  scenario or an API call injects them, so tests can `tick()` N times and assert
  exact state.
- Modules: `topology.py` (loads the model), `model.py` (state), `trains.py`
  (movement), `routes.py` (route setting/release), `interlocking.py` (the safety
  authority — see `docs/INTERLOCKING_DESIGN.md`), `alarms.py`, `events.py`.
- The engine exposes state and a subscription stream to the API layer
  (`infra/railway/api/`), which serves REST + SSE and writes the audit trail.

## 3. Canonical enums (contract §4 — exact strings)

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

`UNKNOWN` is never equivalent to `CLEAR`. Anything stale is `UNKNOWN` and treated
as unsafe (invariant I7).

## 4. Scenarios
The SEC ships a catalog of 10 simulation scenarios (`GET /api/v1/scenarios`), loaded
with `POST /api/v1/simulation/scenario {scenario_id}` (engineer only). These drive
normal operation and injected faults (sensor failure, comms loss, conflicts) so the
interlocking and the detection pipeline can be exercised deterministically. The
attack tests 12–18 use the engineer fault/command paths and then assert the safety
verdict (see `docs/TESTING_REPORT.md` for execution status).

## 5. Legacy: why the water tank was retired (contract §2, §19.12)

The earlier OT demonstrator was a **water-tank process** (`infra/plc/tank.st`,
`infra/plc/tank_sim.py`, `infra/hmi/flows.json`). It was retired because the project
pivoted to a railway signalling scenario, which is a far more representative
cyber-physical OT target (signalling, interlocking, trains) and maps directly onto
the recognised ENISA railway risk scenario in `docs/THREAT_MODEL_STRIDE.md`.

| Retired file | What it was | Replaced by |
|---|---|---|
| `infra/plc/tank_sim.py` | pymodbus runtime executing the tank control logic on `plc` | **SEC** — `infra/railway/api/` + `infra/railway/sim/` on the same `plc` slot |
| `infra/plc/tank.st` | IEC 61131-3 tank control program (reference) | the interlocking engine `infra/railway/sim/railsim/interlocking.py` |
| `infra/hmi/flows.json` | Node-RED tank dashboard on `hmi` | **Railway OCC** — `infra/railway/occ/` served by `infra/hmi/server.py` |

Retirement method (kept honest, no useful artefact deleted without a replacement):
the three files are **left in the tree as legacy history** — `tank.st` and
`tank_sim.py` now carry a `RETIRED — LEGACY REFERENCE ONLY` banner, and
`infra/hmi/Dockerfile` (WS3) states that `flows.json` is intentionally no longer
copied or executed. They are **off the live path** once the `plc`/`hmi` images run
the SEC/OCC runtimes. Retiring Node-RED also returns ~110 MiB of RAM to the lab.

Modbus TCP 502 was part of the tank world; it is used **nowhere** in the railway
system (the SEC speaks HTTP on 8080). `fw2` therefore still has no rule for 502, so
any 502 attempt falls through to the logged drop — this is why scenario 8 remains a
valid, unchanged control test.
