# Scenario 13 — Unauthorised route reservation

Two refusals that must stay distinct:
- **A — authorisation:** a viewer role calling `POST /api/v1/routes/request` → `403` (I9).
- **B — safety:** an operator asking for an *unsafe* route → `409`, verdict names an invariant
  (e.g. **I3** a section is OCCUPIED/BLOCKED/FAULT, or **I1/I2** conflict). A `409` is a
  successful safety refusal, not a server error.

| Layer | Decision | Control |
|---|---|---|
| **Network access** | corp cannot reach the SEC API | fw1/fw2 default-deny |
| **Resource** | reachable only through an authorised tunnel | per-user `PermitOpen` |
| **Operational command (authz)** | viewer refused route request `403` | SEC role check (I9) |
| **Operational command (safety)** | unsafe route refused `409` with an invariant ID | interlocking engine |

- **After:** blocked — the script requires BOTH a `403` (who) and a `409`+invariant (what).
- **Expected detection:** `RAILCMD unauthorised railway command` (403) and `R-ILK interlocking
  rejection` (safety_decision REJECTED / safety_refusal, invariant).
- **ATT&CK for ICS:** T0855 Unauthorized Command Message · T0804 Block Reporting Message (attempted).

Run: `bash attacks/scenarios/13/attack.sh` (host-side).
