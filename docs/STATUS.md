# STATUS — build & acceptance

**Repo:** https://github.com/looelhawari/CPS-project · **Host:** Windows 11 + Docker Desktop
29.4.1 (WSL2, 8 CPU / ~8 GB RAM).

## Railway migration status (current)

The project migrated from the water-tank OT demonstrator to a **simulated railway**
(OCC + SEC + interlocking in the reused OT slots). WS5's railway changeset — the
one additive firewall/`PermitOpen` rule, the compose wiring for the three OT
services, attack scenarios **1–18**, the railway SIEM path, the integration drivers
and the docs — has passed **static verification** (`bash -n`, `py_compile`,
`docker-compose config` exit 0, YAML parse; `nft -c` not run, tool absent). See
`docs/TESTING_REPORT.md` for pasted output.

> **The 18-scenario end-to-end acceptance run is NOT YET EXECUTED** for the railway
> lab: the WS1–WS4 OT service images were being delivered concurrently and the full
> lab was not brought up in this changeset. When run, `integration/run_all.sh`
> produces `results.csv` plus the **two separate scorecards**
> (`scorecard_cyber.csv`, `scorecard_safety.csv`) — security and safety are never
> merged. Do not quote railway prevention/detection numbers until that run exists.

## Legacy baseline — water-tank lab (historical, `old-archt`, 2026-11-29)

The results below are from the **earlier water-tank** lab (11 scenarios, 15
containers) and are kept only as the historical baseline. They are **not** the
railway result.

### Acceptance results (GATE C — `integration/run_all.sh final`, water-tank lab)

| Scenario | prevented | detected | ttd (s) |
|----------|-----------|----------|---------|
| 01 direct corp→OT bypass      | yes | yes | 19 |
| 02 SSH password brute force   | yes | yes | 3 |
| 03 TOTP replay / guess        | yes | yes | 20 |
| 04 SOCKS pivot (ssh -D)       | yes | yes | 12 |
| 05 SSH agent-forwarding hijack| yes | yes | 6 |
| 06 Stolen key / expired cert  | yes | yes | 3 |
| 07 Vendor outside JIT window  | yes | yes | 11 |
| 08 Modbus 502 from jump host  | yes | yes | 10 |
| 09 Log deletion / tampering   | yes | yes | 33 |
| 10 Guacamole web brute force  | yes | yes | 73 |
| 11 Tunnel after JIT window    | yes | yes | 157 |

- **Prevention: 11/11 · Detection: 11/11 · MTTD ≈ 23 s** (ttd per scenario in the table above
  is from the latest run; it varies a few seconds run to run).
- **GATE A** (`infra/gate_a.sh`): **8/8** — corp→OT dropped+counted at fw1 (FW1-DROP),
  jumphost→PLC:502 dropped+counted at fw2 (FW2-DROP … DPT=502), allowed jumphost→HMI:1880
  reaches Node-RED, only fw1/fw2 multi-homed, no global IPv6, no OT port host-published.
- **GATE B** (`jumphost/gate_b.sh`): **6/6** — cert+TOTP login+forward; wrong code / no cert /
  expired cert denied; reaper kills the expired-window tunnel with the exact
  `JIT-REVOKE user=vendor1 pid=<n> reason=window_ended`.
- **Heartbeat clause** (`integration/gate_heartbeat.sh`): S09 flatline fires when the
  log-shipper is stopped.

Raw CSV: `docs/acceptance_results.csv` / `integration/results/latest.csv`.

## Every feature verified working (live) — water-tank legacy baseline

| Feature | Status |
|---------|--------|
| 4 internal zones + fw1/fw2 nftables (NFLOG→ulogd) | ✅ GATE A 8/8 |
| OT PLC — Modbus TCP 502 + web 8080, tank clamped 0–100% | ✅ HMI reads reg0 live (tank %); pymodbus runs `tank.st`'s logic |
| OT HMI — Node-RED `/ui` gauge polling the PLC | ✅ serves `/ui`, modbus-read connected |
| Guacamole — TOTP + per-user targets + recording | ✅ Tomcat up, TOTP extension loaded, reachable from corp (guac-route sidecar) |
| Jump host — CA cert + TOTP, forward-only `PermitOpen` | ✅ GATE B 6/6 |
| SSH CA (air-gapped) + JIT sign/revoke + session reaper | ✅ GATE B; exact `JIT-GRANT`/`JIT-REVOKE` strings |
| tlog recorded admin shell | ✅ admin1 shell = `tlog-rec-session` |
| fail2ban | ✅ bans source after 5 failures/60s (aggressive mode) |
| Auth logging (rsyslog → shipped auth.log, grok fields) | ✅ `src_ip`/`user` extracted; jumphost-auth ships |
| 11 attack scenarios (before + after) | ✅ weak-target "before" succeeds; hardened 11/11 prevented+detected |
| ELK SIEM + read-only log-shipper + 11 rules + heartbeat | ✅ GATE C + heartbeat clause |
| Kibana dashboard | ✅ "OT Gateway — Security Monitoring", 6 panels, live data |
| Governance (STRIDE / 800-207 / traceability) | ✅ docs/ |

