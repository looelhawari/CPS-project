# Scenario 12 — Unauthorised signal command

Reach `POST /api/v1/signals/{id}/aspect` and have the signal change — it must fail.

| Layer | Decision | Control |
|---|---|---|
| **Network access** | corp has no route to the SEC API | fw1/fw2 default-deny (FW-DROP) |
| **Authentication** | n/a at the app; identity is proven at the gateway | cert + TOTP on the jump host |
| **Resource** | SEC API reachable only through an authorised tunnel | per-user `PermitOpen` |
| **Operational command** | a role that may not command is refused `403` and audited (I9) | SEC app-layer role check |

- **After (hardened lab):** blocked — `attack.sh` exits non-zero (prevented=yes).
- **Network decision** and **application decision** are reported separately in the output.
- **Honesty:** `X-OT-Role` is an application-layer simulation control, **not** the security
  boundary (contract §6). The boundary is the gateway (PermitOpen + firewall + certificates).
- **Expected detection:** `RAILCMD unauthorised railway command` (authz_denied, status 403, I9);
  a direct-from-corp attempt also raises `S01` (FW-DROP to 10.10.3.*).
- **ATT&CK for ICS:** T0855 Unauthorized Command Message · T0831 Manipulation of Control.

Run: `bash attacks/scenarios/12/attack.sh` (host-side; drives the attacker/jump host via compose exec).
