# SPIKE — PowerShield OT electrical simulation service (the digital twin)

**Module:** `powershield/sim/electrical/`
**Domain:** *Electrical* simulation domain of the three domains in
`docs/powershield/PHASE0_AUDIT_AND_ARCHITECTURE.md` §C.2
**Date:** 2026-12-08
**Status:** built, containerised and verified end-to-end. Every number below is
pasted from a real run; nothing in this report is estimated or extrapolated.

> **Simulation only.** The network is synthetic. The service never connects to,
> scans, or references any real electrical installation.
>
> **No cybersecurity logic lives in this module.** It simulates physics and
> executes breaker commands. It does not authenticate, authorise, rate-limit,
> score or judge its callers and makes no security decisions. `source` and
> `reason` on a breaker command are recorded and forwarded, never checked.

---

## 1. Files created

All inside `D:\CPS\powershield\sim\electrical\` (nothing outside it was touched
except this report):

| File | Lines | Purpose |
|---|---|---|
| `model.py` | 432 | pandapower model of the substation; `build_substation()` → `(net, SubstationMeta)` with the stable breaker-name → switch-index map; `describe_model()` for `GET /model` |
| `service.py` | 1087 | `Simulator` (tick loop, command queue, fault injection, state snapshot) + stdlib `ThreadingHTTPServer` implementing the frozen contract |
| `events.py` | 196 | bounded-queue, single-worker, fire-and-forget event emitter |
| `verify.py` | 393 | contract verification script + optional local event sink; stdlib only, runs inside the container |
| `requirements.txt` | 41 | fully pinned, including transitive dependencies |
| `Dockerfile` | 78 | two-stage `python:3.12-slim`, non-root UID 10001, `HEALTHCHECK` on `/healthz` |
| `README.md` | 178 | module documentation |
| `.dockerignore`, `.gitignore` | 7 + 5 | |

---

## 2. Versions and standard types actually used

**pandapower 3.5.6** — the current stable release (checked on PyPI, 2026-12-08).
Confirmed at runtime by `GET /model` → `"pandapower_version": "3.5.6"`.
Python 3.12 (`python:3.12-slim` in the image; 3.12.10 in the local venv).

Pinned dependency set, resolved and verified:

```
pandapower==3.5.6  numpy==2.3.5  pandas==2.3.3  scipy==1.18.1
networkx==3.7  pandera==0.36.0  packaging==26.4  tqdm==4.70.1
colorama==0.4.6  deepdiff==9.2.1  geojson==3.3.0  typing_extensions==4.16.0
+ transitive: annotated-types, cachebox, mypy_extensions, orderly-set,
  pydantic, pydantic_core, python-dateutil, pytz, typeguard,
  typing-inspect, typing-inspection, tzdata
```

**numba is deliberately NOT installed.** Benchmarked on this model:
`numba=True` median 263.8 ms vs `numba=False` median 278.3 ms per `runpp`, with
a *worse* p90 (466 ms vs 359 ms), for ~70 MB of extra image. Warm-starting the
load flow is what actually made it fast (§5).

### Standard types (all from pandapower's own library, verified present)

| Element | Standard type | Parameters as loaded |
|---|---|---|
| Power transformers T1, T2 | `25 MVA 110/20 kV` | `sn_mva=25`, `110.0/20.0 kV`, `vk_percent=12`, `vkr_percent=0.41`, `i0_percent=0.07`, `pfe_kw=14`, `vector_group=YNd5`, `shift_degree=150`, tap on HV ±9 × 1.5 % |
| MV cable (F1, F2, F4) | `NA2XS2Y 1x240 RM/25 12/20 kV` | `r=0.122 Ω/km`, `x=0.112 Ω/km`, `c=304 nF/km`, `max_i_ka=0.421`, 240 mm² |
| MV overhead line (F3) | `48-AL1/8-ST1A 20.0` | `r=0.5939 Ω/km`, `x=0.372 Ω/km`, `c=9.5 nF/km`, `max_i_ka=0.21`, 48 mm² |

### Model summary (from `GET /model`)

```
name       : PowerShield OT -- 110/20 kV distribution substation (simulation)
model class: quasi-static (balanced steady-state load flow)
ext grid   : {"name":"GRID_110","bus":"BB_110","vn_kv":110.0,"vm_pu":1.02,
              "s_sc_max_mva":3000.0,"s_sc_min_mva":1500.0,"rx_max":0.1}
totals     : {"n_buses":7,"n_breakers":9,"n_feeders":4,"n_transformers":2,
              "installed_trafo_mva":50.0,"connected_load_mw":14.5,
              "connected_load_mvar":4.4}
breakers   : ['CB_F1','CB_F2','CB_F3','CB_F4','CB_T1','CB_T1_HV','CB_T2',
              'CB_T2_HV','CB_TIE']
