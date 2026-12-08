# ADR-001 — Resource budget: re-scope to fit the measured 7.43 GiB

**Date:** 2026-12-08
**Status:** Accepted (project owner chose Option A)
**Amends:** [`PHASE0_AUDIT_AND_ARCHITECTURE.md`](PHASE0_AUDIT_AND_ARCHITECTURE.md) §D and §G.1
**Related:** [`ADR-000`](ADR-000-approved-decisions.md) decision 2 (scoped substation + profile gating)

## Context

The Phase 0 document estimated a continuous footprint of **9–12 GB** for the full
platform and assumed a 16 GB laptop. The IEC 61850 spike measured the actual limit,
and it was independently confirmed:

```
Windows physical RAM                       15.34 GB
Docker Desktop / WSL2 VM  MemTotal          7.43 GiB   (7 790 808 kB)
                          nproc                   8
%UserProfile%\.wslconfig              does not exist   -> WSL2 default (~50% of RAM)
```

Docker gets **7.43 GiB**, not 16 GB. The 9–12 GB figure does not fit and is withdrawn.

Two options were presented:

* **A — re-scope to fit 7.43 GiB.** No change to the machine.
* **B — raise the WSL2 allocation** via `%UserProfile%\.wslconfig` (`memory=11GB`),
  which requires `wsl --shutdown` and therefore kills every running container.

## Decision

**Option A.** Re-scope the platform to fit the measured 7.43 GiB. **No change is made
to the host configuration**, no `.wslconfig` is created, and nothing requires a WSL
shutdown.

The reasoning is that the 9–12 GB estimate was pessimistic rather than the VM being
too small. Measured evidence supports that:

| Measured | Footprint |
|---|---|
| PowerShield slice — 5 services (backend, Postgres, collector, detector, console) | **136 MiB total** |
| Idle simulated IED (Python, MMS + model loop) | 10.0 MiB RSS, ~4.8 % of one core |
| Idle simulated IED (C) | 664 KiB |
| Ten IEDs, extrapolated | **~100 MiB** |

Neither the platform nor the IED fleet is the constraint. **ELK is.** The budget
therefore has to be managed at the ELK and on-demand-tooling level, not by trimming
the simulation.

## Consequences

1. **Profile gating stops being advisory and becomes enforced.** Every service carries
   a Compose profile, and no profile combination is permitted to exceed the budget.
   See [`RESOURCE_BUDGET.md`](RESOURCE_BUDGET.md) for the measured table and the
   profile definitions.
2. **"Full Security Platform" is a sequence of profiles, not one simultaneous stack.**
   Zeek, Suricata, ML training, the attack range, full-rate SV capture and (where
   possible) Kibana run on demand and are stopped afterwards. This must be described
   that way in every report — claiming a single always-on full platform would be false.
3. **Elasticsearch heap stays capped at 1 GB** (`ES_JAVA_OPTS=-Xms1g -Xmx1g`, already
   the case) and a second search engine is never introduced, which ADR-000 decision 4
   already settled.
4. **Every service gets an explicit `mem_limit`.** Without one, a leak in any container
   can starve the whole VM, and on a 7.43 GiB budget that is the difference between a
   degraded service and a dead lab. Limits make the budget arithmetic real instead of
   aspirational.
5. **Measured, not estimated.** The budget document records `docker stats` output for
   the actual stack. Any future figure quoted in a report must come from a measurement,
   per hard constraint 13.
6. **Option B stays available and documented.** If the project later needs the full
   stack continuously — for a long adversary campaign, say — raising the WSL2 allocation
   is a one-line config change plus a restart. It is recorded here so the choice is not
   lost, but it is not taken now.

## What would reopen this

* A requirement for ELK, Zeek/Suricata, ML training and the attack range to run
  *simultaneously* for an extended period.
* Moving to a machine with a different allocation — the numbers here are specific to
  this VM and must be re-measured, not carried over.
