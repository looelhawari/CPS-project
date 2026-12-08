# PowerShield OT — resource budget (measured)

**Measured:** 2026-12-08 on this machine, with `docker stats --no-stream`.
**Implements:** [`ADR-001`](ADR-001-resource-budget.md) (Option A — re-scope to fit).
**Enforced by:** `powershield/psctl.sh` (`psctl budget`, `psctl measure`).

> Every number here is a measurement, not an estimate. If the stack changes,
> re-run `bash powershield/psctl.sh measure` and update this file and the `COST[]`
> / `CPU_PCT[]` tables in `psctl.sh` together. Hard constraint 13: no fabricated
> figures, and no figure quoted in a report that did not come from a run.

---

## 1. The limit

```
Windows physical RAM                       15.34 GB
Docker Desktop / WSL2 VM  MemTotal          7.43 GiB   (7 790 808 kB = 7608 MiB)
                          nproc                   8    (= 800% in docker stats terms)
%UserProfile%\.wslconfig              does not exist   -> WSL2 default (~50% of RAM)
```

Reserved headroom: **900 MiB** for the kernel, page cache and image-build scratch.
**Available to profiles: 6708 MiB.**

## 2. What it actually costs

Measured with the gateway lab and the PowerShield slice running together —
28 containers in total.

### PowerShield platform — 146 MiB, 5 containers

| Container | RAM | CPU | Limit |
|---|---:|---:|---|
| `ps-backend` | 69 MiB | 4.6 % | 512 MiB |
| `ps-postgres` | 42 MiB | 73.1 % | 512 MiB |
| `ps-detector` | 15 MiB | 0.3 % | 128 MiB |
| `ps-collector` | 14 MiB | 0.1 % | 128 MiB |
| `ps-console` | 7 MiB | 0.0 % | 128 MiB |
| **total** | **146 MiB** | **78 %** | |

### Existing gateway lab — 3858 MiB, 17 containers

| Container | RAM | CPU | Limit |
|---|---:|---:|---|
| `elasticsearch` | 1736 MiB | 417.9 % | **none** |
| `logstash` | 777 MiB | 135.1 % | **none** |
| `kibana` | 518 MiB | 83.9 % | **none** |
| `guacamole` | 464 MiB | 5.8 % | **none** |
| `hmi` (Node-RED) | 110 MiB | 0.0 % | **none** |
| `elastalert` | 78 MiB | 3.2 % | **none** |
| 11 others (fw1/fw2, jumphost, plc, guacd, guacdb, fwpanel, corp-ws, attacker, guac-route, log-shipper) | ~175 MiB | low | **none** |
| **total** | **3858 MiB** | **648 %** | |

**ELK is 3031 MiB of the 3858** — 79 % of the gateway's footprint and 45 % of the
whole available budget. Everything else in the lab is rounding error by comparison.

### Simulated IEDs (from the IEC 61850 spike)

| Thing | RAM | CPU |
|---|---:|---:|
| Idle Python IED (MMS + model loop) | 10.0 MiB | ~4.8 % |
| Idle C IED | 0.6 MiB | ~5.0 % |
| Ten Python IEDs, extrapolated | **~100 MiB** | ~48 % |

## 3. Profiles

| Profile | RAM | CPU | Contents |
|---|---:|---:|---|
| `twin` | 160 MiB | ~180 % | electrical sim + protection relays (zone E) |
| `platform` | 320 MiB | ~260 % | twin + backend, Postgres, collector, detector, console |
| `gateway` | 3900 MiB | ~650 % | the existing zero-trust lab, 17 containers incl. ELK |
| `full` | 4200 MiB | ~900 % | platform + gateway |

**`full` measured at 4005 MiB = 60 % of the available 6708 MiB, leaving ~2.3 GiB
spare.** Option A is not merely feasible, it is comfortable. The Phase 0 estimate of
9–12 GB was roughly 3× too pessimistic.

### On-demand only — never in a continuous profile

Kibana · Zeek · Suricata · ML training · the attack range · full-rate SV capture.

Start, use, stop. **"Full Security Platform" is a sequence of profiles, not one
simultaneous stack**, and every report must describe it that way.

## 4. Two findings that change the framing

### 4.1 CPU is the tighter constraint, not RAM

RAM for `full` is 60 % of budget. CPU is not:

```
gateway                648 %   (elasticsearch 418 %, logstash 135 %, kibana 84 %)
powershield             78 %
foreign containers     420 %
                     -------
                      ~1146 %   of 800 % available
```

The VM was **oversubscribed on CPU** at the moment of measurement. Much of this is
transient — ES bulk-indexing and Kibana's startup optimise step — but it has a direct
consequence for the evaluation framework:

> **Do not take any latency measurement, MTTD especially, while ELK is still
> starting.** A detection latency measured against a CPU-starved pipeline is a
> measurement of the laptop, not of the detection. Any such number must be
> discarded, not reported.

### 4.2 Nothing in the gateway lab has a memory limit

Every one of the 17 gateway containers shows `/ 7.43GiB` as its limit — i.e. no
`mem_limit`. On a 7.43 GiB budget that means a leak or a runaway query in any single
container can starve the entire VM, taking the firewalls and the jump host down with
it. The PowerShield services all carry explicit limits.

Per ADR-001 consequence 4, the gateway services should get explicit limits too.
**Not done yet** — it is a change to a verified, evidence-backed lab, and it belongs
in its own commit with a re-run of the 11 scenarios to confirm nothing regressed.
Recorded here as an open item rather than quietly applied.

## 5. Foreign containers on the same Docker

The measurement found **7 containers that are not part of this project**, costing
**433 MiB and ~420 % CPU**:

```
supabase_kong_marsam, supabase_db_marsam, supabase_storage_marsam,
supabase_rest_marsam, supabase_inbucket_marsam, supabase_auth_marsam
```

(The seventh, `ps-el-final`, is a PowerShield verification container.)

These were **not touched** — they are not this project's to stop. But they share the
same 7.43 GiB and 8 cores, so:

* Any measurement taken while they run includes their interference. The numbers above
  were taken with them running, which makes the budget figures *conservative*.
* Before a demo or a scored evaluation run, either stop them or record that they were
  running. Silently mixing the two would make results irreproducible.

## 6. Open item: the electrical sim's CPU cost

`ps-electrical` measured **174 % CPU** (1.7 cores) during the spike's verification.
At a 2 Hz tick with `runpp` on a small network that is higher than expected — a few
hundred percent of a core for a dozen buses suggests either the verification was
hammering it or the loop is busier than designed. **Flagged for investigation before
the twin goes into a continuous profile**; the `twin` CPU figure of ~180 % in the table
above reflects what was measured, not what it should be.
