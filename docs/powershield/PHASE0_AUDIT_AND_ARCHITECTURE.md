# PowerShield OT — Phase 0 Audit & Phase 1 Architecture Proposal

> **Amended 2026-12-08 after measurement.** Phase 2 was approved (see
> [ADR-000](ADR-000-approved-decisions.md)) and two spikes then measured things this
> document had estimated. Four claims below are superseded; each is corrected in
> **§G Corrections from measurement** at the end, and §G wins wherever it disagrees
> with the text above it. The original wording is left intact rather than quietly
> edited, so the estimate and the measurement can be compared.

**Status:** Phase 0 (audit) complete · Phase 1 (architecture) proposed · **awaiting owner approval at the Phase 2 gate before any implementation.**
**Scope:** software-only, Docker-Compose-first, laptop-scale (Windows 11 + WSL2, 16 GB RAM).
**Method:** static repo audit (no code changed, lab not run — Docker was down) + current technology research. Historical results are treated as historical.

> This document is the required first deliverable (sections A–F). It does **not** start implementation. Destructive migration begins only after the owner approves the architecture and the open decisions in section F.

---

## A. Executive Technical Assessment

**What exists today** is a high-quality *Zero-Trust Secure Remote Access Gateway for OT*: 17 containers across 4 Docker zones (corp / dmz / ot / mon), assembled from compose `include` fragments. It is genuinely a strong **access-control + segmentation + logging spine**, and that spine is directly reusable.

**Genuinely working and evidence-backed (reusable):**
- **Segmentation** — two nftables **default-deny** firewalls (`fw1` corp↔dmz, `fw2` dmz↔ot) with *actively logged* drops (NFLOG→ulogd→`fw.log`, per-rule counters). Modbus 502 appears in no allow rule, so it is provably dropped.
- **Zero-trust gateway** — the jump host enforces `AuthenticationMethods publickey,keyboard-interactive:pam` (**CA cert AND TOTP**, no passwords), per-user `PermitOpen` least-privilege forwarding, forward-only `nologin` accounts, `AllowAgentForwarding no` / `AllowTcpForwarding local`, fail2ban, tlog session recording.
- **Air-gapped SSH CA** (`network_mode: none`) with **JIT** access (`sign_access.sh` → time-boxed cert + `JIT-GRANT` line) and a **session reaper** (`JIT-REVOKE … reason=window_ended`).
- **SIEM** — ELK 8.14.3 + ElastAlert2 2.21.0 + **read-only** Filebeat shipping (the only app-zone→mon bridge is a read-only volume).

**Verified vs documented:** `integration/results/latest.csv` (produced at commit `a62c4b5`) shows **11/11 prevented, 11/11 detected**; computed **MTTD = 24.8 s mean** (≈12.5 s excluding the deliberate ~130 s wait in scenario 11). ~15 historical result sets across Nov 29–Dec 3 show the same pattern. These numbers were **not re-verified this session** (Docker down) and reflect the `a62c4b5` control set, unchanged since (later commits are dashboards/docs only).

**Main limitations (honest):**
1. The **OT process is a throwaway water tank** — `infra/plc` is a **pymodbus** script running `tank.st`, not a PLC (OpenPLC_v3 never built; documented in `Dockerfile.openplc`). The HMI is a Node-RED tank gauge.
2. **Detection is shallow for the new goal** — all ElastAlert rules use `alert: [debug]` (writeback only, **no response**); "detected" = a rule hit, not an incident or a SOAR action. Scenario 5 detection fires on a **decoy** socket the script itself creates; auditd falls back to inotify under WSL2.
3. **Security debt to fix regardless of target:** `fwpanel` mounts **`/var/run/docker.sock` rw** (root-equivalent); `host_fw_setup.sh` runs **`docker run --privileged --net=host`** and rewrites the host `DOCKER-USER` chain; the **Attack Range Console runs host-side** (Windows + Git Bash `pythonw`).

**Gap vs PowerShield OT:** no electrical/substation simulation, no IEC 61850 (MMS/GOOSE/SV), no protection logic, no asset inventory, no identity/policy engine (PDP/PEP), no behavioral/process-aware/ML detection, no event correlation or incident model, no SOAR, no Safety Guard, no unified frontend. The remote-access spine is ~30–40 % of PowerShield; the industrial twin, detection depth, SOAR/Safety, and the platform are net-new.

