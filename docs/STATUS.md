# STATUS — build & acceptance (handoff)

**Repo:** https://github.com/looelhawari/CPS-project  · **Last build host:** Windows 11 +
Docker Desktop (WSL2 backend, 8 CPU / ~8 GB RAM). **Date:** 2026-11-29.

This is a mid-build handoff. STEP 0, TRACK A, TRACK B and most of TRACK C are **built and
committed**; the full-lab FINAL integration run (GATE C end-to-end) was **not yet executed**
on this host. Everything here is reproducible from the committed files.

---

## What is DONE and VERIFIED

### STEP 0 — Scaffold ✅
Full tree, `docs/CONTRACT.md` (frozen), `.env.example`, root `compose.yaml` (include-based),
`samples/` fixtures, `docs/PLAYBOOK_INFRA.md` + `PLAYBOOK_OFFENSE.md`. Root
`docker-compose config` validates with all 16 services and resolves include build contexts
(`project_directory: .`).

### TRACK A — Infra & OT ✅ built; firewall core VERIFIED
- `infra/fw` one image + `fw1.nft`/`fw2.nft` (default DROP, NFLOG→ulogd→`fw.log`).
- **Verified in-env:** nftables default-drop **counter increments**; NFLOG→ulogd writes
  `fw.log` in the exact format the grok expects (WSL2 kernel has `nfnetlink_log`). The
  entrypoint injects a far-zone route so cross-zone traffic is **actively** dropped+logged
  (positive proof, not a silent no-route).
- OT images **build successfully**: Node-RED HMI (`infra/hmi`) and **OpenPLC-from-source**
  (`infra/plc`) both built. Guacamole stack defined (`gateway-alt/`).
- `infra/gate_a.sh` written. **GATE A not yet executed end-to-end** on this host (needs the
  infra dev bench up). Expected to pass given the firewall core is proven.

### TRACK B — Identity & jump host ✅ VERIFIED (GATE B 6/6)
`jumphost/gate_b.sh` ran **6 passed, 0 failed**:
1. operator1 cert+TOTP login + `-L` forward **reached the HMI**.
2. valid cert + **wrong code → denied**.
3. **no cert → TOTP prompt never appears** (factors AND-ed).
4. **expired cert → denied** at publickey.
5. **session reaper** killed a tunnel left open past its 1-min JIT window, logging the exact
   contract string: `JIT-REVOKE user=vendor1 pid=510 reason=window_ended`.

Includes the air-gapped CA (`ca/`: `setup_ca.sh`, `enroll_key.sh`, `sign_access.sh` →
`JIT-GRANT`, `revoke.sh`), deterministic TOTP enrolment from lab seeds, hardened
`sshd_config`/`pam.sshd`, `tlog`, `jail.local`, and the reaper.

### TRACK C — Offense / Detection / Governance ✅ built; SIEM run PENDING
- Attacker (`attacks/`, Debian+tools) + weak-target; **11 scenarios** `attack.sh` (host-side,
  exit non-zero when blocked) + `expected.md` + `ATTACK_MAP.md`.
- ELK stack (`monitoring/compose.elk.yaml`), Logstash grok (`ot.conf`), Filebeat read-only
  shipper, **11 ElastAlert rules (S01–S11) + flatline heartbeat (S09)**, Kibana dashboard spec.
- `integration/run_all.sh` → `results.csv (scenario,prevented,detected,ttd_seconds)` and
  `integration/gate_heartbeat.sh`.
- Governance: `THREAT_MODEL_STRIDE.md`, `NIST_800-207_MAPPING.md`, `TRACEABILITY.md`.
- **Not yet run:** the ELK images were still pulling at handoff; `run_all.sh` (GATE C) and the
  grok-vs-samples check were not completed on this host.

---

## ⚠️ CRITICAL FINDING — a required host firewall step (Docker 28/29)

Docker's `internal: true` installs a `DOCKER-INTERNAL` iptables chain that **drops every
cross-subnet packet at the bridge before it can reach a container**, e.g.:
```
-A DOCKER-INTERNAL ! -d 10.10.1.0/24 -i <corp-bridge> -j DROP
```
A corp→dmz packet aimed at fw1's next-hop is dropped **by Docker**, so fw1 never receives it
and cannot forward or police it. Confirmed on this host: with the lab up, `tcpdump` on fw1's
corp interface shows **0 packets** during a corp→dmz scan, and both the allowed path
(scanner→jump-stub:22) and the drop path (scanner→OT) fail. This is the "routing through
firewall containers" risk the blueprint flagged — and with current Docker it is real.

