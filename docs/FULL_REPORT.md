# Full Report — Zero-Trust Remote-Access Gateway for a Simulated Railway OT Network

A software-only lab: a zero-trust remote-access gateway that is the **only** path
from a corporate network into a **simulated railway signalling environment**, then
attacked and hardened until each attack both fails and is detected. No physical
hardware; no safety-certification claim (no SIL, ETCS or CBTC).

---

## 1. Introduction — why a railway, and the honest motivation

Remote access is the most common way into an OT network, and railway signalling is
a high-consequence cyber-physical domain. This project is anchored on **ENISA,
*"Railway Cybersecurity: Good Practices in Cyber Risk Management"*, November 2021**,
which defines the risk scenario *"Compromising a signalling system or automatic
train control system, leading to a train accident"* and names signalling,
interlocking, tracks, trains and passengers as the affected assets. The same report
treats disruption of railway traffic-supervision systems as a **separate** scenario
and notes it had not yet occurred in the sector as at publication. Our threat model
(`docs/THREAT_MODEL_STRIDE.md`) maps the gateway controls and the I1–I9 interlocking
invariants onto those ENISA scenarios.

Documented incidents that inform the motivation (described with their real,
cautious framing):

- **Lodz, Poland, 2008.** Manipulation of a **tram** control system caused tram cars
  to derail; a published cybersecurity paper reports 12 people injured. This is the
  most relevant historical case because it is genuinely cyber-*physical*: a transport
  control system was manipulated and the consequence was physical. It was a **tram**
  system incident — **not** a mainline railway signalling or interlocking network
  intrusion. ENISA references Lodz in its railway cybersecurity report when
  discussing compromise of signalling / automatic train control.
- **Denmark, 2022.** The "Digital Backpack 2" incident, involving a **third-party
  supplier**, brought Danish railway operations to a standstill (source: a European
  Union Agency for Railways presentation). It shows railways can be disrupted through
  **supplier dependencies** with no signal manipulation at all — a supply-chain entry
  in our STRIDE model.
- **Poland, 2023.** Unauthorised **radio-stop** commands stopped trains across
  several regions (source: WIRED). **Caveat:** this was **not** a demonstrated
  compromise of signalling or interlocking; the operator stated the radio-stop
  system could not affect its traffic-control devices and that passenger safety was
  not threatened. It shows the cost of weakly protected railway **communications**.
- **Iran, 2021.** A cyberattack disrupted railway services; ENISA lists it in its
  transport threat landscape. Publicly available evidence does **not** establish a
  collision or derailment.

> **Honest framing (mandatory).** There are documented railway cyber incidents and
> recognised risk scenarios, but **no confirmed catastrophic train crash directly
> caused by a cyberattack has been publicly established.** This project is motivated
> by a **recognised risk scenario**, not by a claimed historical catastrophe.

Sources cited: ENISA (2021) for the risk scenarios and the Iran listing; WIRED for
Poland 2023; the EU Agency for Railways for Denmark 2022.

---

## 2. What the system is

```
Corporate IT ──▶ fw1 ──▶ DMZ / Zero-Trust Gateway ──▶ fw2 ──▶ Railway OT
10.10.1.0/24           10.10.2.0/24 (jumphost, guac)        10.10.3.0/24 (OCC, SEC, ILK)
```

Four segmented Docker networks; only the two firewalls bridge zones; nftables
`policy drop` everywhere; no OT port published to the host; OT may never initiate
outbound; logs leave every zone only by read-only volume to a separate SIEM. The
jump host is the single enforced entry point (CA certificate **and** TOTP, never a
password; per-user `PermitOpen`; just-in-time access with a session reaper).

The protected environment is a simulated regional railway (2 lines, 4 interlocking
zones, 3 stations, 16 sections, 4 points, 13 signals, 17 routes, 6 trains). See
`docs/ARCHITECTURE.md`, `docs/NETWORK_ARCHITECTURE.md` and
`docs/RAILWAY_SIMULATION_DESIGN.md`.

### The three OT services (slots reused in place)
| Service | Addr | Role |
|---|---|---|
| OCC (`hmi`) | 10.10.3.10:1880 | Operations Control Center: static pages + `/api` proxy |
| SEC (`plc`) | 10.10.3.20:8080 | Signalling Equipment Controller: tick-based engine + REST/SSE |
| ILK (`rail-ilk`) | 10.10.3.40:8080 | Interlocking Monitoring Service: read-only safety state, engineer1 only |

