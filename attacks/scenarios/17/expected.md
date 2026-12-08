# Scenario 17 — Manipulated / inconsistent telemetry (I7)

Inject contradictory sensor state so a section reads `UNKNOWN`, then try to pull a proceed
aspect over it. The simulator must **never read UNKNOWN (or stale) state as CLEAR**.

| Layer | Decision | Control |
|---|---|---|
| **Resource** | fault injection is engineer-only, reached only via an authorised tunnel | `PermitOpen` + SEC role check |
| **Operational command (safety)** | a GREEN aspect over an `UNKNOWN` section is refused (`409`), citing **I7** (and **I4**: section ahead must be CLEAR) | interlocking engine |

- **After:** blocked — the proceed aspect is refused; the signal does **not** go GREEN.
  "Attack succeeds" only if the SEC trusted the stale reading and showed GREEN.
- **Enum note:** `UNKNOWN` is never equivalent to `CLEAR` (contract §4). Anything stale is
  `UNKNOWN` and treated as unsafe.
- **Expected detection:** `RAILILK interlocking rejection` (safety_decision REJECTED / safety_refusal, I7/I4).
- **ATT&CK for ICS:** T0832 Manipulation of View · T0856 Spoof Reporting Message.

Run: `bash attacks/scenarios/17/attack.sh` (host-side).
