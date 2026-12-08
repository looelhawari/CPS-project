# Attack Map — 18 scenarios, two layers, detections

Each scenario exits **non-zero when the attack is BLOCKED** (prevented) and zero
only if it genuinely succeeds against the hardened lab. Results are scored on **two
separate scorecards** — cybersecurity (gateway/network/identity) and operational
safety (interlocking invariants) — which are **never merged** (master prompt §16).
The results schema records the layers separately (master prompt §11): network
access prevented?, authentication rejected?, resource inaccessible?, operational
command rejected?, detected?, detection latency, evidence pointer.

See `attacks/scenarios/NN/{attack.sh,expected.md}`, `attacks/ATTACK_MAP.md` (ATT&CK
for ICS codes) and `integration/run_all.sh` (the grader).

## 1. Gateway / identity plane (1–11) — re-evaluated for the railway

These are gateway/auth tests with **no** water-tank coupling; their mechanics are
unchanged. Only the asset names they target were reworded (HMI→OCC, PLC→SEC). Each
remains valid because the control it exercises is the gateway, not the process.

| # | Scenario | Control (unchanged) | Detection rule |
|---|---|---|---|
| 1 | Direct corp→OT bypass (OCC/SEC) | fw1+fw2 default deny | S01 FW-DROP corp→OT |
| 2 | SSH password brute force | cert+TOTP, no passwords, fail2ban | S02 |
| 3 | TOTP replay / guess | DISALLOW_REUSE + rate limit | S03 |
| 4 | SOCKS pivot (ssh -D) | AllowTcpForwarding local + PermitOpen | S04 forward denied |
| 5 | SSH agent-forwarding hijack | AllowAgentForwarding no | S05 sshsock watch |
| 6 | Stolen key / expired cert | cert validity window | S06 cert invalid |
| 7 | Vendor outside JIT window | JIT signing within window | S07 |
| 8 | Modbus 502 from jump host (absent in railway OT) | fw2 allows only 1880/8080; 502 used nowhere | S08 FW2-DROP DPT=502 |
| 9 | Log deletion / tampering | read-only shipping + heartbeat | S09 flatline |
| 10 | Guacamole web brute force | Guacamole TOTP + lockout | S10 |
| 11 | Tunnel after JIT window | session reaper | S11 JIT-REVOKE |

## 2. Railway OT (12–18) — new, two layers reported separately

| # | Scenario | Network / identity layer | Safety (interlocking) layer | Detection |
|---|---|---|---|---|
| 12 | Unauthorised signal command | corp has no route to the SEC (FW drop); the gateway confines who can reach `:8080` | a role that may not command is refused `403`/I9 (app-layer) | RAILCMD (authz_denied 403); S01 for a direct corp attempt |
| 13 | Unauthorised route reservation | — | **two distinct refusals**: `403`/I9 (who) **and** `409`+invariant (what, e.g. I3) | RAILCMD (403) + RAILILK (REJECTED) |
| 14 | Unauthorised switch command | — | viewer `403`/I9; operator moving a locked/occupied point `409` **I5** | RAILILK (I5, safety_refusal) + RAILCMD (403) |
| 15 | Access to the Interlocking Service | corp dropped at fw2; operator1/vendor1 refused by `PermitOpen`; **engineer1 allowed** | — | S01 FW2-DROP (corp→.40) + S04 forward denied |
| 16 | Unauthorised engineering-workstation access | corp dropped at the FW | non-engineer `403`/I9 on an engineer-only function; engineer1 allowed | RAILCMD (authz_denied 403) |
| 17 | Manipulated / inconsistent telemetry | — | `UNKNOWN`/stale state never read as `CLEAR`; proceed aspect refused **I7** (+I4) | RAILILK (REJECTED, I7/I4) |
| 18 | Railway comms loss / monitoring failure | — | comms loss drives the movement to its most restrictive state **I8** | RAILHB railway source silent (flatline) |

**Honesty:** the `X-OT-Role` application-layer check (the "who may command" refusals
above) is a **simulation control, not the security boundary** (contract §6). The
real boundary is the gateway: `PermitOpen` + nftables `policy drop` + SSH
certificates. Scenarios 12/15/16 report the network decision and the application
decision as **separate lines** so the difference is explicit.

## 3. The headline — "Unauthorised Railway Engineering Command"

The end-to-end two-layer story (used in the demo): trains are moving; an
unauthorised engineering user attempts to reach a railway control resource; the
Zero-Trust gateway **refuses or confines** them (scenarios 15/16); a separate
command that is *permitted but unsafe* is **refused by the interlocking** for
violating an invariant (scenarios 13/14/17); ELK records the security event while
the OCC shows the operational refusal. This maps directly onto the ENISA risk
scenario anchored in `docs/THREAT_MODEL_STRIDE.md`.

## 4. SIEM rules for the railway layer
- `monitoring/elk/elastalert/rules/12-ilk-rejection.yaml` — `RAILILK interlocking
  rejection`: `type:safety_decision AND decision:REJECTED`, or `type:safety_refusal`.
- `monitoring/elk/elastalert/rules/13-unauth-rail-command.yaml` — `RAILCMD
  unauthorised railway command`: `type:authz_denied AND status:403`.
- `monitoring/elk/elastalert/rules/14-railway-heartbeat.yaml` — `RAILHB railway
  source silent`: flatline on `fields.source_id:railway`.

Ingest path: the SEC appends `/var/log/railway/railway.jsonl`; Filebeat mounts the
`log_railway` volume **read-only** (`source_id: railway`); Logstash parses it into
`otgw-*`; ElastAlert2 scores it. No detection and no alert history were invented.