feeder F1: cb=CB_F1 BB_20->BUS_F1   3.2 km NA2XS2Y 1x240 RM/25 12/20 kV max_i=0.421 kA load=4.0 MW / 1.2 Mvar
feeder F2: cb=CB_F2 BB_20->BUS_F2   5.5 km NA2XS2Y 1x240 RM/25 12/20 kV max_i=0.421 kA load=3.1 MW / 0.9 Mvar
feeder F3: cb=CB_F3 BB_20B->BUS_F3 12.0 km 48-AL1/8-ST1A 20.0           max_i=0.21 kA  load=2.4 MW / 0.8 Mvar
feeder F4: cb=CB_F4 BB_20B->BUS_F4  2.0 km NA2XS2Y 1x240 RM/25 12/20 kV max_i=0.421 kA load=5.0 MW / 1.5 Mvar
trafo  T1: 25 MVA 110/20 kV 25.0 MVA 110.0/20.0 kV vk=12.0 % breakers CB_T1_HV/CB_T1
trafo  T2: 25 MVA 110/20 kV 25.0 MVA 110.0/20.0 kV vk=12.0 % breakers CB_T2_HV/CB_T2
```

The 20 kV busbar is sectionalised: `BB_20` (fed by T1, feeders F1/F2) and
`BB_20B` (fed by T2, feeders F3/F4), joined by the bus coupler `CB_TIE`, closed
in the nominal state. A bus named literally `BB_20` exists, as the frozen
contract examples assume.

---

## 3. Verification — real captured output

Verification used `verify.py`, which drives every frozen endpoint and prints the
actual responses. **All checks passed** in both environments.

### 3.1 Nominal state (`GET /state`)

```
-- nominal state (tick=25 converged=True ts=2026-12-08T10:09:52.485Z) --
  buses:
    BB_110   vn= 110.0 kV  vm= 1.02000 pu  v=  112.200 kV  energized=True
    BB_20    vn=  20.0 kV  vm= 1.00845 pu  v=   20.169 kV  energized=True
    BB_20B   vn=  20.0 kV  vm= 1.00845 pu  v=   20.169 kV  energized=True
    BUS_F1   vn=  20.0 kV  vm= 1.00354 pu  v=   20.071 kV  energized=True
    BUS_F2   vn=  20.0 kV  vm= 1.00203 pu  v=   20.041 kV  energized=True
    BUS_F3   vn=  20.0 kV  vm= 0.95427 pu  v=   19.085 kV  energized=True
    BUS_F4   vn=  20.0 kV  vm= 1.00460 pu  v=   20.092 kV  energized=True
  feeders:
  F1  cb=CB_F1     closed=True  i=  0.11915 kA  p=   4.0168 MW  load=  4.0000 MW  v_remote= 1.0035 pu
  F2  cb=CB_F2     closed=True  i=  0.09147 kA  p=   3.1171 MW  load=  3.1000 MW  v_remote= 1.0020 pu
  F3  cb=CB_F3     closed=True  i=  0.07640 kA  p=   2.5250 MW  load=  2.4000 MW  v_remote= 0.9543 pu
  F4  cb=CB_F4     closed=True  i=  0.14938 kA  p=   5.0164 MW  load=  5.0000 MW  v_remote= 1.0046 pu
  transformers:
    T1  loading=  30.28 %  p_hv=   7.3615 MW  i_lv=  0.21808 kA
    T2  loading=  30.28 %  p_hv=   7.3614 MW  i_lv=  0.21808 kA
  incomer / coupler breakers:
    CB_T1_HV  closed=True  i=  0.03974 kA  p=   7.3615 MW
    CB_T1     closed=True  i=  0.21808 kA  p=  -7.3377 MW
    CB_T2_HV  closed=True  i=  0.03974 kA  p=   7.3614 MW
    CB_T2     closed=True  i=  0.21808 kA  p=  -7.3376 MW
    CB_TIE    closed=True  i=  0.00931 kA  p=   0.2038 MW
  faults: []
```

Sanity: 14.5 MW over two 25 MVA transformers → 30.28 % each, and the 12 km
overhead feeder F3 has the worst remote voltage (0.954 pu). `v_kv` equals
`vm_pu × vn_kv` in every row (checked numerically).

### 3.2 Short-circuit currents — IEC 60909 via `pandapower.shortcircuit.calc_sc`

```
BB_20   3ph  ikss = 11.73505 kA      (Z_source derived = 1.0824 ohm)
BB_20   2ph  ikss = 10.16285 kA      (Z_source derived = 1.2498 ohm)
BB_20   1ph  ikss =  0.03985 kA      (see limitation L5)
BB_110  3ph  ikss = 15.74592 kA      (Z_source derived = 4.4367 ohm)
BUS_F1  3ph  ikss =  8.44149 kA      (Z_source derived = 1.5047 ohm)
BUS_F3  3ph  ikss =  1.40086 kA      (12 km overhead feeder end)
```

The fall-off along the network is physically right: 15.75 kA at the 110 kV
grid connection, 11.74 kA on the 20 kV busbar behind two 12 % transformers,
8.44 kA at the end of a 3.2 km cable, and only 1.40 kA at the end of the 12 km
overhead feeder, where the line impedance dominates.

`calc_sc` honours breaker positions: with `CB_T2` open, Ik" at `BB_20` falls
from **11.736 kA to 6.2939 kA** — one transformer instead of two. Faulting an
islanded bus (`BUS_F1` with `CB_F1` open) returns `nan`, which the service maps
to `i_ka: null` plus an `sc_error` string rather than an invented number.

### 3.3 Three-phase fault on the 20 kV busbar — `POST /fault`

```json
{
  "ok": true, "bus": "BB_20", "type": "3ph", "i_ka": 11.73505,
  "duration_s": 6.0,
  "started": "2026-12-08T10:09:58.209Z", "expires": "2026-12-08T10:10:04.209Z",
  "applied_tick": 27,
  "z_fault_ohm": 0.6494, "z_source_ohm": 1.0824,
  "z_basis": "r_factor*0.6_of_source_impedance",
  "load_flow_shunt_mw": 615.9,
  "load_flow_converged": true, "load_flow_derated": false,
  "load_flow_warning": null, "sc_error": null,
  "sc_method": "IEC 60909 (pandapower.shortcircuit.calc_sc, case=max)",
  "load_flow_representation": "balanced three-phase resistive shunt"
}
```

`GET /state` two ticks later — **the fault really is in the load flow**:

```
-- during the BB_20 busbar fault (tick=30 converged=True) --
  buses:
    BB_110   vm= 1.02000 pu  v=  112.200 kV
    BB_20    vm= 0.52296 pu  v=   10.459 kV     <-- was 1.00845 / 20.169
    BB_20B   vm= 0.52332 pu  v=   10.466 kV
    BUS_F1   vm= 0.51326 pu  BUS_F2 0.51009  BUS_F3 0.38973  BUS_F4 0.51577
  feeders:
  F1  i=  0.23435 kA  p=   4.0645 MW   (was 0.11915 kA)
  F2  i=  0.18182 kA  p=   3.1669 MW   (was 0.09147 kA)
  F3  i=  0.18732 kA  p=   3.1505 MW   (was 0.07640 kA)
  F4  i=  0.29184 kA  p=   5.0624 MW   (was 0.14938 kA)
  transformers:
    T1  loading= 703.64 %  p_hv=  97.0355 MW  i_lv=  5.07776 kA   (was 30.28 % / 0.21808 kA)
    T2  loading= 703.48 %  p_hv=  97.0740 MW  i_lv=  5.07655 kA
  incomer / coupler breakers:
    CB_T1_HV  i=  0.92329 kA   CB_T1  i=  5.07776 kA
    CB_T2_HV  i=  0.92307 kA   CB_T2  i=  5.07655 kA
    CB_TIE    i=  4.62169 kA                                      (was 0.00931 kA)
  faults: [{"bus":"BB_20","type":"3ph","i_ka":11.73505,
            "started":"2026-12-08T10:09:58.209Z","expires":"2026-12-08T10:10:04.209Z",
            "z_fault_ohm":0.6494,"z_source_ohm":1.0824,
            "z_basis":"r_factor*0.6_of_source_impedance",
            "lf_converged":true,"lf_derated":false,"lf_warning":null,"sc_error":null}]

  BB_20 busbar fault, measured in /state:
    CB_T1 (transformer incomer) 0.21808 -> 5.07776 kA = x23.3
    F1 feeder current           0.11915 -> 0.23435 kA = x1.97
    BB_20 voltage               1.0085  -> 0.5230 pu