---

## B. Existing → PowerShield Mapping (reuse matrix)

| Component | Verdict | Direction |
|---|---|---|
| nftables firewalls fw1/fw2 | **KEEP + ENHANCE** | Add IEC 61850 flows (MMS 102, GOOSE/SV L2) and station-bus/process-bus zones to the rulesets |
| Jump host (cert+TOTP, PermitOpen, forward-only, tlog) | **KEEP** | The zero-trust pillar; only the forwarding targets change to substation HMIs/IEDs |
| SSH CA (air-gapped) | **KEEP** | Offline PKI with short-lived certs, reuse as-is |
| TOTP (pam_google_authenticator) | **KEEP** | Replace deterministic lab seeds with real enrollment |
| JIT (sign_access + grants + reaper) | **KEEP + ENHANCE** | Emit grant/revoke events into the new SOAR |
| Guacamole (+guacd+postgres) | **KEEP** | Browser access to substation HMIs; retire default `guacadmin` creds |
| ELK (ES/Logstash/Kibana/Filebeat) | **KEEP + ENHANCE** | Add IEC 61850 parsers + normalized schema; enable `xpack.security` later |
| ElastAlert2 rules (11) | **REFACTOR** | Engine stays; rewrite rules for the substation + hybrid detection; `alert:[debug]` → real SOAR actions |
| Node-RED water HMI | **REPLACE** | Rebuild as a substation single-line/breaker HMI (fold into the React frontend) |
| pymodbus tank "PLC" | **REPLACE** | → IEC 61850 substation simulation (pandapower + libIEC61850) |
| Modbus/TCP 502 | **REPLACE** (optional legacy KEEP) | Primary protocol → IEC 61850; Modbus only for a justified mixed-vendor IED |
| Attack console (host python) | **REFACTOR** | Re-home behind the backend API, drop Windows/Git-Bash dependency, fold into React |
| Firewall console (fwpanel, docker.sock) | **REFACTOR** | Replace docker.sock with a scoped firewall-control API/agent; fold into React |
| Launcher `OT_Gateway.exe/.bat` | **DEPRECATE** | Cross-platform compose/Make/CI orchestration instead |
| `scripts/host_fw_setup.sh` | **KEEP (REFACTOR)** | Still required; make it declarative, drop the privileged one-shot |
| 4 Docker networks | **KEEP + ENHANCE** | Add station-bus, process-bus (L2 GOOSE/SV), and a SOAR/management zone |
| Tank 0–100 % clamp ("safety") | **REPLACE** | Build a real **Safety Guard** that vetoes unsafe substation actions |

**Net-new modules:** electrical sim, IED sim, protection logic, protocol monitoring, behavioral+process-aware+ML detection, correlation/incident engine, SOAR orchestrator, Safety Guard, asset inventory, identity/policy engine, FastAPI backend, React frontend.

---

## C. Proposed Master Architecture

### C.1 Zones (segmentation)
Keep the Purdue-style zoning and extend it:

| Zone | Contents | Notes |
|---|---|---|
| **A — Enterprise IT** | corp workstation, attacker, (future IdP) | existing corp_net |
| **B — Industrial DMZ** | jump host, Guacamole, controlled data exchange | existing dmz_net |
| **C — SCADA** | SCADA master, HMI, historian | new, station-level |
| **D — Substation Automation** | bay controllers, engineering WS, automation IEDs (MMS) | **station bus** |
| **E — Protection** | protection relays/IEDs, GOOSE/SV | **process bus** (L2 multicast, `NET_RAW`/macvlan) |
| **F — Security Monitoring** | SIEM, detection, correlation, SOAR | must **not** be a path into OT |
| **G — Management plane** | scoped admin/config APIs | replaces docker.sock-based admin |

A full **network communication matrix** (src/dst zone, asset, protocol, port, direction, purpose, justification, monitoring) is a Phase 1 deliverable after approval.