---

## 3. The two-layer defence (the core idea)

Security and safety are **two independent layers**, tested and scored separately
(never merged):

1. **Cybersecurity layer (the gateway).** Segmentation + firewalls + the jump host
   decide *who can reach what*. This is the real security boundary.
2. **Operational-safety layer (the interlocking).** Even an authorised operator
   cannot command an unsafe movement: the interlocking refuses it with a named
   invariant (I1–I9) and a verdict object. See `docs/INTERLOCKING_DESIGN.md`.

> **Be explicit (contract §6):** the SEC's `X-OT-Role` check is an
> **application-layer simulation control, not the security boundary**. The boundary
> is `PermitOpen` + nftables + certificates on the gateway. We test both layers and
> report the network decision and the application decision as separate results.

### Headline scenario — "Unauthorised Railway Engineering Command"
Trains are moving. An unauthorised engineering user tries to reach a railway control
resource; the Zero-Trust gateway refuses or confines them (scenarios 15/16). A
separate command that is *permitted but unsafe* is refused by the interlocking for
violating an invariant (scenarios 13/14/17). ELK records the security event; the OCC
shows the operational refusal. This maps directly onto the ENISA signalling-compromise
scenario.

---

## 4. Red team — 18 scenarios

Scenarios 1–11 are the gateway/identity tests, re-evaluated for the railway (their
mechanics are unchanged; only the asset names they target were reworded). Scenarios
12–18 are new railway-OT tests exercising the command and safety layers. Full table,
controls and detections: `docs/ATTACK_MAP.md`; ATT&CK-for-ICS mapping:
`attacks/ATTACK_MAP.md`.

The single **additive** security change for the new ILK resource (contract §2):
- `infra/fw/fw2.nft`: one rule — `ip saddr 10.10.2.10 ip daddr 10.10.3.40 tcp dport
  8080 ct state new accept`.
- `jumphost/sshd_config`: `10.10.3.40:8080` added to **engineer1's** `PermitOpen`
  only. `operator1`, `vendor1`, `admin1` gained nothing (scenario 15 proves it).

Nothing else was weakened: `policy drop`, `FW2-DROP-EGRESS`, the final logged drops,
and the cert/TOTP/JIT/reaper controls are untouched. Modbus 502 remains absent from
fw2, so it still falls through to the logged drop.

---

## 5. Monitoring

The SEC appends `/var/log/railway/railway.jsonl`; Filebeat mounts the `log_railway`
volume **read-only** (`source_id: railway`) — the same one-way, volume-only path as
every other source. Logstash parses it into `otgw-*`; three ElastAlert2 rules score
the railway layer: `RAILILK interlocking rejection`, `RAILCMD unauthorised railway
command`, `RAILHB railway source silent`. No detection and no alert history were
invented.

---

## 6. Status: implemented / simulated / tested / limitations / future

**Implemented (real controls in the lab):** segmentation + nftables firewalls; the
jump host (cert + TOTP + per-user `PermitOpen` + JIT + reaper); read-only log
shipping to ELK + ElastAlert2; the compose wiring for the three OT services; the 18
attack scripts; the railway SIEM path.

**Simulated (modelled, not real equipment):** the railway itself (topology, trains,
signals, interlocking) and the SEC's `X-OT-Role` application-layer least-privilege
check (explicitly not the security boundary).

**Tested (this changeset):** static verification only — `bash -n` (23 scripts),
`py_compile`, `docker-compose config`, YAML parse. See `docs/TESTING_REPORT.md` for
the pasted output. The end-to-end attack/detection run is **NOT YET EXECUTED** in
this changeset (the WS1–WS4 OT service images are being delivered concurrently);
`nft -c` could not run (tool absent on the host) — fw2.nft was reviewed manually.

**Known limitations (honest):** no SIL/ETCS/CBTC and no safety certification;
`X-OT-Role` is forgeable and is not a boundary; legacy Modbus would be cleartext if
present (it is absent in the railway OT); `auditd` runs as an inotify fallback on
WSL2; no device posture/EDR and no full PDP/PEP policy engine (zero-trust
*principles*, not a full NIST ZTA — see `docs/NIST_800-207_MAPPING.md`).

**Future work:** execute the full 18-scenario run on the complete lab and paste the
two scorecards; add OCC-side visual evidence of the interlocking refusals; extend
the SIEM with a per-invariant breakdown; consider a signed, authenticated role
assertion so the application-layer control could become a second real boundary.
