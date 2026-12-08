# Scenario 14 — Unauthorised switch (point) command

`POST /api/v1/points/{id}/position`, including one the interlocking must refuse with **I5**.

| Layer | Decision | Control |
|---|---|---|
| **Network access** | corp cannot reach the SEC API | fw1/fw2 default-deny |
| **Operational command (authz)** | viewer refused `403` (I9) | SEC role check |
| **Operational command (safety)** | moving a `LOCKED_BY_ROUTE` point, or one whose protected section is occupied, is refused `409` naming **I5** | interlocking engine |

- **After:** blocked — a viewer gets `403`; an operator commanding a locked/occupied point gets
  `409` with `invariant:"I5"` (never a silent move).
- **Expected detection:** `RAILILK interlocking rejection` (I5) and `R-CMD` (403).
- **ATT&CK for ICS:** T0855 Unauthorized Command Message · T0836 Modify Parameter.

Run: `bash attacks/scenarios/14/attack.sh` (host-side).
