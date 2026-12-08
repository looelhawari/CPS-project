# ADR-000 — Phase 2 approved decisions

**Date:** 2026-12-08
**Status:** Accepted (project owner approved all eight open items in `PHASE0_AUDIT_AND_ARCHITECTURE.md` §F)
**Supersedes:** nothing

## Context

`PHASE0_AUDIT_AND_ARCHITECTURE.md` presented the Phase 0 audit and the Phase 1 architecture
proposal for PowerShield OT, and listed eight decisions requiring project-owner input before
implementation could start. The owner approved the architecture and chose the recommended
option for each item. This ADR records those decisions so later phases do not re-litigate them.

## Decisions

| # | Decision | Consequence |
|---|---|---|
| 1 | **Vertical slice first.** Build one thin end-to-end path (one bay → one process-aware detection → one correlated incident → one Tier-1 playbook → one dashboard view) before scaling to the full module set. | Phases 3–8 are executed *narrow and deep* for one bay, then widened. Each phase gate applies to the slice. |
| 2 | **Scoped substation.** One substation, ≤10 IEDs, 1–2 real SV streams or SV synthesized from phasors. Strict deployment-profile gating. | Continuous footprint targeted at 9–12 GB. Zeek/Suricata/ML-training/attack-range/Kibana are on-demand only. The scope limit is stated in all reporting. |
| 3 | **libIEC61850 (GPLv3) accepted — internal research use only.** PowerShield is not distributed as a product. | If distribution is ever considered, the GPLv3 obligation must be revisited or a commercial licence obtained. Recorded as a standing constraint, not a solved problem. |
| 4 | **Keep ELK 8.14.3.** | No second search engine is introduced. All reporting describes ELK as **source-available (ELv2/SSPL)**, never as "open source". Upgrading to 8.16+ (AGPL) or migrating to OpenSearch stays available as a later, isolated change. |
| 5 | **Fix all three security-debt items during the rebuild.** (a) `fwpanel`'s read-write `/var/run/docker.sock` mount → a scoped firewall-control API; (b) the `--privileged --net=host` host-firewall one-shot → declarative, least-privilege; (c) the host-side Windows/Git-Bash attack console → behind the backend API. | These are tracked as Phase 5 / Phase 9 work items and must be closed before the Phase 10 release checklist passes. |
| 6 | **Keep Modbus/TCP on exactly one legacy IED.** | Preserves the existing, evidence-backed Modbus attack scenarios and firewall drop evidence, and models a realistic mixed-vendor substation. IEC 61850 remains the primary protocol; Modbus must not become a second first-class path. |
| 7 | **Three concurrent agents maximum.** | Overrides the directive's suggestion of six. Applies to all implementation phases. |
| 8 | **Sequence for value: a thin end-to-end slice through phases 3 → 4 → 6 → 7 → 8.** | Phase 5 (network/zero-trust) largely reuses the existing, already-working spine, so it is enhanced in place rather than rebuilt first. |

## Standing constraints carried forward

From the directive's hard constraints, these bind every later phase and are repeated here because
they shape code, not just process:

1. Simulation only — never connected to, and never scanning, real electrical infrastructure or real utility networks.
2. Electrical protection logic is **never** replaced by, or made dependent on, cybersecurity logic.
3. No unrestricted automated breaker operation; the SOAR never gets unrestricted control of the electrical simulation.
4. No secrets in source code.
5. No claim that an attack was prevented without evidence; no claim of standards compliance without validation; no fabricated results; no hidden limitations.
6. Container startup is never treated as proof of correctness.
7. Existing project capabilities are not silently deleted.
8. Clear separation is maintained between operational simulation, security monitoring, and security response.

## Wording discipline (applies to all docs, UI text and reports)

- "IEC 61850-**based** simulation / testbed" — never "conformant".
- "**Quasi-static** electrical model" — not EMT, not real-time, not protection-grade timing.
- "Passive monitoring + **custom** detection" — not a validated IDS.
- "Kubernetes-**ready**" means clean 12-factor containers, not a running cluster.
- ML metrics are reported on held-out sessions only, always including false-positive rate.