```

Every current and voltage a relay would poll moves, and in the physically
correct direction: the transformer incomers and the bus coupler carry the fault
current (×23 and ×496 respectively), the busbar voltage collapses by 48 %, and
the **healthy feeder currents roughly double** (×1.97 on F1) because the
constant-power loads draw more current at 0.51 pu.

**Cross-check that the load flow really is carrying a fault current**, computed
two independent ways from the numbers above:

```
from the fault impedance:  V_LL = 0.52296 x 20 kV = 10.459 kV
                           I    = 10.459 / (sqrt3 x 0.6494 ohm)        = 9.299 kA
                           (-> shunt draws sqrt3 x 10.459 x 9.299      = 168.5 MW)
from the measured terminal currents entering BB_20:
                           CB_T1 5.07776 + CB_TIE 4.62169
                                 - F1 0.23435 - F2 0.18182            = 9.283 kA
agreement 0.2 % (the difference is line charging current)
load-flow fault current / IEC 60909 Ik" = 9.299 / 11.73505 = 79 %
```

**One point of honesty about what a busbar fault means.** A fault *on the
busbar* is upstream of the outgoing feeders, so the feeders do not carry fault
current into it — their ×1.97 rise is a load effect, not fault current. The
×23 on `CB_T1`/`CB_T2` and the 48 % voltage dip are the real protection
signature of a busbar fault (bus differential / incomer overcurrent /
undervoltage). The signature a *feeder* overcurrent relay is built for appears
when the fault is on the feeder — §3.4.

### 3.4 Three-phase fault at the far end of feeder F1

```json
{"ok": true, "bus": "BUS_F1", "type": "3ph", "i_ka": 8.44149,
 "duration_s": 5.0, "applied_tick": 46,
 "z_fault_ohm": 0.9028, "z_source_ohm": 1.5047,
 "load_flow_shunt_mw": 443.1, "load_flow_converged": true,
 "load_flow_derated": false, "sc_error": null}
```

```
F1  cb=CB_F1  closed=True  i=  6.17823 kA  p= 143.9210 MW  load=  4.0000 MW  v_remote= 0.4636 pu
F2  cb=CB_F2  closed=True  i=  0.13366 kA  p=   3.1363 MW  load=  3.1000 MW  v_remote= 0.6914 pu

F1 feeder current 0.11915 -> 6.17823 kA = x51.9   (feeder max_i_ka = 0.421 kA)
```

**×51.9 nominal, 14.7 × the cable's rating** — an unmistakable ANSI 50/51 pickup
on the feeder breaker, with the healthy feeder F2 barely moved.

### 3.5 Trip the feeder breaker — `POST /breaker`

Request and response (fault still live on the F1 cable):

```
POST /breaker {"name":"CB_F1","closed":false,"source":"protection",
               "reason":"ANSI 50 instantaneous overcurrent, I>10xIn"}
200 {"ok": true, "name": "CB_F1", "closed": false, "applied_tick": 49}
```

```
-- after CB_F1 tripped (fault still on the F1 cable) (tick=51 converged=True) --
  buses:
    BB_110   vm= 1.02000 pu  v=  112.200 kV  energized=True
    BB_20    vm= 1.01169 pu  v=   20.234 kV  energized=True
    BB_20B   vm= 1.01168 pu  v=   20.234 kV  energized=True
    BUS_F1   vm=    null pu  v=     null kV  energized=False
  selectivity check:
    F1 current 6.17823 -> 0.00000 kA, load 0.0000 MW
    F2 still energized=True i=0.09117 kA load=3.1000 MW
    F3 still energized=True i=0.07613 kA load=2.4000 MW
    F4 still energized=True i=0.14889 kA load=5.0000 MW
