# Interlocking Design — invariants I1–I9 and the verdict shape

> The interlocking is the **safety authority** of the simulation. It is the
> component that decides whether a requested movement is allowed, and it is the
> only component permitted to say "yes". Every command that could change a safety
> state is checked against the invariants below before it is obeyed, and every
> decision — approve or reject — is recorded in the safety log.
>
> **No safety-certification claim.** This is an educational simulation of
> interlocking *logic*. It is **not** SIL-rated, and it does not implement or
> claim ETCS, CBTC or any certified signalling product. See `network.json` meta.

## 1. Where it lives

The interlocking logic runs inside the **SEC** (Signalling Equipment Controller),
the authoritative tick-based engine in the `plc` slot (`10.10.3.20:8080`). It is
implemented in `infra/railway/sim/railsim/interlocking.py` (owner: WS1) and is
exercised through the SEC's REST API (`infra/railway/api/`, owner: WS2).

The **Interlocking Monitoring Service** (`rail-ilk`, `10.10.3.40:8080`, owner: WS2)
is a separate, **read-only** mirror: it polls the SEC inside `ot_net`, exposes the
zone lock state, the I1–I9 table and the decision log, and **accepts no POST**. It
exists so that *"can you even reach the interlocking?"* is a distinct, testable
authorisation question (attack scenario 15).

## 2. The invariants

Every rejection names the invariant that produced it. These IDs appear in the API
responses, the OCC UI, the safety log and the attack tests (contract §5).

| ID | Invariant | Enforced on |
|---|---|---|
| **I1** | Two trains may not occupy the same exclusive section at once. | train movement, route request |
| **I2** | Conflicting routes may not be reserved at once (shared exclusive section, or the same point demanded in opposing positions). | route request |
| **I3** | A route may not be set if any section on it is `OCCUPIED`, `BLOCKED` or `FAULT`. | route request |
| **I4** | A signal may not show `GREEN` unless its route is `LOCKED`, every required point is detected in position and every section ahead is `CLEAR`. | signal aspect |
| **I5** | A point may not move while `LOCKED_BY_ROUTE`, nor while its protected section is occupied. | point position |
| **I6** | A route releases only section-by-section behind the train, after the train has fully cleared each one. | route release (per tick) |
| **I7** | `UNKNOWN` or stale safety state is never read as `CLEAR`. | every read of section/point state |
| **I8** | Loss of communication drives the affected movement to its most restrictive state (signals to `RED`/`DARK`, train to `COMMUNICATION_LOST`). | comms-loss handling |
| **I9** | A malformed, unauthorised or non-existent command is rejected and audited. | API boundary (validation + role check) |

**Key enum rule (contract §4):** `UNKNOWN` is never equivalent to `CLEAR`. Anything
stale is `UNKNOWN` and is treated as unsafe (this is I7, and it is why scenario 17
cannot coax a `GREEN` out of a section whose telemetry is contradictory).

### Which layer enforces which invariant
- **I1–I6** are *signalling* decisions made by the engine when a command is
  well-formed and the caller is authorised.
- **I7** is a property of every state read, not a single command.
- **I8** is driven by the comms-loss path (train command `COMMS_LOSS`, or a
  detected silence), not by an operator asking for a restrictive state.
- **I9** is enforced at the **API boundary** (`infra/railway/api/validate.py` +
  `roles.py`): a bad body is `400`, a bad enum is `422`, an unknown asset is
  `404`, and a role that may not run the command is `403` — all audited as I9
  **before** the engine is asked anything. This keeps malformed/unauthorised
  traffic out of the safety log's request-id stream.

## 3. The verdict shape

Every validation path returns the same object (contract §5):

```json
{
  "decision": "APPROVED",
  "invariant": null,
  "reasons": ["all 3 sections clear", "PT_C1 free and detected NORMAL"],
  "checked": ["I1","I2","I3","I4","I5"],
  "ts": "2026-12-08T14:03:11Z",
  "request_id": "rq-000147"
}
```

On refusal: `"decision": "REJECTED"`, `"invariant": "I3"` (the specific invariant),
and `reasons[0]` is the specific cause, e.g. `"section T_VIA is OCCUPIED by TR1002"`.

`decision` ∈ `APPROVED | REJECTED | PENDING | LOCKED | RELEASED`.

### How a verdict reaches the wire
- A command accepted by the engine returns **`200`** with the verdict body.
- A command refused by the interlocking returns **`409`** with the **verdict object
  as the body**. A `409` is a *successful safety refusal*, not a server error.
- The SEC relay also writes a `safety_decision` audit record for **every** decision
  (approve and reject) with its `decision` and `invariant`, and a rejected command
  is additionally audited as a `safety_refusal` (status 409). The SIEM rule
  `RAILILK interlocking rejection` counts `decision=REJECTED` / `safety_refusal`.

## 4. Worked examples (map to the attack tests)

| Request | Outcome | Invariant | Test |
|---|---|---|---|
| Route over a section currently `OCCUPIED` | `409` REJECTED | I3 | S13 (refusal B) |
| Move `PT_C1` while it is `LOCKED_BY_ROUTE` | `409` REJECTED | I5 | S14 |
| `GREEN` on a signal whose section ahead reads `UNKNOWN` | `409` REJECTED | I7 (+I4) | S17 |
| `COMMS_LOSS` on a running train | train → `COMMUNICATION_LOST`, protecting signals → `RED`/`DARK` | I8 | S18 |
| `POST /routes/request` as a `viewer` | `403` ROLE_NOT_PERMITTED, audited | I9 | S13 (refusal A) |

## 5. Determinism (contract §3)
The engine is tick-based: `engine.tick()` advances exactly `TICK_MS = 500` of
simulated time; nothing reads the wall clock for a control decision, and `random`
is forbidden in the core model. Faults happen only when a scenario or an API call
injects them. This is what lets the attack tests assert exact state.