### C.2 Three simulation domains (the digital twin)
- **Electrical:** `pandapower` substation model (grid source → feeder → transformer → busbar → breakers → feeders → loads), steady-state/quasi-static, IEC 60909 short-circuit for faults, `switch` = breaker. Emits V/I/P/Q/S/PF + breaker states.
- **Automation (IEDs):** `libIEC61850` IEDs (MMS reporting + control, GOOSE trip pub/sub, SV where feasible) — measurement IEDs, feeder/transformer protection relays, bay controllers. Each IED = its own container with identity/role/metadata.
- **Protection:** a **separate, deterministic Python module** (ANSI 50/51 IDMT per IEC 60255, 27/59, 52) that reads the electrical sim and trips breakers / publishes GOOSE — **independent of the cyber engine** (a hard safety property).

### C.3 Defense plane (passive, out-of-band)
- **Protocol monitoring:** mirror the L2 net → decode with `tshark`/`pyshark` + a `libIEC61850` subscriber → a **custom semantic + authorization engine** (GOOSE `stNum`/`sqNum` spoof/replay, publisher allow-listing, SV continuity, MMS control authorization). No actuation path to the process.
- **Hybrid detection:** (a) Sigma→ElastAlert2 atomic rules; (b) deterministic **behavioral baselines** (comm partners, frequency, access windows, Postgres-backed); (c) **process-aware detection** (correlate cyber events with twin state — e.g. an `Operate` to a healthy breaker with no protection pickup = suspicious); (d) **ML last** (IsolationForest/PyOD/River) as an augmentation measured against the deterministic baseline.
- **Correlation & incidents:** a **FastAPI** service + **PostgreSQL** kill-chain/ATT&CK-for-ICS state machine keyed by `(asset, correlation_id)`; collapses a multi-stage chain into one incident with a timeline and evidence.
- **SOAR + Safety Guard:** a custom **FastAPI Response Orchestrator** with **3 tiers** (Tier 1 auto cyber-only reversible actions; Tier 2 controlled; Tier 3 safety-sensitive → **human approval, never auto**) and a **non-bypassable Safety Guard** that *denies by default* any action touching breakers, protection logic, GOOSE/SV, or the process VLAN. The whole defense plane is **fail-independent**: if SIEM/detection/SOAR crash, control and protection keep running because security never sat in the control loop.
- **Platform:** one **React + TypeScript (Vite)** security-operations frontend (overview, digital twin, assets, network, identity, detection, incidents, SOAR, attack lab, analytics) on a **FastAPI + PostgreSQL** backend; real-time via SSE (one-way streams) + WebSocket (interactive). ELK remains the event lake.

### C.4 Core principle
> The defense platform **observes and protects**; it never **operates** the electrical process. Detection reads process state; response acts only on the cyber/identity plane; protection and breaker control remain an independent loop the platform cannot command.

---

## D. Technology Decisions

| Area | Recommended | Alternatives | License | Laptop/notes |
|---|---|---|---|---|
| Electrical sim | **pandapower** | OpenDSS + DSS-Python; GridLAB-D | BSD-3 | Pure-Python, IEC 60909 faults, switch=breaker. **Steady-state only** — no EMT/transients; SV synthesized from phasors |
| IEC 61850 stack | **libIEC61850** (via `pyiec61850-ng` wheels) | Beanit/IEC61850bean (Apache-2.0, **MMS-only**, JVM) | **GPLv3** or commercial | Only open stack with MMS+GOOSE+SV; GOOSE/SV = L2 multicast → `NET_RAW`/macvlan. **Simulation, not conformance.** SV is CPU-heavy → 1–2 streams/synthesize |
| Protection logic | **Custom deterministic Python** (IEC 60255 curves) | `pandapower.protection` / OpenDSS relays (as curve cross-check only) | own code | Separate pure-function process → provably independent of cyber engine. Not protection-grade/sub-4 ms |
| Protocol monitoring | **tshark/pyshark + libIEC61850 subscriber + custom semantic/authz engine** | Zeek (+ KIT GOOSE analyzer, research); Suricata (TCP/MMS flow only) | mixed FOSS | **No drop-in IEC 61850 IDS exists** — levels (c) semantic + (d) authorization are the product |
| SIEM / event lake | **KEEP ELK 8.14.3** | OpenSearch 3.x (Apache-2.0); Wazuh | **ELv2/SSPL** (source-available, not OSI) | Don't add a 2nd search engine. Upgrade 8.16+ (AGPL) or OpenSearch only if OSI-open-source must be claimed |
| Detection | **Sigma→ElastAlert2 + deterministic baselines + process-aware; ML last** | — | FOSS | ML: IsolationForest/PyOD/**River** (online). Report P/R/F1/**FPR**/latency; split by session (anti-leakage) |
| Correlation/incidents | **Custom FastAPI + PostgreSQL** state machine | ES EQL sequences | own code | Clearer/cheaper than stacked EQL for long-window cross-category chains |
| SOAR + Safety Guard | **Custom FastAPI orchestrator + non-bypassable Safety Guard** | Shuffle / StackStorm / TheHive+Cortex | own code; **Cortex AGPL** optional | TheHive 5 is now commercial — **drop it**; model cases in Postgres |
| Frontend | **React 18/19 + TS + Vite** (TanStack Query + Zustand; Recharts + Cytoscape.js + React Flow) | — | MIT | Benchmark topology lib on real graph; no mocked data presented as live |
| Backend | **FastAPI + PostgreSQL 17 + SQLAlchemy async**; SSE + WebSocket | Redis/NATS only when multi-worker | FOSS | Postgres `LISTEN/NOTIFY` for fan-out at single-node scale |

