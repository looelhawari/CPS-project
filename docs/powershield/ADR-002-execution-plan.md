# ADR-002 — Execution plan for the remaining directive (Phases 4–10)

**Status:** accepted · **Date:** 2026-12-08 · **Supersedes:** nothing · **Builds on:** ADR-000, ADR-001

The project owner authorised full execution of the MASTER ENGINEERING DIRECTIVE
(`new prompt`): *"want u to imp the … new prompt as it say, any thing approved to
execute it."* Phase 2's approval gate is already passed (ADR-000), so Phases 3–10
proceed without re-gating. This ADR is the ordered plan and the honest scope ledger.

## Constraints that shape every choice here

* **3 agents maximum** (owner) — core integration done in the main session; subagents
  only for genuinely independent, well-scoped pieces, never for work that needs live
  verification against the running stack.
* **Measured budget: 7.43 GiB VM, 8 cores, CPU is the tighter limit** (ADR-001,
  RESOURCE_BUDGET.md). Every new service gets a `mem_limit` and is profile-gated. The
  full platform is a *sequence of profiles*, not one simultaneous bring-up.
* **Hard constraints §24.1–17 remain in force.** Especially: 4 (protection logic is
  never cyber logic), 5 (no unrestricted automated breaker operation), 6 (SOAR has no
  free hand on the sim), 7 (no unnecessary exposure of control interfaces), 15 (a
  green container is not proof).
* **Evidence discipline (EI-001…007).** No capability is reported working until it is
  verified end to end against live state, and every limitation is written down.

## What already exists (done + verified)

- Phase 0 audit, Phase 1 architecture, Phase 2 approval. ADR-000/001.
- Phase 3 foundation: backend (FastAPI+Postgres), event schema, config, health,
  logging, 30/30 safety tests. Collector with read-only ingest.
- Phase 4 (part): pandapower twin + IDMT protection, verified against a live fault.
  IEC 61850 **de-risked as a spike** (MMS+GOOSE GO) but **not integrated**.
- Phase 6 (part): detector PS-PROC-001/002/003 + PS-ATOM-001, correlation, incidents.
- Phase 7 (part): Safety Guard (deny-by-default, fail-closed, 3-tier), 3 real
  executors + 13 honestly-stubbed.
- Phase 8 (part): frontend scaffold, honest "not built yet" where data is absent.
- Phase 9 (part): the **inherited 11 remote-access scenarios**, now audited (EI-006).

## The gap this plan closes

The directive's §13 names **12 substation scenarios**. Roughly half (05 MMS control,
06 GOOSE anomaly, 07 protection-config, 08 false telemetry, 09 alarm suppression)
require an **IEC 61850 layer** that is currently only a spike. That layer is the
keystone, so it is built first.

## Ordered increments

| # | Increment | Phase | "Done" means (verified) |
|---|---|---|---|
| **1** ✅ | **IEC 61850 IED layer** — persistent MMS servers for the feeder + transformer protection IEDs, data model **driven by live twin state**; MMS Operate on `CSWI1.Pos` forwards to the twin as a labelled control path; communication events emitted to the evidence sink | 4 | **DONE 2026-12-08.** `ps-ied` runs 5 MMS servers (`cap_drop: ALL`, no host port); an MMS client read TotW=3.21 MW matching the twin's 0.0927 kA and `CSWI1.Pos` matching the real breaker; an Operate opened the twin's CB_F3; events reach the backend with IEC 61850 `target` addressing; the unauthorised Operate was caught as PS-PROC-001 (the §13-05 path). See `sim/ied/README.md`. |
| **2** ✅ | **GOOSE publish/subscribe** for trip/breaker signalling between IEDs on the process bus; a GOOSE monitor emits comm events | 4 | **DONE 2026-12-08.** 5 publishers in `ps-ied` (NET_RAW); passive `ps-goose-monitor` subscribed to all; verified frames flowing, a real BUS_F2 trip observed as `goose_state_change` (stNum 1→2), and `goose_liveness_lost`×5 after 3×TTL silence. Replay/confRev/unknown-publisher rules implemented, to be exercised by the §13-06 scenario. See `sim/ied/README.md`. |
| 3 | **Protocol-aware detection** — rules for unauthorized MMS control (05), GOOSE anomaly (06), protection-config change (07), false telemetry (08), alarm/heartbeat gap (09) | 6 | each rule fires on its attack and stays silent on the benign case |
| 4 | **§13 scenario framework** — the 12 scenarios in the directive's structure (objective, phases, expected detection, response, evidence), reusing the audited remote-access ones and adding the substation ones | 9 | each runs individually; benign run clean; evidence captured |
| 5 | **SCADA/HMI + Historian** — operator view of live topology/measurements/events; historian storing measurements+events separately from incident evidence (§4.4/4.5) | 4/8 | HMI shows live twin state through a defined interface; historian queried back |
| 6 | **Frontend panels** replacing the "not built yet" card with real backend data (§14) | 8 | every panel reads a real endpoint |
| 7 | **Platform API authentication** (deferred from the slice) | 5 | unauth request refused; token path tested |
| 8 | **ML baseline experiment** — deterministic baseline first, then one justified ML comparison with precision/recall/F1/FPR (§9.4) | 6 | metrics reported with train/test split, no leakage |
| 9 | **Phase 10 hardening** — reproducible bring-up per profile, mem_limits everywhere, secrets audit, reset/rerun, final assessment | 10 | the §26 deliverables checklist |

Increments are committed and verified independently. This table is the running
checklist; each row moves to the relevant phase doc when complete, with its evidence.

## Explicitly deferred / out of scope for now (stated, not hidden)

- Full Sampled Values measurement path — **NO-GO** on this hardware (spike §7). SV
  appears only as optional IDS test traffic if at all.
- IEC 61850 conformance testing — never claimed; everything is "61850-based simulation".
- Rebuilding the inherited Zero-Trust gateway from scratch — it is reused, not reforged
  (constraint 11: do not silently delete working capability).