```

**This is the required proof.** The faulted feeder goes to exactly zero current,
power and served load; its remote bus is reported `energized: false` with
`null` voltages (not a fabricated 0); and the 20 kV busbar *recovers* to 1.012
pu while the three healthy feeders and both transformers keep running. The load
flow stayed converged throughout. Reclosing restored F1 to 6.17823 kA (the
fault was still there) and, after the fault expired, to 0.11915 kA.

### 3.6 Topology changes under a live fault (robustness)

| Step | `converged` | `BB_20` | `BB_20B` | `CB_T1` i | `CB_T2` i | fault R |
|---|---|---|---|---|---|---|
| nominal | True | 1.0085 | 1.0085 | 0.2181 | 0.2181 | — |
| 3ph fault on `BB_20` | True | 0.5230 | 0.5233 | 5.0778 | 5.0766 | 0.649 Ω |
| + `CB_TIE` opened | True | **0.4404** | **1.0072** | 5.3735 | **0.2260** | 1.039 Ω (de-rated) |
| + `CB_T1` opened | True | null | 1.0072 | **0.0000** | 0.2260 | 1.039 Ω |
| both `CB_T1`+`CB_T2` open | True | null | null | 0.0000 | 0.0000 | — |
| `/reset` | True | 1.0085 | 1.0085 | 0.2181 | 0.2181 | — |

Splitting the busbar under a live fault isolates the healthy section — `BB_20B`
jumps back to 1.0072 pu and T2 to normal load while the faulted section sinks
to 0.44 pu. The fault resistance was automatically de-rated 0.649 → 1.039 Ω
when the post-split load flow would not solve, flagged `lf_derated: true`, and
convergence was retained (`diverged_ticks: 0` over the whole stress run). With
the whole MV side de-energised, the load flow still converges on the 110 kV
island and `/healthz` stays `ok`.

### 3.7 Error handling (frozen contract)

```
POST /breaker {"name":"CB_NOPE",...}  -> 404 {"ok": false, "error": "unknown breaker"}
POST /breaker {"name":"CB_F1"}        -> 400 {"ok": false, "error": "'closed' must be a boolean"}
POST /fault   {"bus":"NOWHERE",...}   -> 404 {"ok": false, "error": "unknown bus",
                                              "known_buses": ["BB_110","BB_20","BB_20B",
                                              "BUS_F1","BUS_F2","BUS_F3","BUS_F4"]}
POST /fault   {"type":"llll",...}     -> 400 {"ok": false, "error": "unsupported fault type 'llll'",
                                              "supported": ["3ph","2ph","1ph"]}
GET  /nope                            -> 404 {"ok": false, "error": "not found"}
```

### 3.8 `POST /reset`

```
/reset -> 200 {"ok": true, "applied_tick": 65}

-- after /reset (tick=68 converged=True) --
    BB_20 1.00845 pu   F1 0.11915 kA   T1 30.28 %   CB_TIE closed, 0.00931 kA
  faults: []
```

Exercised from a dirty state (`CB_TIE` open **and** a 45 s fault live): all nine
breakers returned closed, the fault shunt was removed, and F1 returned to
0.11915 kA — bit-identical to the nominal value.

### 3.9 Event emission to `PS_BACKEND_URL`

Captured by a local sink. Envelope keys matched the frozen set exactly
(`ts, source_type, source_id, category, action, outcome, asset_id, severity,
detail`). Representative events, verbatim:

```
2026-12-08T10:09:58.232Z fault_start           BB_20   sev=20 {"bus": "BB_20", "type": "3ph",
  "i_ka": 11.73505, "duration_s": 6.0, "expires": "2026-12-08T10:10:04.209Z",
  "z_fault_ohm": 0.6494, "z_source_ohm": 1.0824,
  "z_basis": "r_factor*0.6_of_source_impedance", "sc_error": null,
  "replaced_existing": false, "tick": 27}

2026-12-08T10:10:09.102Z breaker_state_change  CB_F1   sev=30 {"closed": false,
  "previous_closed": true, "source": "protection",
  "reason": "ANSI 50 instantaneous overcurrent, I>10xIn", "bus": "BB_20",
  "role": "feeder", "tick": 49, "commanded_at": "2026-12-08T10:10:08.844Z"}

2026-12-08T10:10:04.631Z fault_clear           BB_20   sev=30 {"bus": "BB_20", "type": "3ph",
  "reason": "duration_elapsed", "i_ka": 11.73505,
  "started": "2026-12-08T10:09:58.209Z", "duration_s": 6.422, "tick": 40}

2026-12-08T10:10:31.418Z loadflow_state_change ps-electrical sev=20 {"converged": false, "tick": 64}
2026-12-08T10:10:31.489Z sim_reset             ps-electrical sev=25 {"tick": 65}
```

Actions emitted: `breaker_state_change`, `fault_start`, `fault_clear`,
`sim_reset`, `loadflow_state_change`.

**Backend-down behaviour, measured.** With the sink killed mid-run, the emitter
logged `"failed": 215, "dropped": 0, "last_error": "URLError: <urlopen error
timed out>"` while the simulation kept ticking normally (`converged: true`,
`diverged_ticks: 0`). Emission is a bounded `deque` drained by one daemon
thread with a 1 s timeout; the sim loop never touches the network.

---

## 4. Performance and resource use

Measured on the project laptop (Windows 11 + Docker Desktop on WSL2, 16 GB).

| Metric | Value |
|---|---|
| `runpp`, cold start (`init_va_degree="dc"`) | min 141 ms, median 218 ms |
| `runpp`, warm start (`init="results"`) | min 82 ms, **median 174 ms** |
| `runpp`, pandapower default `init="auto"` | min 232 ms, median 467 ms |
| `solve_ms` reported by `/diagnostics` in steady state | 123–168 ms |
| `POST /breaker` latency (60 samples, under load) | min 3.3, **median 14.2**, p95 59.4, max 182.5 ms |
| `GET /state` latency (60 samples, under load) | min 13.8, median 117.4, p95 182.5, max 211.0 ms |
| `GET /model` latency (30 samples, cached) | min 3.6, median 9.4, max 168.6 ms |
| `POST /fault` latency (4 buses, includes deep copy + `calc_sc` + load flow) | 396–580 ms |
| Diverged ticks over the whole verification + stress run | **0** |

Two optimisations were found by profiling and both are load-bearing:

1. **Never use `init="auto"`.** pandapower resolves it with six pandas
   `DataFrame.query()` calls per solve, which cost ~250 ms of pure overhead on
   this 7-bus model — more than the Newton-Raphson itself. Passing
   `init_vm_pu=1.02, init_va_degree="dc"` explicitly halves the solve time.
   `init_va_degree` **must** be `"dc"`: a flat 0° start does not converge
   through the 150° phase shift of the YNd transformers.
2. **Warm-start from the previous solution** when the topology has not changed
   (`init="results"`), and fall back to a cold DC start on any breaker/fault
   change. Warm-starting *across* a topology change was measured to fail
   (`LoadflowNotConverged` after a reclose), so the simulator tracks a
   `_topology_dirty` flag.

Two locks are used on purpose: the pandapower net is held for the whole solve,
but the command queue has its own lock, so a protection trip POSTed to
`/breaker` is accepted in ~14 ms instead of queueing behind a 130 ms load flow.
`GET /state` and `/healthz` read a snapshot without any lock at all.

### 4.0 Three real defects the verification caught (all fixed)

Worth recording, because they are the kind of thing a passing happy-path test
would have hidden:

1. **`POST /fault` could block for >10 s** under CPU contention. The fault
   resistance fitter called the full three-strategy solve cascade up to five
   times — up to 15 load flows, with 100-iteration non-converging attempts in
   the mix. Observed once at 11 s, which timed out the client while the
   simulation itself stayed healthy. Fixed by giving the fitter a single cheap
   solve attempt per step and lowering the fallback iteration caps; the tick
   loop's own de-rating finishes the job if the fitter gives up. `POST /fault`
   is now 396–580 ms.
2. **`POST /reset` did not drain its request body.** On a keep-alive HTTP/1.1
   connection, a client that sent a body to `/reset` would have had those bytes
   parsed as its next request. Fixed with an explicit drain; also verified that
   an over-size or unparseable `Content-Length` now closes the connection
   rather than desynchronising it. Confirmed by posting an 800-byte body to
   `/reset` and then reusing the connection for `/healthz`, `/breaker` and
   `/model` — all correct.
3. **`GET /model` took the solver lock**, so the asset-inventory consumer would
   stall behind a load flow. The description is entirely static, so it is now
   built once and cached. Median latency fell from a lock-bound ~120 ms to
   9.4 ms.

A fourth, smaller fix: `_send` now swallows any `OSError` (a Windows client
abort raised `ConnectionAbortedError` from `end_headers`, not just from
`wfile.write`), so a client that gives up mid-response no longer logs a stack
trace.

### 4.1 Container — built, run and verified

```
$ docker build -t ps-electrical:dev .
Successfully built 20ba7ba14b91
Successfully tagged ps-electrical:dev
=== size ===
ps-electrical:dev  494MB            (the venv layer alone is 248 MB)

$ docker run -d --name ps-electrical-test -p 8089:8080 ps-electrical:dev
HEALTHCHECK: healthy
$ docker exec ps-electrical-test id
uid=10001(powershield) gid=10001(powershield) groups=10001(powershield)
```

**Measured RAM: 129–131 MiB**, i.e. about a third of the 400 MB budget, and
flat across the whole run (nominal → fault → trip → reset). Three OS threads
(sim loop, event emitter, HTTP). Steady-state CPU 24–52 % of one core,
consistent with a ~177 ms solve every 500 ms.

```
$ docker stats ps-electrical-test --no-stream
MEM 128.9MiB / 7.43GiB  1.69%  CPU 25.63%  PIDS 3     (just started)
MEM 130.8MiB / 7.43GiB  1.72%  CPU 27.41%  PIDS 3     (after the full verification run)
MEM 130.9MiB / 7.43GiB  1.72%  CPU 14.38%  PIDS 3     (after the curl sequence below)
```

Re-run under a hard budget to confirm it holds:

```
$ docker run -d --name ps-el-final --memory=400m --memory-swap=400m -p 8089:8080 \
      -e PS_BACKEND_URL=http://127.0.0.1:8098/api/v1/events ps-electrical:dev
health=healthy  user=10001

$ docker exec ps-el-final python verify.py --base http://127.0.0.1:8080 --sink-port 8098
verify exit=0
PASS=50
all checks passed
MEM 130.5MiB / 400MiB 32.63%  CPU 60.24%  PIDS 3
OOMKilled=false Restarts=0
{"tick": 107, "converged": true, "tick_hz": 2.0, "solve_ms": 273.72,
 "diverged_ticks": 0, "open_breakers": [], "active_faults": [], "uptime_s": 60.5,
 "pandapower_version": "3.5.6",
 "events": {"enabled": true, "queued": 0, "sent": 18, "failed": 0, "dropped": 0,
            "last_error": null}}

# earlier run with --cpus=1.0 as well, idle steady state:
MEM 129.3MiB / 400MiB 32.32%  CPU 38.73% / 23.89% / 51.97%
solve_ms 177.4   diverged_ticks 0
```

`verify.py` run **inside the container** passed **50/50 checks** under the
400 MB cap, with no OOM kill, no restart, zero diverged ticks and all 18 events
delivered. The in-container log also shows the de-rating recovery working for
real, when the verification splits the busbar under a live fault:

```
WARNING ps.electrical load flow did not converge at tick=71 (faults=['BB_20'], open=['CB_TIE'])
WARNING ps.electrical de-rated live fault(s) after divergence -> converged=True (R now [1.039] ohm)
```

`docker stop` produced a clean shutdown:

```
2026-12-08 10:28:57,104 INFO ps.electrical signal 15 received, shutting down
2026-12-08 10:28:57,337 INFO ps.electrical stopped
```

### 4.2 Container `curl` session (raw, unedited)