**Resource reality (16 GB):** continuous footprint ≈ **9–12 GB** with ES heap capped at 1–2 GB and strict **profile-gating**. Deployment profiles: **Core Simulation**, **Full Security Platform**, **Adversary Testing**, **ML Research**, **Demonstration**. Never run two search engines; run Zeek/Suricata/ML-training/attack-range/Kibana **on demand only**. SV capture is the heaviest item.

**Honesty guardrails (hard):** "IEC 61850-based simulation/testbed", never "conformant"; "quasi-static electrical model", not EMT/real-time; "passive monitoring + custom detection", not a validated IDS; "Kubernetes-ready" = clean 12-factor containers, not a running cluster; every ML metric on held-out sessions only.

---

## E. Implementation Roadmap (phase gates)

| Phase | Deliverable | Gate |
|---|---|---|
| **0 Audit** | this document (A–F) | ✅ done |
| **1 Architecture** | full diagram set, network matrix, ADRs, data model/ER | this proposal — detailed set after approval |
| **2 Approval** | owner reviews + decides section F | **← we are here; STOP until approved** |
| **3 Foundation** | FastAPI skeleton, Postgres, normalized event schema, config/secrets, health checks, test infra — **preserve existing controls** | services start + CI green |
| **4 Industrial twin** | pandapower model, IED sim, protection logic, IEC 61850 comms, SCADA/HMI, historian | each verified before next |
| **5 Network + Zero-Trust** | segmentation (station/process bus), identity, PKI/MFA/JIT, PDP/PEP, asset inventory | allowed+denied paths proven |
| **6 Detection + SIEM** | telemetry, normalization, protocol monitoring, rules, baselines, process-aware, correlation, incidents | benign + adversarial validation |
| **7 SOAR + Safety Guard** | playbooks, approval workflow, revocation, evidence, safety classification | **safety + resilience tests pass** |
| **8 Unified frontend** | React dashboard on real backend data | no mocked "live" data |
| **9 Adversary sim** | 12 scenarios + benign tests + metrics | evidence-backed reports |
| **10 Hardening + release** | reproducibility, secrets, no OT exposure, final assessment | release checklist |

**Evaluation framework:** three experiments — **A Baseline** (no controls), **B Protected** (segmentation+identity+detection), **C Adversarial** (12 scenarios vs protected) — reporting precision/recall/F1/FPR/MTTD/MTTR/prevention-rate/response-success/coverage/availability, raw results only.

**Strong recommendation:** build a **vertical slice first** (one substation + 1–2 IEDs + the protection loop → one process-aware detection → one correlated incident → one Tier-1 SOAR playbook → one dashboard view) to prove the end-to-end loop on 16 GB *before* scaling to the full 12-module platform. This de-risks the whole program.

---

