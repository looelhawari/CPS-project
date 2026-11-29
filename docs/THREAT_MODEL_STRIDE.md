# STRIDE Threat Model (owner: M5)

Per-asset STRIDE for the Zero-Trust OT Remote-Access Gateway. Each top threat is paired
with the control that answers it and the scenario/evidence that exercises it.

| Asset | Top STRIDE threats | Control that answers it | Evidence |
|-------|--------------------|-------------------------|----------|
| **Jump host** | **S**poofing (stolen creds), **E**oP (local root), **R**epudiation | CA cert + TOTP (two independent factors); forward-only `nologin` accounts; `tlog` + `auditd`; logs shipped off-box | S2/S3 denials; GATE B; tlog of admin1 |
| **fw1 / fw2** | **T**ampering (rule bypass), **I**nfo disclosure (routing leak) | nftables default-deny; drops logged + counted; positive routing proof (packets + counters); only firewalls multi-homed | S1/S8 drops + counters; GATE A |
| **PLC (OpenPLC)** | **T**ampering (register write), **D**oS (scan crash) | Modbus 502 never leaves OT; safe clamped set-points (0–100%); snapshot/restore | S8 FW2-DROP dpt=502; tank.st clamp |
| **HMI (Node-RED)** | **S**poofing, **E**oP (dashboard admin) | reached only via the jump host tunnel; forward-only `PermitOpen`; recorded sessions | S1 bypass blocked; PermitOpen map |
| **SIEM** | **T**ampering (log edit), **D**oS (flood) | separate trust boundary; read-only ingest volumes; no shell / no network path from app zones | S9 shipped copy; log-shipper `:ro` |
| **CA** | **S**poofing (rogue cert), **I**nfo disclosure (key theft) | CA private key in an isolated no-network container; signing gated by JIT approval; `revoked_keys` kill-switch | S6/S7 expired/outside-window denied |

## Trust boundaries
1. **corp → DMZ** (fw1): only `:22` and `:8080` to named hosts.
2. **DMZ → OT** (fw2): only `jumphost→1880/8080`, `guac→1880`; Modbus 502 never crosses; OT egress denied.
3. **app zones → monitoring**: one-way, via read-only log volumes (no network path).
4. **CA ↔ everything**: air-gapped (`network_mode: none`); public material delivered by read-only volume.

## Residual risks (stated honestly)
- Cleartext **Modbus inside OT** (legacy); mitigated by segmentation, not encryption.
- **TOTP vs real-time phishing**: short cert windows + JIT + per-port limits bound the damage, not prevent relay.
- **No device posture / EDR** pre-access; no PDP/PEP policy engine (see NIST 800-207 mapping).