```
$ curl -s http://127.0.0.1:8089/healthz
{"status": "ok", "tick": 146, "converged": true}

$ curl -s -X POST http://127.0.0.1:8089/reset
{"ok": true, "applied_tick": 148}

$ curl -s http://127.0.0.1:8089/state          # nominal, excerpted by key
{"ts": "2026-12-08T10:28:29.470Z", "tick": 152, "converged": true}
buses BB_110 {"vn_kv": 110.0, "vm_pu": 1.02, "v_kv": 112.2, "va_degree": 0.0, "energized": true, "in_service": true}
buses BB_20  {"vn_kv": 20.0, "vm_pu": 1.00845, "v_kv": 20.169, "va_degree": -151.944, "energized": true, "in_service": true}
CB_F1  {"closed": true, "bus": "BB_20", "i_ka": 0.11915, "p_mw": 4.0168, "q_mvar": 1.0917, "role": "feeder"}
CB_T1  {"closed": true, "bus": "BB_20", "i_ka": 0.21808, "p_mw": -7.3377, "q_mvar": -2.0485, "role": "transformer_lv"}
CB_TIE {"closed": true, "bus": "BB_20", "i_ka": 0.00931, "p_mw": 0.2038, "q_mvar": 0.2535, "role": "bus_coupler"}
F1     {"breaker": "CB_F1", "i_ka": 0.11915, "p_mw": 4.0168, "q_mvar": 1.0917, "load_mw": 4.0,
        "load_mvar": 1.2, "loading_percent": 28.53, "max_i_ka": 0.421, "v_pu_remote": 1.00354, "energized": true}
T1     {"loading_percent": 30.28, "p_hv_mw": 7.3615, "q_hv_mvar": 2.3337, "i_hv_ka": 0.03974,
        "i_lv_ka": 0.21808, "sn_mva": 25.0, "hv_breaker": "CB_T1_HV", "lv_breaker": "CB_T1", "in_service": true}
faults []

$ curl -s -X POST http://127.0.0.1:8089/fault -H 'content-type: application/json' \
       -d '{"bus":"BB_20","type":"3ph","duration_s":8}'
{"ok": true, "bus": "BB_20", "type": "3ph", "i_ka": 11.73505, "duration_s": 8.0,
 "started": "2026-12-08T10:28:31.454Z", "expires": "2026-12-08T10:28:39.454Z", "applied_tick": 156,
 "z_fault_ohm": 0.6494, "z_source_ohm": 1.0824, "z_basis": "r_factor*0.6_of_source_impedance",
 "load_flow_shunt_mw": 615.9, "load_flow_converged": true, "load_flow_derated": false,
 "load_flow_warning": null, "sc_error": null,
 "sc_method": "IEC 60909 (pandapower.shortcircuit.calc_sc, case=max)",
 "load_flow_representation": "balanced three-phase resistive shunt"}

$ curl -s http://127.0.0.1:8089/state          # during the fault
tick 159 converged True
BB_20  {"vn_kv": 20.0, "vm_pu": 0.52296, "v_kv": 10.4592, "va_degree": 154.286, "energized": true, "in_service": true}
CB_T1  {"closed": true, "bus": "BB_20", "i_ka": 5.07776, "p_mw": -91.9542, "q_mvar": -2.4845, "role": "transformer_lv"}
CB_TIE {"closed": true, "bus": "BB_20", "i_ka": 4.62169, "p_mw": -83.7249, "q_mvar": 0.3528, "role": "bus_coupler"}
F1     {"breaker": "CB_F1", "i_ka": 0.23435, "p_mw": 4.0645, "q_mvar": 1.2264, "load_mw": 4.0,
        "load_mvar": 1.2, "loading_percent": 55.79, "max_i_ka": 0.421, "v_pu_remote": 0.51326, "energized": true}
T1     {"loading_percent": 703.64, "p_hv_mw": 97.0355, "q_hv_mvar": 150.927, "i_hv_ka": 0.92329,
        "i_lv_ka": 5.07776, "sn_mva": 25.0, ...}
faults [{"bus": "BB_20", "type": "3ph", "i_ka": 11.73505, "started": "2026-12-08T10:28:31.454Z",
         "expires": "2026-12-08T10:28:39.454Z", "z_fault_ohm": 0.6494, "z_source_ohm": 1.0824,
         "z_basis": "r_factor*0.6_of_source_impedance", "lf_converged": true, "lf_derated": false,
         "lf_warning": null, "sc_error": null}]

$ curl -s -X POST http://127.0.0.1:8089/breaker -H 'content-type: application/json' \
       -d '{"name":"CB_F1","closed":false,"source":"protection","reason":"ANSI 51 IDMT pickup, container test"}'
{"ok": true, "name": "CB_F1", "closed": false, "applied_tick": 162}

$ curl -s http://127.0.0.1:8089/state          # CB_F1 open, fault STILL on BB_20
tick 165 converged True
BB_20  {"vn_kv": 20.0, "vm_pu": 0.53412, "v_kv": 10.6824, "va_degree": 154.616, "energized": true, "in_service": true}
BUS_F1 {"vn_kv": 20.0, "vm_pu": null, "v_kv": null, "va_degree": null, "energized": false, "in_service": true}
 F1 {"breaker": "CB_F1", "i_ka": 0.0,     "p_mw": 0.0,    "q_mvar": 0.0,    "load_mw": 0.0, "load_mvar": 0.0,
     "loading_percent": 0.0,   "max_i_ka": 0.421, "v_pu_remote": null,    "energized": false}
 F2 {"breaker": "CB_F2", "i_ka": 0.17779, "p_mw": 3.164,  "q_mvar": 0.9002, "load_mw": 3.1, "load_mvar": 0.9,
     "loading_percent": 42.44, "max_i_ka": 0.421, "v_pu_remote": 0.52154, "energized": true}
 F3 {"breaker": "CB_F3", "i_ka": 0.17961, "p_mw": 3.0901, "q_mvar": 1.229,  "load_mw": 2.4, "load_mvar": 0.8,
     "loading_percent": 85.56, "max_i_ka": 0.21,  "v_pu_remote": 0.40644, "energized": true}
 F4 {"breaker": "CB_F4", "i_ka": 0.28556, "p_mw": 5.0598, "q_mvar": 1.5333, "load_mw": 5.0, "load_mvar": 1.5,
     "loading_percent": 67.91, "max_i_ka": 0.421, "v_pu_remote": 0.52709, "energized": true}

$ curl -s -i -X POST http://127.0.0.1:8089/breaker -d '{"name":"CB_GHOST","closed":false,...}' | head -1
HTTP/1.1 404 Not Found
{"ok": false, "error": "unknown breaker"}
```