## F. Risks & Open Decisions (need owner input before Phase 3)

1. **Build strategy — vertical slice vs full platform.** Recommend a vertical slice first (above). *Decision needed.*
2. **Scope on 16 GB.** Accept a scoped substation (5–10 IEDs, 1–2 SV streams or synthesized SV) + profile-gating? Full-rate SV from many IEDs is not feasible on this laptop. *Decision needed.*
3. **libIEC61850 is GPLv3.** Fine for an internal research/lab project; copyleft attaches only if PowerShield is ever *distributed as a product*. Confirm it stays internal, or budget for the commercial license. *Decision needed.*
4. **ELK is ELv2/SSPL (source-available, not OSI).** Keep 8.14.3 (free, fine for a lab), upgrade to 8.16+ (AGPL), or move to OpenSearch — only matters if the report must claim "open source." *Decision needed.*
5. **Security debt.** Recommend fixing the three items (docker.sock mount, privileged host-fw one-shot, host-side console) during the rebuild. *Confirm.*
6. **Modbus.** Drop entirely, or keep as a justified secondary legacy protocol for one mixed-vendor IED? *Decision needed.*
7. **Agent cap.** You set **3 agents max**; the directive suggested 6. Confirm 3 remains the cap for implementation phases.
8. **Effort expectations.** This is a multi-week build. Confirm which phases matter most for your deliverable so I can sequence for value.

**Nothing will be implemented until you approve this architecture and answer the decisions above (Phase 2 gate).**

---

## G. Corrections from measurement (2026-12-08)

Two spikes measured what sections C, D and F had estimated. Where this section
disagrees with anything above, **this section is correct**. Sources:
[`SPIKE_iec61850.md`](SPIKE_iec61850.md) and the Phase 3/4 slice in
[`PHASE3_4_SLICE.md`](PHASE3_4_SLICE.md).

### G.1 The RAM budget was wrong — and it is the only item needing a decision

> §D said: *"continuous footprint ≈ 9–12 GB"* on a 16 GB laptop.

Measured, and confirmed independently:

```
Windows physical RAM                       15.34 GB
Docker Desktop / WSL2 VM  MemTotal          7.43 GiB  (7 790 808 kB)
                          nproc                   8
%UserProfile%\.wslconfig              does not exist  -> WSL2 default (~50% of RAM)
```

**Docker gets 7.43 GiB, not 16 GB.** A 9–12 GB continuous footprint does not fit, so
the figure in §D is withdrawn. Two ways forward:

| Option | Effect | Cost |
|---|---|---|
| **A — re-scope to fit 7.43 GiB** *(recommended)* | No machine change. ELK heap capped at 1 GB, Kibana / Zeek / Suricata / ML training / attack range strictly on-demand. | The "Full Security Platform" profile becomes a sequence of profiles rather than one simultaneous stack. |
| B — raise the VM allocation | Create `%UserProfile%\.wslconfig` with `[wsl2]` `memory=11GB`. **Requires `wsl --shutdown`, which kills every running container.** | Leaves ~4 GB for Windows itself. |

Option A is recommended because the 9–12 GB estimate was pessimistic rather than
the constraint being too small. Measured so far: the PowerShield slice (5 services)
**136 MiB total**; ten simulated IEDs extrapolate to **~100 MiB**. ELK dominates
everything else. **This is an owner decision — nothing has been changed on the machine.**

### G.2 GOOSE is easier than planned, and the capability ask shrinks

> §C.1/§D said: zone E needs *"`NET_RAW`/macvlan"*, and §D hedged on whether L2
> multicast traverses a Docker bridge.

Verified: **GOOSE (ethertype 0x88B8) traverses a plain user-defined Docker bridge**,
proven three ways — subscriber decode, independent `tcpdump` hex, and in both the C
and Python implementations. SV (0x88BA) traverses it too.

* **`NET_RAW` is necessary and sufficient.** Proven by negative control: with
  `cap_drop: ALL` and no `NET_RAW`, publisher and subscriber both fail.
* **`NET_ADMIN` is not needed. `macvlan` is not needed. `--privileged` was never used.**
  Strike both from §C.1. MMS-only IEDs need nothing beyond `NET_BIND_SERVICE` (and not
  even that above port 1024).
