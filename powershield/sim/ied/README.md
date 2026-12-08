# PowerShield OT — simulated IEC 61850 IED (spike artifacts)

> **IEC 61850-based simulation.** Not conformance tested, never to be described
> as "IEC 61850 conformant".
>
> **Licence:** libIEC61850 is **GPLv3** (MZ Automation; commercial licence
> available). These artifacts are for **internal research use only**. Anything
> that links the library — including the SWIG Python bindings and any Python
> that imports them — inherits GPLv3 obligations on distribution.

De-risking spike for architecture section C.2 / D. Full findings and verdicts:
[`docs/powershield/SPIKE_iec61850.md`](../../../docs/powershield/SPIKE_iec61850.md).

## Contents

| Path | Purpose |
|---|---|
| `Dockerfile` | libIEC61850 **v1.6.2.1** + C examples + upstream SWIG Python bindings, Debian bookworm-slim |
| `Dockerfile.sv` | Sampled Values CPU benchmark (C only — SV is not in the upstream Python bindings) |
| `ied/ied_server.py` | Simulated IED: MMS server on TCP 102, dynamic model, MMXU/CSWI/PTOC, control handler |
| `ied/mms_client_probe.py` | MMS client: directory queries, read MX/ST, Operate a control object, verify readback |
| `ied/goose_pub.py` | GOOSE publisher (L2 multicast, ethertype 0x88B8) |
| `ied/goose_sub.py` | GOOSE subscriber — the pass/fail oracle for L2 multicast on a Docker network |
| `sv/sv_pub_4k.c` | Configurable-rate SV publisher with achieved-rate/jitter reporting |
| `docker-compose.spike-mms.yml` | MMS test topology (plain bridge) |
| `docker-compose.spike-goose-bridge.yml` | GOOSE over a user-defined bridge + tcpdump tap |
| `docker-compose.spike-goose-macvlan.yml` | GOOSE fallback #1 (macvlan) |
| `docker-compose.spike-goose-netns.yml` | GOOSE fallback #2 (shared network namespace) |

## Build

```sh
cd powershield/sim/ied
docker build -t powershield/ied:1.6.2.1 .

# optional, for the SV benchmark only
docker build --target build -t powershield/ied-build:1.6.2.1 .
docker build -f Dockerfile.sv -t powershield/ied-sv:1.6.2.1 .
```

`LIBIEC61850_TAG` is a build arg; keep it pinned to a git tag, never a branch.

## Run the proofs

This machine has the **standalone `docker-compose` v5.1.3** binary, not the
`docker compose` plugin, and the legacy builder (no buildx).

```sh
docker-compose -f docker-compose.spike-mms.yml          up --abort-on-container-exit
docker-compose -f docker-compose.spike-goose-bridge.yml up --abort-on-container-exit
```

`mms-client` and `goose-sub` exit non-zero on failure, so
`--abort-on-container-exit` plus the exit code is the whole test result.

## Capabilities

* **MMS** — no extra capabilities. `cap_drop: ALL` plus `NET_BIND_SERVICE`
  for the server to bind TCP 102; the client needs nothing.
* **GOOSE / SV** — `cap_drop: ALL` plus **`NET_RAW`** only. `NET_ADMIN` is
  *not* required (it would only be needed to reconfigure the interface), and
  `--privileged` is never used.

---

## Production station service (`ied/ied_station.py`) — Phase 4 integration

The spike above proved the leg works. `ied_station.py` is the integrated service
the running platform uses (compose service `ps-ied`). It hosts **one MMS server
per protection IED** of the simulated substation, each on its own TCP port, with
the data model **driven by live twin state**:

| IED (asset_id) | MMS IED / LD | Port | Breaker | Bus | Role |
|---|---|---|---|---|---|
| IED_F1_PROT | PSF1 / PSF1PROT | 10201 | CB_F1 | BB_20 | feeder_protection |
| IED_F2_PROT | PSF2 / PSF2PROT | 10202 | CB_F2 | BB_20 | feeder_protection |
| IED_F3_PROT | PSF3 / PSF3PROT | 10203 | CB_F3 | BB_20 | feeder_protection |
| IED_F4_PROT | PSF4 / PSF4PROT | 10204 | CB_F4 | BB_20 | feeder_protection |
| IED_T1_PROT | PST1 / PST1PROT | 10205 | CB_T1 | BB_20 | transformer_protection |

A gateway thread polls the twin `/state` and the protection `/state` every
`PS_IED_POLL_S` and updates each IED's model. An MMS **Operate** on `CSWI1.Pos`
is **forwarded** to the twin's `/breaker` (source `mms-control`); the twin remains
the single authority and the IED reflects its state back. The IED emits
`protocol`-category events (`ied_online`, `mms_control_operate`, `ied_heartbeat`,
`ied_twin_lost`) to the shared evidence volume, which the zone-F collector reads
read-only.

### Exactly what is implemented and tested (directive §4.2)

**Implemented & verified end to end** (2026-12-08, against the live twin):

- MMS association, GetServerDirectory, GetLogicalDeviceDirectory.
- Read `MMXU1.TotW/A/PhV.mag.f` (FC=MX) — values track the twin's real feeder
  current and bus voltage (e.g. 0.0927 kA → TotW 3.21 MW).
- Read `CSWI1.Pos.stVal` (FC=ST) — matches the twin's real breaker position.
- **Operate `CSWI1.Pos`** (direct-with-normal-security) → forwarded to the twin;
  verified the twin's breaker actually changed.
- `PTOC1.Str`/`PTOC1.Op` pickup/trip flags driven from the protection module.
- Events reach the backend with correct IEC 61850 addressing in `target`
  (`logical_device`/`logical_node`/`data_object`).
- An unauthorised MMS Operate (no fault, no trip) is caught by the process-aware
  detector as **PS-PROC-001** — the §13-05 detection path, demonstrated.

**Deliberate simplifications (NOT standards-complete, not conformance tested):**

- Measurements are modelled as **simple `MV` (`.mag.f`)**, not the standard WYE of
  complex `CMV` phases. Magnitudes only, no per-phase angle.
- Control model is **direct-with-normal-security** only (no SBO, no enhanced
  security, no `Oper`/`Cancel` time/test semantics beyond the test flag).
- No datasets, reports (BRCB/URCB) or GOOSE yet — GOOSE is the next increment.
- Each IED's "network location" is modelled by **port**, not a distinct IP.
- This remains an **IEC 61850-based simulation**. It is **not** conformance tested
  and must never be described as IEC 61850 conformant.