The `CB_F1`-open snapshot above is the clearest single piece of evidence in this
report: the faulted feeder is at exactly zero current, power and served load
with a `null`/de-energised remote bus, while F2, F3 and F4 stay energised and
loaded and the 20 kV busbar stays alive. (The busbar is still at 0.534 pu
because the fault on `BB_20` itself had not yet expired — tripping a feeder
does not clear a busbar fault, which is correct.)

Event-emitter resilience, in-container, with no backend listening:

```
$ curl -s http://127.0.0.1:8089/diagnostics
{"tick": 205, "converged": true, "tick_hz": 2.0, "solve_ms": 247.15, "diverged_ticks": 0,
 "active_faults": [], "open_breakers": [], "uptime_s": 110.0, "pandapower_version": "3.5.6",
 "events": {"enabled": true, "url": "http://127.0.0.1:8098/api/v1/events", "queued": 0,
            "sent": 18, "failed": 6, "dropped": 0,
            "last_error": "URLError: <urlopen error [Errno 111] Connection refused>"}}
```

---

## 5. Frozen-contract compliance

Everything in the frozen contract was implemented as specified. Nothing was
changed, renamed or reshaped. Additive fields only (listed below) — no consumer
written against the frozen shapes needs to change.

| Contract item | Status |
|---|---|
| `GET /healthz` → `{status, tick, converged}` | exactly these three keys |
| `GET /state` → `ts, tick, converged, buses, breakers, feeders, transformers, faults` | all present, correct types |
| `v_kv = vm_pu * vn_kv` | verified numerically |
| `null` for unavailable, never a fabricated number | verified (de-energised buses, islanded-bus SC, bus-coupler flow when unavailable) |
| `POST /breaker` → `{ok, name, closed, applied_tick}` | exactly these four keys |
| `POST /breaker` applies on the next tick | `applied_tick = tick + 1`, verified |
| unknown breaker → 404 `{"ok":false,"error":"unknown breaker"}` | byte-for-byte |
| `POST /fault` uses `pandapower.shortcircuit.calc_sc` (IEC 60909) | yes, `case="max"`, on a copy with fault shunts removed |
| fault also visible in the running load flow | yes — §3.3/§3.4, large measured current and voltage changes |
| fault auto-clears after `duration_s` | verified, with a `fault_clear` event |
| `POST /fault` responds with the computed `i_ka` | yes, `ikss_ka` |
| `POST /reset` | verified from a dirty state |
| `GET /model` static description | buses, breakers, feeders, ratings, line lengths, std types, ext-grid data, totals |
| event envelope to `PS_BACKEND_URL` | exact key set, verified by capture |
| fire-and-forget, never blocks or crashes the sim loop | verified with the sink down |
| run loop at `PS_TICK_HZ` (default 2.0) | yes |
| non-convergence handled gracefully, `converged: false` | yes; observed and recovered from in the stress run |

**Additive fields** (extra keys alongside the frozen ones — safe for consumers
that read by key):
`buses[*].va_degree`, `.energized`, `.in_service`;
`breakers[*].role`;
`feeders[*].load_mvar`, `.loading_percent`, `.max_i_ka`, `.v_pu_remote`,
`.energized`;
`transformers[*].q_hv_mvar`, `.i_hv_ka`, `.i_lv_ka`, `.sn_mva`,
`.hv_breaker`, `.lv_breaker`, `.in_service`;
`faults[*].z_fault_ohm`, `.z_source_ohm`, `.z_basis`, `.lf_converged`,
`.lf_derated`, `.lf_warning`, `.sc_error`;
`POST /fault` response: `started`, `expires`, `applied_tick`, `z_*`,
`load_flow_*`, `sc_error`, `sc_method`;
plus a non-contract `GET /diagnostics` endpoint and a `GET /` index.

### Nothing in the contract could not be satisfied

Two places deserve calling out, where pandapower's behaviour does not line up
with a naive reading of the contract. Both are resolved deliberately and
visibly rather than papered over:

* The contract example shows `"breakers": {"CB_F1": {..., "i_ka": 0.12, ...}}`,
  i.e. a number for every breaker. For the **bus coupler `CB_TIE`** pandapower
  fuses a zero-impedance bus-bus switch into a single node and then cannot
  report a branch current at all. Rather than report `null` for the coupler
  forever, the coupler is given `z_ohm = 0.001` (a 0.2 V drop at 200 A,
  ~1 × 10⁻⁵ pu), which makes it a real branch that `res_switch` reports. The
  coupler therefore *does* carry a current (0.00931 kA nominal, 4.62169 kA
  during a busbar fault). Measured side effect on the rest of the model:
  `BB_20` 1.0084485 pu with the impedance vs 1.0084478 pu for its peer, and
  Ik" at `BB_20` 11.7350 kA vs 11.7364 kA — i.e. the fifth significant figure.
  If the impedance were removed, `CB_TIE.i_ka` would become `null`.
* A fault requested on the **slack bus `BB_110`** returns the correct IEC 60909
  current (15.74592 kA) but moves nothing in the load flow, because
  pandapower's `ext_grid` is an ideal voltage source for the load flow (its
  `s_sc_max_mva` is consumed only by `calc_sc`). Rather than let a caller read
  the flat `/state` as "no effect", the response carries an explicit
  `load_flow_warning` saying so and pointing at the 20 kV buses. This is a
  model limitation, not a contract deviation — see L4.

---

## 6. Honest limitations

### What this model represents well

* Steady-state and slowly-varying balanced three-phase voltages, currents,
  powers, transformer loading and feeder loading at any breaker configuration.
