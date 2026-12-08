# Scenario 18 — Railway OT comms loss / monitoring failure (I8 + heartbeat)

Two properties under loss of communication:

| Layer | Decision | Control |
|---|---|---|
| **Operational (safety)** | comms loss drives the movement to its **most restrictive** state — train → `COMMUNICATION_LOST`, protecting signals → `RED`/`DARK` — never permissive | interlocking engine (**I8**) |
| **Detection (monitoring)** | if the SEC source goes silent, the SIEM flatline notices it | ElastAlert `RAILHB railway source silent` |

- **After:** blocked — the affected train is driven to `COMMUNICATION_LOST` and no signal for the
  affected movement remains GREEN. "Attack succeeds" if comms loss left a permissive state.
- **Monitoring half:** scored by `integration/run_all.sh` polling `elastalert_status` for the
  railway heartbeat rule; a silent source is detected, not assumed healthy.
- **Expected detection:** `RAILHB railway source silent` (flatline on `fields.source_id:railway`);
  `RAILILK interlocking rejection` if a permissive request is attempted during the loss.
- **ATT&CK for ICS:** T0815 Denial of View · T0826 Loss of Availability · T0881 Service Stop.

Run: `bash attacks/scenarios/18/attack.sh` (host-side).
