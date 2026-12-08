# PowerShield OT — electrical simulation service (the digital twin)

A **quasi-static** [pandapower](https://pandapower.readthedocs.io) model of a
synthetic **110 kV / 20 kV distribution substation**, wrapped in a small
standard-library HTTP service and shipped as a Docker container. It is the
*Electrical* domain of the three simulation domains in
`docs/powershield/PHASE0_AUDIT_AND_ARCHITECTURE.md` §C.2.

## Scope and non-scope — read this first

* **Simulation only.** The network is synthetic. This service never connects to,
  scans, or references any real electrical installation.
* **No cybersecurity logic lives in this module.** It simulates physics and
  executes breaker commands. It does not authenticate, authorise, rate-limit,
  score or judge its callers, and it makes no security decisions. Protection
  logic is a separate module; detection and policy live in the defence plane.
  If a command arrives, it is executed and reported.
* **Quasi-static, not EMT.** Balanced steady-state load flow plus IEC 60909
  short-circuit calculations. There is no time-domain transient, no DC
  component, no CT/VT saturation, no arc model, no breaker arcing time.
* **Configuration via environment variables only.** No secrets in source.

## Topology

```
                        ext_grid (110 kV, S"k = 3000 MVA, R/X = 0.1)
                              |
                           [BB_110]  110 kV incoming busbar
                          /          \
                   CB_T1_HV          CB_T2_HV
                       |                  |
                  T1 25 MVA           T2 25 MVA    "25 MVA 110/20 kV" std type
                       |                  |
                    CB_T1              CB_T2
                       |                  |
                   [BB_20] --- CB_TIE --- [BB_20B]   20 kV busbar, 2 sections
                   /     \                /      \
               CB_F1    CB_F2         CB_F3      CB_F4
                 |        |             |          |
               L_F1     L_F2          L_F3       L_F4
                 |        |             |          |
             [BUS_F1] [BUS_F2]      [BUS_F3]   [BUS_F4]
               4.0 MW   3.1 MW        2.4 MW     5.0 MW
```

| Feeder | Breaker | Section | Line std type | Length | Load |
|---|---|---|---|---|---|
| F1 | `CB_F1` | `BB_20`  | `NA2XS2Y 1x240 RM/25 12/20 kV` | 3.2 km  | 4.0 MW / 1.20 Mvar |
| F2 | `CB_F2` | `BB_20`  | `NA2XS2Y 1x240 RM/25 12/20 kV` | 5.5 km  | 3.1 MW / 0.90 Mvar |
| F3 | `CB_F3` | `BB_20B` | `48-AL1/8-ST1A 20.0` (overhead)  | 12.0 km | 2.4 MW / 0.80 Mvar |
| F4 | `CB_F4` | `BB_20B` | `NA2XS2Y 1x240 RM/25 12/20 kV` | 2.0 km  | 5.0 MW / 1.50 Mvar |

All nine breakers are pandapower `switch` rows with `type == "CB"` and a stable
string name: `CB_T1_HV`, `CB_T1`, `CB_T2_HV`, `CB_T2`, `CB_TIE`,
`CB_F1`…`CB_F4`. The name→switch-index map is `SubstationMeta.breaker_idx`;
`GET /model` exposes the same names plus ratings and line lengths.

## HTTP API (frozen contract)

| Method | Path | Purpose |
|---|---|---|
| `GET`  | `/healthz` | `{"status","tick","converged"}` |
| `GET`  | `/state` | buses / breakers / feeders / transformers / faults |
| `GET`  | `/model` | static model description (asset-inventory source) |
| `GET`  | `/diagnostics` | solve time, open breakers, event-emitter counters |
| `POST` | `/breaker` | `{"name","closed","source","reason"}` → applied next tick |
| `POST` | `/fault` | `{"bus","type","duration_s"}` → IEC 60909 `i_ka`, auto-clears |
| `POST` | `/reset` | back to nominal, all closed, no faults |

Conventions:

* `v_kv` is always `vm_pu * vn_kv`.
* A quantity that is genuinely unavailable is `null`, never an invented number.
  A bus with no path to a source reports `vm_pu: null, v_kv: null,
  energized: false` rather than a fabricated `0`.
* An **open** breaker reports `i_ka/p_mw/q_mvar = 0.0`. That is a definition,
  not an estimate: an open breaker carries no current.
* Breaker `p_mw`/`q_mvar` are measured at the breaker's own terminal, positive
  from the busbar into the element (pandapower's native convention).
* `/breaker` with an unknown name → HTTP 404 `{"ok":false,"error":"unknown breaker"}`.

## Fault model

`POST /fault` does two independent things:

1. **IEC 60909 short circuit.** `pandapower.shortcircuit.calc_sc(net,
   fault=..., case="max", bus=...)` on a copy of the net with all fault shunts
   removed. The reported `i_ka` is `ikss_ka`, the initial symmetrical
   short-circuit current. This respects breaker positions — with one
   transformer incomer open, Ik" at `BB_20` drops from 11.74 kA to 6.29 kA.
2. **Load-flow visibility.** A short circuit computed in a separate
   sequence-domain calculation is invisible to a relay polling `/state`, so the
   fault is *also* inserted into the running load flow as a balanced
   three-phase **resistive shunt** at the faulted bus, with
   `R = PS_FAULT_R_FACTOR × Z_source`, where
   `Z_source = 1.1 × Un / (√3 × Ik")` is derived from the IEC 60909 result.

A *bolted* (zero-impedance) fault has no load-flow solution with constant-power
loads — Newton-Raphson, Iwamoto, Gauss-Seidel and BFSW all fail. A finite fault
resistance is therefore mandatory. `PS_FAULT_R_FACTOR=0.6` is the most severe
value measured to converge for this model; it yields a 48 % voltage dip at the
fault bus and 79 % of Ik" in the load flow. If a requested fault still will not
solve, the resistance is backed off by `PS_FAULT_BACKOFF` until it does, and the
response and `/state` report `load_flow_derated: true`. The IEC 60909 `i_ka` is
never altered by this.

`1ph` faults at 20 kV return only ~0.04 kA by design: the `25 MVA 110/20 kV`
transformer has a delta LV winding and no MV earthing transformer or Petersen
coil is modelled, so the 20 kV system has no zero-sequence source. `3ph` and
`2ph` are unaffected. See `ZERO_SEQ_ASSUMPTIONS` in `model.py`.

## Event emission

Every breaker state change and every fault start/clear is POSTed to
`PS_BACKEND_URL` in the platform envelope:

```json
{"events":[{"ts":"...","source_type":"electrical","source_id":"ps-electrical",
  "category":"process","action":"breaker_state_change","outcome":"success",
  "asset_id":"CB_F1","severity":30,
  "detail":{"closed":false,"source":"protection","reason":"..."}}]}
```

Actions emitted: `breaker_state_change`, `fault_start`, `fault_clear`,
`sim_reset`, `loadflow_state_change`. Emission is fire-and-forget on a bounded
queue with a dedicated worker thread and a 1 s timeout: if the backend is down,
events are dropped and counted (`GET /diagnostics`) and the simulation loop is
never blocked or killed.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PS_HTTP_HOST` | `0.0.0.0` | bind address |
| `PS_PORT` | `8080` | listen port |
| `PS_TICK_HZ` | `2.0` | simulation ticks per second (clamped 0.05–50) |
| `PS_SOURCE_ID` | `ps-electrical` | `source_id` in emitted events |
| `PS_BACKEND_URL` | `http://ps-backend:9000/api/v1/events` | event sink |
| `PS_EVENTS_ENABLED` | `1` | `0` disables emission entirely |
| `PS_EVENT_TIMEOUT_S` | `1.0` | HTTP timeout for event POSTs |
| `PS_FAULT_R_FACTOR` | `0.6` | fault resistance as a fraction of `Z_source` |
| `PS_FAULT_BACKOFF` | `1.6` | resistance multiplier when the load flow diverges |
| `PS_FAULT_BACKOFF_TRIES` | `5` | how many back-off steps to try |
| `PS_FAULT_Z_OHM_PER_KV` | `0.02` | fallback fault resistance per kV of bus voltage, used only when `calc_sc` fails so no `Z_source` is known |
| `PS_FAULT_MAX_DURATION_S` | `60.0` | cap on `duration_s` |
| `PS_LOG_LEVEL` | `INFO` | Python log level |

## Run

```bash
docker build -t ps-electrical:dev .
docker run --rm -p 8080:8080 -e PS_EVENTS_ENABLED=0 ps-electrical:dev

curl -s localhost:8080/healthz
curl -s localhost:8080/state
curl -s -X POST localhost:8080/fault \
     -H 'content-type: application/json' \
     -d '{"bus":"BB_20","type":"3ph","duration_s":3}'
```

## Verify

`verify.py` exercises the whole frozen contract against a running service and
prints the real responses, including the before/after numbers for a busbar
fault, a feeder fault and a breaker trip. It is standard library only, so it
runs inside the container:

```bash
docker exec <container> python verify.py --base http://127.0.0.1:8080
```

Add `--sink-port 8098` to start a local event sink and print every event the
service emitted (point `PS_BACKEND_URL` at it).

## Known limitations

See `docs/powershield/SPIKE_electrical.md` for the measured results and the
full, honest limitation list.