* macvlan is additionally *undesirable*: it would put the simulated process bus on the
  same L2 segment as the WSL2 uplink, so frames could leave the laptop — which would
  breach hard constraint 1. It is kept only as a labelled, never-executed fallback.

### G.3 Process-bus containment is a topology control, not a firewall rule

Verified by negative control: a GOOSE publisher on bridge `iso_a` reached a subscriber
on `iso_a` (3/3 frames) and **not** an identical subscriber on `iso_b` (0 frames).
One Docker bridge = exactly one L2 broadcast domain.

Two consequences that must appear in the network communication matrix:

1. Station bus and process bus are isolated **for free**, with no VLANs, no macvlan and
   no nftables rules.
2. **fw1/fw2 cannot filter GOOSE or SV at all** — these frames carry no IP header, so
   `br_netfilter` and Docker's isolation chains never see them. Process-bus containment
   must therefore be claimed as a *topology* control. Any statement that the firewalls
   mediate process-bus traffic would be false.

### G.4 Sampled Values at full rate is a NO-GO — the §D fallback is now the plan

> §D hedged: *"SV is CPU-heavy → 1–2 streams/synthesize"*.

Measured on a purpose-written C publisher at 4000 Hz for 20 s:

```
achieved_rate_hz   : 3998.7   (target 4000)      <- throughput is fine
mean_lateness_us   : 3293.0   (= ~13 sample periods against a 250 us budget)
max_lateness_us    : 47229.7
frames_late_gt_1T  : 39602 (49.50%)
cost               : ~1.2 of the 8 available cores for one publisher + one subscriber
```

Half the frames miss their slot by more than a full sample period; mean jitter is two
orders of magnitude outside what a 9-2LE consumer expects. Dropping to 1 kHz still
leaves 1.6 ms mean lateness. The cause is environmental — WSL2 has no PREEMPT_RT —
and is not fixable by tuning our code.

**Decision: synthesize SV from phasors.** Real SV is permitted only as adversary/IDS
test traffic — at most one stream, on demand, at reduced rate, and always described as
*"reduced-rate SV traffic for protocol monitoring"*. **Protection logic reads the
pandapower phasor state and never an SV stream.**

### G.5 Three implementation facts that change how code gets written

1. **libIEC61850 v1.6.2.1's Python bindings are broken out of the box.** `import
   pyiec61850` dies with `undefined symbol: GoosePublisher_createRemote`, because the
   headers declare the R-GOOSE constructors unconditionally while the sources are only
   compiled with mbedtls present. A 2-line SWIG `%ignore` patch fixes it; we do not
   need R-GOOSE. Also: the upstream bindings expose **no SV symbols at all**, so any SV
   work must be C or `pyiec61850-ng`.
   *This is the clearest possible illustration of hard constraint 15: the build was
   green and the container started, and the thing was unusable. Only `import` found it.
   The IED health check is therefore "imports its bindings and completes one MMS
   transaction", not "container is up".*
2. **GOOSE is 802.1Q-tagged by default** (`vlanPriority 4`, `vlanId 0`). Capture filters
   and the monitoring decoder must accept both the tagged and bare forms.
3. **`stNum` is the application's responsibility** — `GoosePublisher_publish()` only
   increments `sqNum`. This cuts both ways: the IED simulation must increment `stNum` on
   every dataset change to be wire-correct, **and** `stNum`/`sqNum` monotonicity is
   exactly what the planned spoof/replay detector keys on. A sloppy publisher would
   manufacture false positives in our own detection evaluation.

### G.6 Toolchain facts about this machine

* **No BuildKit/buildx** — `docker build --progress=plain` fails with `unknown flag`.
  No `# syntax=` directives, no `--mount=type=cache` in any Dockerfile.
* **No Compose CLI plugin** — `docker compose` returns `unknown command`, while the
  plugin binary is present and the engine is healthy (29.4.1). Standalone
  **`docker-compose` v5.1.3** works and was used throughout.
  **This affects the existing lab**: `integration/*.sh` and the attack console all use
  `COMPOSE="docker compose"` and would fail in this state. Re-check after a full Docker
  Desktop restart before any demo.