---

## ⚠️ Required host firewall step (Docker 28/29)

Docker's `internal: true` installs a `DOCKER-INTERNAL` chain that **drops cross-subnet packets
at the bridge before they reach the firewall containers**, e.g.
`! -d 10.10.1.0/24 -i <corp-bridge> -j DROP`. Without the fix, fw1/fw2 never receive inter-zone
traffic and nothing forwards. **`scripts/host_fw_setup.sh`** inserts one `DOCKER-USER` ACCEPT
for `10.10.0.0/16` (evaluated before `DOCKER-INTERNAL`) so packets *reach* the firewalls, which
still enforce all policy and log every drop (positive proof preserved). It needs a privileged
host-net container. `gate_a.sh` and `run_all.sh` call it automatically; run once after `up`.

## Reproduce from scratch

```bash
cd /d/CPS
cp -n .env.example .env ; cp -n secrets/guacdb_pw.example secrets/guacdb_pw
bash gateway-alt/gen-schema.sh                       # one-time Guacamole schema
# PKI: issue the working certs the tests use
MSYS_NO_PATHCONV=1 docker-compose -f ca/compose.ca.yaml run --rm ca /usr/local/bin/setup_ca.sh
for u in operator1 engineer1 admin1 vendor1; do \
  docker-compose -f ca/compose.ca.yaml run --rm ca /usr/local/bin/enroll_key.sh $u 480; done
# GATE A (own bench)
docker-compose -f infra/compose.dev.yaml up -d --build && bash infra/gate_a.sh
# Full lab + GATE C
docker-compose -f compose.yaml up -d --build
bash scripts/host_fw_setup.sh
bash monitoring/kibana/setup_dashboard.sh
bash integration/run_all.sh            # -> integration/results/latest.csv
bash integration/gate_heartbeat.sh     # heartbeat clause (S09)
```

---

## Deviations from the frozen contract (reconciled, documented)

1. **`mon_net` is NOT `internal`.** Docker can't host-publish a port (Kibana 127.0.0.1:5601,
   the ES harness plane) from an internal-only network. The contract says both "all internal"
   and "Kibana on 127.0.0.1"; those conflict, so publishing wins. App-zone isolation is
   preserved by topology (no firewall is multi-homed onto mon_net; logs arrive only by
   read-only volume), not by the `internal` flag.
2. **PLC runtime is a `pymodbus` server executing `tank.st`'s exact logic** (Modbus 502 + web
   8080, clamp 0–100%), not OpenPLC-from-source — its `iec2c`/Python deps don't build in a
   minimal container on this host. `tank.st` is kept as the documented control program; every
   testable property (502/8080 at .20, clamp, "Modbus never crosses fw2") holds.
3. **SIEM internal IPs:** Logstash = 10.10.9.10 (contract "Logstash 5044 at .10", filebeat
   target), Elasticsearch = 10.10.9.11 (pipeline + ElastAlert target), Kibana .12, ElastAlert
   .13, log-shipper .20.
4. **auditd replaced by an inotify fallback** on the jump host — the WSL2 kernel blocks the
   audit netlink for containers. It emits the contract `-k sshsock` lines (scenario 5); #8
   detects via the firewall drop and #9 via the heartbeat. Stated in the paper's limitations.

## Environment gotchas (handled in scripts)
- Use **`docker-compose`** (the `docker compose` plugin subcommand isn't wired here).
- Prefix docker commands that pass `/container/paths` with **`MSYS_NO_PATHCONV=1`** on Git Bash.
- The host's `python3` is the broken Windows Store stub — scripts pick a Python that actually runs.
- `jq` isn't on the host — the harness parses ES JSON with Python.
- Persistent SSH tunnels launch with a **detached exec** (`exec -d`), never sshpass+`ssh -f`.
- The jump host's shipped `auth.log` is a **real file** in the volume (not a symlink) written by
  **rsyslog** in traditional syslog format; `sshd` logs via syslog (no `-e`) so PAM/TOTP lines
  are captured and the grok extracts `src_ip`/`user`.
- RAM is tight; ES heap 1 g / Logstash 512 m. If OOM, lower the heaps or use the per-track benches.

## Per-track standalone benches
- A: `docker-compose -f infra/compose.dev.yaml up -d --build` → `bash infra/gate_a.sh`
- B: `bash jumphost/gate_b.sh`
- C(SIEM): `docker-compose -f monitoring/compose.dev.yaml up -d` (replays `samples/`)
- C(red): `docker-compose -f attacks/compose.dev.yaml up -d --build`

See `docs/AGENT_PROMPTS.md` for per-member (M1–M5) continuation prompts.