**Fix (one host rule, `scripts/host_fw_setup.sh`):** insert an ACCEPT in `DOCKER-USER`
(evaluated *before* `DOCKER-INTERNAL`) for intra-lab `10.10.0.0/16` traffic. This only lets
packets **reach** the firewall containers — it creates no new L2 path (corp and dmz share no
bridge; the only link is the multi-homed firewall), so the firewalls remain the sole inter-zone
policy and still log every drop (**positive proof preserved**). Internet egress from app zones
stays blocked. The host is the admin plane (out of scope), so this is legitimate.

**Run it once after every `up` (needs a privileged host-net container):**
```bash
bash scripts/host_fw_setup.sh       # inserts DOCKER-USER ACCEPT for 10.10.0.0/16
```
This step was written and verified-by-inspection but **not executed** here (the sandbox blocks
privileged host-iptables changes). GATE A will stay red until it is run. After running it, the
FW1-DROP/FW2-DROP counters increment on the respective scans (positive proof), and the allowed
paths connect.

## WHAT REMAINS (exact next steps)

```bash
cd /d/CPS
cp -n secrets/guacdb_pw.example secrets/guacdb_pw
bash gateway-alt/gen-schema.sh                 # one-time: Guacamole schema

# 1) CA / PKI (issue the working certs the tests use)
MSYS_NO_PATHCONV=1 docker-compose -f ca/compose.ca.yaml run --rm ca /usr/local/bin/setup_ca.sh
for u in operator1 engineer1 admin1; do \
  docker-compose -f ca/compose.ca.yaml run --rm ca /usr/local/bin/enroll_key.sh $u 480; done
docker-compose -f ca/compose.ca.yaml run --rm ca /usr/local/bin/enroll_key.sh vendor1 480

# 2) GATE A (infra proof) — standalone bench
docker-compose -f infra/compose.dev.yaml up -d --build && bash infra/gate_a.sh

# 3) FINAL: full lab + GATE C
docker-compose -f compose.yaml up -d --build          # ~16 containers; ELK needs ~2.5 GB
bash monitoring/kibana/setup_dashboard.sh
RESET=0 bash integration/run_all.sh                    # -> integration/results/latest.csv
bash integration/gate_heartbeat.sh                     # heartbeat clause (S09)
```
Then fill the **Acceptance results** table below from `integration/results/latest.csv` and the
GATE A output, and commit.

### Acceptance results (TO FILL after the FINAL run)
| Scenario | prevented | detected | ttd_s |
|----------|-----------|----------|-------|
| 01..11   | _pending_ | _pending_ | _pending_ |
GATE A: _pending_ · Heartbeat (S09): _pending_ · MTTD: _pending_

---

## ENVIRONMENT NOTES / GOTCHAS (important for whoever continues)
- **Compose command:** the `docker compose` plugin subcommand is NOT wired on this host; use
  **`docker-compose`** (standalone, works). All gate scripts auto-detect this.
- **Git Bash path mangling:** prefix docker commands that pass `/container/paths` with
  **`MSYS_NO_PATHCONV=1`** (baked into the gate scripts already).
- **auditd does NOT work in WSL2** (kernel audit netlink blocked for containers). The jump
  host falls back to an **inotify** watcher that emits the contract-shaped `sshsock` audit
  lines (for scenario 5). `execve`-based detection (#8) uses the reliable **fw_drop** signal
  instead; #9 uses the **flatline heartbeat**. This is documented in the paper's limitations.
- **sshpass + `ssh -f` is incompatible** (ssh forks away from sshpass's pty). Persistent
  tunnels are launched with a **detached exec** (`docker compose exec -d`); gate/scenario
  scripts already use this. Do not revert to `-f`.
- **RAM:** the full lab + ELK is tight on 8 GB. If ES/Logstash OOM, lower
  `ES_JAVA_OPTS`/`LS_JAVA_OPTS` or bring up fewer services; GATE A and GATE B each run on
  their own lighter dev bench.
- **ES/Kibana** are published on `127.0.0.1` only (demo/harness plane) — no app-zone port is
  published. `run_all.sh` queries `http://127.0.0.1:9200`.

## Per-track standalone benches (no full lab needed)
- A: `docker-compose -f infra/compose.dev.yaml up -d --build` → `bash infra/gate_a.sh`
- B: `bash jumphost/gate_b.sh` (builds CA + jumphost-dev + client) — **green 6/6**
- C(SIEM): `docker-compose -f monitoring/compose.dev.yaml up -d` (replays `samples/`)
- C(red): `docker-compose -f attacks/compose.dev.yaml up -d --build`
