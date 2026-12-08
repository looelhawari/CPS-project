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
