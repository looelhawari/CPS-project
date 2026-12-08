# NIST SP 800-207 Zero-Trust Tenet Mapping (owner: M5)

We implement zero-trust **principles**; we do **not** claim a full NIST ZTA (no PDP/PEP
policy engine, no device posture). Stated honestly below.

| # | 800-207 tenet | What the gateway does | Gap |
|---|---------------|-----------------------|-----|
| 1 | All data sources & services are resources | the railway OT services (OCC, SEC, interlocking) are protected resources behind the gateway | — |
| 2 | Secure all comms regardless of location | SSH/TLS to the gateway | **partial** — legacy Modbus inside OT is cleartext |
| 3 | Per-session access | each SSH session re-authenticates (cert + TOTP) | per-session, not per-request |
| 4 | Dynamic policy (identity, attributes) | per-user `PermitOpen` (incl. engineer1-only access to the new interlocking resource), JIT windows | policy is static files, not an engine |
| 5 | Monitor & measure integrity/posture | `auditd`, `tlog`, SIEM | no host-posture/EDR check pre-access |
| 6 | Dynamic auth & authz before access | cert validity + TOTP + grant window + reaper | no continuous re-eval mid-session beyond the reaper |
| 7 | Collect data to improve posture | full telemetry → SIEM → detection tuning | — |

> **State plainly in the paper:** *"We implement zero-trust principles; we do not claim a
> full NIST ZTA (no PDP/PEP policy engine, no device posture)."*

## Railway note: two layers, honestly bounded
- The gateway (`PermitOpen` + firewall + certificates) is the zero-trust security
  boundary for *who can reach which railway resource*. Scenario 15 shows the new
  interlocking resource is reachable only by `engineer1`.
- The SEC's `X-OT-Role` least-privilege check is an **application-layer simulation
  control, not** a policy-enforcement point in the NIST sense — a client that can
  reach `plc:8080` can set any header. We do not count it as tenet-4/6 enforcement.
- The interlocking invariants (I1–I9) are an *operational-safety* layer, distinct
  from the zero-trust access decision; the two are scored separately.

## How each tenet shows up in the lab
- **Tenet 3 / 6** — GATE B: a cert expiring does not keep a session; the reaper enforces the
  window live (scenario 11). Every login re-runs cert + TOTP.
- **Tenet 4** — `sshd_config` per-user `Match`/`PermitOpen`; `ca/sign_access.sh` time-boxes.
- **Tenet 1 / 2** — segmentation (GATE A) makes OT reachable only through the gateway; the
  cleartext-Modbus gap is called out, not hidden.
- **Tenet 5 / 7** — the SIEM (TRACK C) and the 11 detection rules.
