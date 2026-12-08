# Standards Traceability Matrix (owner: M5)

Control → standard reference → test evidence. **IEC 62443 and NERC CIP are licensed texts —
verify every SR/clause number against the official document before the paper. Claim
alignment with evidence, not mandated compliance.**

| Implemented control | Standard reference (verify clause) | Test evidence |
|---------------------|-------------------------------------|---------------|
| Cert + TOTP MFA | IEC 62443-3-3 **SR 1.1 / 1.2** (IA&C); NERC **CIP-005 R2** (interactive remote access + MFA) | S2/S3 denials in `auth.log`; GATE B |
| Network segmentation | IEC 62443-3-3 **SR 5.1** (network segmentation); CIP-005 **R1** (ESP) | S1/S8 fw drops + counters + pcap; GATE A |
| Least-privilege forwarding | IEC 62443-3-3 **SR 2.1** (authorization enforcement) | S4 refused local port forward |
| Encrypted remote access | IEC 62443-3-3 **SR 4.1 / 4.3**; CIP-005 **R2** (encryption) | pcap showing SSH/TLS only |
| Remote-access monitoring | IEC 62443-3-3 **SR 6.1 / 6.2**; CIP-005 **R1/R2** logging | SIEM alerts; `tlog` recordings |
| Time-bound access | IEC 62443-3-3 **SR 2.1** | S7/S11 JIT + reaper logs |
| Audit log protection | IEC 62443-3-3 **SR 3.9 / 6.1**; CIP-007 **R4** | S9 shipped copy + heartbeat |
| Session integrity / revocation | IEC 62443-3-3 **SR 2.5**; NIST 800-207 tenet 6 | S11 `JIT-REVOKE … window_ended` |
| Least-privilege access to a new OT resource (interlocking) | IEC 62443-3-3 **SR 2.1** (authorization enforcement) | S15 (fw2 rule + engineer1-only `PermitOpen`; operator1/vendor1 refused) |
| Interlocking safety invariants (unsafe command refused) | IEC 62443-3-3 **SR 3.1 / 3.2** (comms & software integrity — *alignment, not compliance*); ENISA 2021 signalling-compromise scenario | S13/S14/S17 verdicts (409 + invariant I1–I8); safety log |
| Command authorisation + audit at the OT app | IEC 62443-3-3 **SR 2.1 / 6.1**; NIST 800-207 tenet 3 | S12/S16 (403/I9, `RAILCMD` rule); `railway.jsonl` |
| Safe failure on comms loss | ENISA 2021 "loss / manipulation" scenario; IEC 62443-3-3 **SR 7.x** (resource availability — *alignment*) | S18 (I8 restrictive state; `RAILHB` heartbeat) |

## Evidence index
- **GATE A** (`infra/gate_a.sh`) — segmentation + positive routing proof.
- **GATE B** (`jumphost/gate_b.sh`) — cert+TOTP, failure cases, reaper.
- **GATE C** (`integration/run_all.sh` → `results.csv`) — prevention + detection per scenario.
- Per-scenario `attacks/scenarios/NN/expected.md` + `ATTACK_MAP.md` (ATT&CK for ICS).
- `docs/STATUS.md` — the acceptance run recorded with the commit hash.
- `docs/INTERLOCKING_DESIGN.md` — invariants I1–I9 and the verdict shape.
- `docs/ATTACK_MAP.md` — the 18 scenarios and their detections (two layers).
- `docs/TESTING_REPORT.md` — real static-verification output vs. not-yet-executed items.
- `integration/results/<tag>/scorecard_cyber.csv` + `scorecard_safety.csv` — the two
  separate scorecards (security and operational safety are never merged).

> **Honesty:** IEC 62443 / NERC CIP numbers are *alignment claims with evidence*, not
> certification. The interlocking is an educational simulation — **no SIL/ETCS/CBTC**.