* Breaker switching with correct connectivity consequences: isolation,
  de-energisation, busbar splitting, parallel-transformer load sharing.
* IEC 60909 initial symmetrical short-circuit current `Ik"` at any bus, for
  3ph and 2ph, correctly dependent on the breaker configuration.
* A large, clearly visible current and voltage disturbance in `/state` during a
  fault, which is what a polling protection relay needs.

### What it cannot represent — and why

**L1 — Quasi-static, not EMT.** There is no time domain inside a tick. No DC
offset, no asymmetrical peak current (`ip`), no decaying AC component, no
travelling waves, no inrush, no motor contribution, no CT/VT saturation, no arc
model, no breaker arcing or opening time. A breaker "opens" instantaneously at
a tick boundary. Protection timing resolution is bounded by `PS_TICK_HZ`
(500 ms at the default 2 Hz), so **this module cannot be used to claim
sub-cycle or sub-4 ms protection behaviour** — consistent with the architecture
document's honesty guardrails.

**L2 — The load-flow fault is a resistive shunt, not a bolted short.** A true
zero-impedance fault has no load-flow solution with constant-power loads; this
was tested and all four pandapower algorithms (Newton-Raphson, Iwamoto,
Gauss-Seidel, backward-forward sweep) fail. `PS_FAULT_R_FACTOR=0.6` is the most
severe value measured to converge, and it yields **79 % of `Ik"`** in the load
flow with a 48 % voltage dip. **The `i_ka` reported by `/fault` and in
`/state.faults[]` is the true IEC 60909 `Ik"` and is never affected by this
de-rating**, but the currents visible in `/state` during a fault are those of a
low-impedance fault, not a bolted one. When the resistance has to be backed off
further to keep the solution, `lf_derated: true` says so.

**L3 — Balanced positive-sequence load flow only.** `2ph` and `1ph` faults get
a correct sequence-domain `Ik"` from `calc_sc`, but their load-flow
representation is the same *balanced* three-phase shunt. The per-phase
asymmetry of an unbalanced fault is not represented in `/state` at all. The
`/fault` response says so in `load_flow_representation`.

**L4 — A fault on the slack bus is invisible in the load flow.** See §5. If a
110 kV-side fault ever needs to be visible in `/state`, the fix is to move the
`ext_grid` onto its own bus and insert an explicit grid-equivalent impedance to
`BB_110`. That was not done here because the directive specified a finite
`s_sc_max_mva`/`rx_max` on the external grid, which is what produces the
realistic 15.75 kA.

**L5 — 1ph faults at 20 kV give only ~0.04 kA, by design.** The `25 MVA
110/20 kV` standard type has a delta LV winding and no MV earthing transformer
or Petersen coil is modelled, so the 20 kV system has no zero-sequence source.
`0.03985 kA` is the correct capacitive earth current for that arrangement, not
a bug — but anyone wanting realistic MV earth-fault protection must add an
explicit earthing device to the model first. Related: pandapower rejects the
standard type's own `vector_group` value `"YNd5"`
(*"please specify vector group without phase shift number"*), so the model
restates it as `"YNd"` and keeps the 150° shift in `shift_degree`.

**L6 — Zero-sequence data is an engineering estimate.** pandapower's standard
types carry no zero-sequence parameters, so the model supplies
`r0 = 3·r`, `x0 = 3·x`, `c0 = 1.0·c` (cables) / `0.6·c` (overhead),
`vk0 = vk`, `mag0_percent = 100`, `si0_hv_partial = 0.9`, grid
`x0/x = 1.0`, `r0/x0 = 0.1`. These are textbook values, not measured asset
data, and they are published in `GET /model.zero_sequence_assumptions`. They
affect `1ph`/`2ph` results only; `3ph` uses positive-sequence data alone.

**L7 — Constant-power loads.** Loads are plain `p_mw`/`q_mvar` with no ZIP
voltage dependence, so during a deep voltage dip they demand more current than
real load would. This is why healthy feeder currents nearly double during a
busbar fault. ZIP loads (`const_z_percent`) were tested and did **not** improve
convergence at lower fault resistances, so the simpler, standard model was
kept. A future revision could add ZIP coefficients for more realistic dip
behaviour.

**L8 — No tap changer control, no generation, no capacitor banks, no load
profile.** Transformer taps stay at neutral; there is no OLTC regulation, no
distributed generation, no reactive compensation and no time-varying load. The
state only changes in response to commands, faults and `/reset`. A load-profile
driver would be a reasonable next addition.

**L9 — The model is synthetic.** Topology, lengths and loads were chosen to be
representative of a European 110/20 kV distribution substation. They are not
taken from any real installation and no real installation was examined.

**L10 — `/state` latency is tens to low hundreds of milliseconds.** A polling
relay sees a snapshot that is up to one tick (500 ms at 2 Hz) old, plus a
median 117 ms response time under load. Raising `PS_TICK_HZ` above ~5 Hz is not
useful without a faster solve.

---

## 7. Interfaces the sibling modules can rely on

* **Protection module:** poll `GET /state` for `buses[*].vm_pu`,
  `feeders[*].i_ka`, `breakers[*].i_ka` and `transformers[*].loading_percent`;
  trip with `POST /breaker` using `source: "protection"`. The trip path is
  lock-free of the solver (median 14 ms). `/state` carries no protection state
  and this module has no protection logic — the two loops are independent, as
  §C.2 requires.
* **Asset inventory:** `GET /model` is the authoritative static description —
  nine named breakers with roles and buses, four feeders with std types,
  lengths and ratings, two transformers with nameplate data, the external-grid
  short-circuit level, and the totals block.
* **Backend / SIEM:** events arrive at `PS_BACKEND_URL` in the frozen envelope.
  `asset_id` is the breaker or bus name, matching the names in `GET /model`.
* **Config surface:** every knob is an environment variable with a safe
  default; no secrets anywhere in the source or the image.
