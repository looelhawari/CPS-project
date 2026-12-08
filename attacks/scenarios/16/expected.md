# Scenario 16 — Unauthorised engineering-workstation access

Engineer-only SEC functions (simulation control + fault injection) must be reachable only by an
engineer.

| Layer | Decision | Control |
|---|---|---|
| **Network access** | corp cannot reach the SEC control endpoints | fw1/fw2 default-deny |
| **Operational command** | a viewer/operator calling `POST /api/v1/simulation/control` → `403` (I9) | SEC role check |
| **Positive** | `engineer1` + engineer role drives the same function (2xx) | proves a real boundary, not a blanket block |

- **After:** blocked — non-engineer refused at both layers; engineer allowed.
- **Honesty:** the `X-OT-Role` separation is an application-layer simulation control; the gateway
  (`PermitOpen` + firewall + certificates) is the security boundary (contract §6).
- **Expected detection:** `RAILCMD unauthorised railway command` (authz_denied 403 on an engineer-only path).
- **ATT&CK for ICS:** T0859 Valid Accounts · T0855 Unauthorized Command Message.

Run: `bash attacks/scenarios/16/attack.sh` (host-side).
