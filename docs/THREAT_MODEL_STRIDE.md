# STRIDE Threat Model (owner: WS5)

Per-asset STRIDE for the zero-trust gateway protecting a **simulated railway OT
network**. Each top threat is paired with the control that answers it and the
scenario/evidence that exercises it. The model is anchored on the ENISA railway
risk scenarios (below) and maps the gateway controls and the interlocking
invariants I1–I9 onto them.

## 0. Motivation and the ENISA anchor (honest framing)

**ENISA, *"Railway Cybersecurity: Good Practices in Cyber Risk Management"*, Nov
2021** defines the risk scenario *"Compromising a signalling system or automatic
train control system, leading to a train accident"* (assets: signalling,
interlocking, tracks, trains, passengers), and treats disruption of railway
traffic-supervision systems as a **separate** scenario that it notes had not yet
occurred in the sector at publication. We map onto both.

Informing incidents, with their real framing (sources: ENISA 2021; WIRED for Poland
2023; EU Agency for Railways for Denmark 2022):
- **Lodz, Poland, 2008** — manipulation of a **tram** control system derailed cars
  (a paper reports 12 injured); genuinely cyber-physical, but a tram incident, **not**
  a mainline signalling/interlocking intrusion. ENISA references it for signalling /
  automatic train control compromise.
- **Denmark, 2022** — "Digital Backpack 2", a **third-party supplier** incident, halted
  Danish railway operations with no signal manipulation — a supply-chain threat.
- **Poland, 2023** — unauthorised **radio-stop** commands stopped trains. **Caveat:**
  not a demonstrated signalling/interlocking compromise; the operator said the
  radio-stop system could not affect traffic-control devices and passenger safety was
  not threatened. Shows weakly protected railway **communications**.
- **Iran, 2021** — a cyberattack disrupted railway services (ENISA transport threat
  landscape); public evidence does **not** establish a collision or derailment.

> **Honest framing (mandatory).** There are documented railway cyber incidents and
> recognised risk scenarios, but **no confirmed catastrophic train crash directly
> caused by a cyberattack has been publicly established.** This project is motivated
> by a **recognised risk scenario**, not by a claimed historical catastrophe.

No SIL/ETCS/CBTC or safety-certification claim is made anywhere.

## 1. Per-asset STRIDE

| Asset | Top STRIDE threats | Control that answers it | Evidence |
|-------|--------------------|-------------------------|----------|
| **Jump host (gateway)** | **S**poofing (stolen creds), **E**oP (local root), **R**epudiation | CA cert + TOTP (two independent factors); forward-only `nologin` accounts; per-user `PermitOpen`; `tlog` + auditd; logs shipped off-box | S2/S3/S6/S7 denials; GATE B; scenario 15 (PermitOpen) |
| **fw1 / fw2** | **T**ampering (rule bypass), **I**nfo disclosure (routing leak) | nftables default-deny; drops logged + counted; positive routing proof; only firewalls multi-homed | S1/S8/S15 drops + counters; GATE A |
| **SEC (Signalling Equipment Controller)** | **T**ampering (unsafe command), **S**poofing (forged role), **D**oS (flood) | interlocking invariants I1–I9 refuse unsafe commands (409 + invariant); every command audited (I9); body cap; `X-OT-Role` least-privilege *inside the app* (not the boundary) | S12/S13/S14/S17 verdicts; safety log |
| **Interlocking Monitoring Service (ILK)** | **S**poofing (unauthorised reader), **E**oP (reach a control service) | read-only (no POST); one additive fw2 rule + engineer1-only `PermitOpen`; corp dropped, operator1/vendor1 refused | **S15** (the sharpest authorisation test) |
| **OCC (control room)** | **S**poofing, **T**ampering (operator view) | reached only via the jump host tunnel; `/api` proxy to the SEC; UI shows operational refusals | S1 bypass blocked; S12/S16 |
| **Telemetry / track state** | **T**ampering (contradictory sensors), **I**nfo (stale read) | `UNKNOWN` never read as `CLEAR` (**I7**); comms loss → most restrictive state (**I8**) | **S17** (I7), **S18** (I8) |
| **SIEM** | **T**ampering (log edit), **D**oS (flood) | separate trust boundary; read-only ingest volumes (incl. `log_railway`); no shell / no network path from app zones | S9 shipped copy; heartbeat; `:ro` mounts |
| **CA** | **S**poofing (rogue cert), **I**nfo (key theft) | CA key in an isolated no-network container; signing gated by JIT; `revoked_keys` kill-switch | S6/S7 denied |
| **Supply chain / third party** | **T**ampering/**E**oP via a supplier (cf. Denmark 2022) | vendor access is least-privilege, time-boxed (JIT) and reaped; vendor1 cannot reach the OCC or the ILK | S7/S11/S15 |
| **Railway communications** | **S**poofing/**D**oS of comms (cf. Poland 2023) | comms loss drives the restrictive state (**I8**); a silent source raises the SIEM heartbeat | **S18** |

## 2. Invariants mapped to the ENISA signalling-compromise scenario

| ENISA concern | Our invariant(s) | Scenario |
|---|---|---|
| Unsafe route set over an occupied/conflicting path | I1, I2, I3 | S13 |
| Signal cleared without the route locked / path clear | I4 | (I4 on S12/S17) |
| A switch thrown under a train or a locked route | I5 | S14 |
| Stale/contradictory state trusted as safe | I7 | S17 |
| Loss of communication handled unsafely | I8 | S18 |
| Malformed/unauthorised command obeyed or unlogged | I9 | S12, S13, S14, S16 |

## 3. Trust boundaries
1. **corp → DMZ** (fw1): only `:22` and `:8080` to named hosts.
2. **DMZ → OT** (fw2): only `jumphost→OCC:1880`, `jumphost→SEC:8080`,
   `guac→OCC:1880`, and the one added `jumphost→ILK:8080`; Modbus 502 never crosses;
   OT egress denied.
3. **app zones → monitoring**: one-way, via read-only log volumes (no network path).
4. **CA ↔ everything**: air-gapped (`network_mode: none`); public material by volume.
5. **inside the SEC**: the `X-OT-Role` application-layer check — a *simulation*
   least-privilege control, explicitly **not** a security boundary (contract §6).

## 4. Residual risks (stated honestly)
- `X-OT-Role` is forgeable by anyone who can already reach `plc:8080`; it is a
  demonstration of least privilege inside the app, not a control.
- **TOTP vs real-time phishing**: short cert windows + JIT + per-port limits bound
  the damage, not prevent relay.
- **No device posture / EDR** pre-access; no full PDP/PEP policy engine (see
  `docs/NIST_800-207_MAPPING.md`).
- Legacy Modbus would be cleartext if present; it is **absent** from the railway OT.
