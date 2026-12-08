# Testing Report

Honesty rule (contract §9): no claimed test run that did not execute. Every item
below is marked with **real pasted output** or an explicit **NOT YET EXECUTED**
marker. A failing test would be reported as failing.

**Session context.** This report covers the WS5 railway-migration changeset
(firewall/gateway/compose wiring, the attack suite 1–18, the SIEM railway path,
integration drivers, docs). It was produced on Windows 11 + Git Bash with Docker
Engine 29.4.1 and `docker-compose` v5.1.3 available, `nft` **not** available on the
host, Python 3.12.10. The **full railway lab was not brought up** this session: the
railway OT service code (`infra/railway/sim`, `infra/railway/api`, `infra/railway/occ`,
`infra/railway/ilk`) is being delivered concurrently by WS1–WS4, so an end-to-end
run and the attack/detection scoring are **NOT YET EXECUTED** here.

## 1. Static verification — EXECUTED (real output)

### 1.1 `bash -n` on every shell script WS5 wrote or changed — PASS (23/23)
```
PASS attacks/scenarios/_lib.sh
PASS attacks/scenarios/01/attack.sh  …  PASS attacks/scenarios/18/attack.sh   (all 18)
PASS integration/run_all.sh
PASS integration/view.sh
PASS integration/demo.sh
PASS integration/attacks_demo.sh
```

### 1.2 `python -m py_compile` — PASS
```
PASS attacks/console/server_host.py
PASS infra/plc/tank_sim.py            (legacy banner added; still compiles)
```
`server_host.py` was also loaded in-process: `META` parses to exactly **18**
well-formed scenario entries (ids 01–18).

### 1.3 Compose model — `docker-compose -f compose.yaml config` — PASS (exit 0)
The merged model validates. Spot-checks of the merged output:
- `rail-ilk` present at `10.10.3.40`, `build: ./infra/railway/ilk`, `cap_add:
  [NET_ADMIN]`, `mem_limit: 134217728` (128 MiB), `ROUTES` = the del-default pattern.
- `log_railway` volume declared once (`ot-gateway_log_railway`) and mounted by
  `hmi`, `plc`, `rail-ilk` at `/var/log/railway`, and by the log-shipper at
  `/logs/railway:ro`.
- `hmi` at `.10`, `plc` at `.20`, `rail-ilk` at `.40` — slots reused as designed.

### 1.4 YAML parse — PASS (PyYAML available)
All 14 ElastAlert rules + `config.yaml`, `infra/compose.infra.yaml`,
`monitoring/compose.elk.yaml` and `monitoring/filebeat/filebeat.yml` parse with
`yaml.safe_load_all`. (The contract note said `import yaml` might be unavailable;
on this host it **was** available, so this is a real parse, not a structural review.)

### 1.5 nftables — `nft -c -f infra/fw/fw2.nft` — NOT RUN (tool absent)
`nft` is not installed on the host, so the syntax check could not be executed. The
one added rule was reviewed manually against the four existing accept rules; it uses
the identical `ip saddr … ip daddr … tcp dport … ct state new accept` form, and
`policy drop`, `FW2-DROP-EGRESS` and the final logged drop are unchanged. Run
`nft -c -f infra/fw/fw2.nft` inside the `fw2` container (Alpine has nft) to confirm.

## 2. Attack suite (1–18) — NOT YET EXECUTED

The 18 `attack.sh` scripts syntax-check clean (§1.1) and follow the house style
(source `_lib.sh`; `blocked()` exits non-zero when prevented, `worked()` exits zero
only on genuine success). They were **not run** because the lab was not up.

- **Scenarios 1–11** (gateway/identity) would run against the existing gateway
  unchanged; only their asset wording changed. Their last recorded green run was on
  the **water-tank** lab (see the historical note in `docs/STATUS.md`); that result
  is **not** restated here as a railway result.
- **Scenarios 12–18** (railway OT) require the SEC and the interlocking service to
  be up to exercise the application/safety layer. The network-layer halves (corp
  direct to `.20`/`.40`, `PermitOpen` refusals) depend only on fw2 + sshd and would
  run once the lab is up, but have not been run this session.

Per-scenario status (prevention / detection): **NOT YET EXECUTED** for all 18 in
this changeset. When run, `integration/run_all.sh` writes `results.csv` plus the two
separate scorecards (`scorecard_cyber.csv`, `scorecard_safety.csv`).

## 3. Interlocking invariants (I1–I9) — NOT YET EXECUTED by WS5

The invariant assertions live with the engine (WS1) and are exercised by scenarios
13/14/17/18 through the SEC API. WS5 did not run them (lab down). Expected outcomes
are documented per scenario in `attacks/scenarios/{13,14,17,18}/expected.md` and in
`docs/INTERLOCKING_DESIGN.md`.

## 4. How to execute the full suite (for the record)
```
cp -n .env.example .env ; cp -n secrets/guacdb_pw.example secrets/guacdb_pw
MSYS_NO_PATHCONV=1 docker-compose -f ca/compose.ca.yaml run --rm ca /usr/local/bin/setup_ca.sh
docker-compose -f compose.yaml up -d --build          # needs the WS1–WS4 OT images
bash scripts/host_fw_setup.sh                          # Docker 28/29 host rule
RESET=1 bash integration/run_all.sh railway            # -> integration/results/railway_*/
```
Then paste the real `results.csv` and the two scorecards into §2 and §3, replacing
the NOT YET EXECUTED markers item by item.

## 5. Summary

| Check | Status |
|---|---|
| `bash -n` (23 scripts) | **PASS (executed)** |
| `py_compile` (2 files) | **PASS (executed)** |
| console `META` = 18 entries | **PASS (executed)** |
| `docker-compose config` | **PASS, exit 0 (executed)** |
| YAML parse (17 files) | **PASS (executed)** |
| `nft -c fw2.nft` | **not run** — `nft` absent; manual review only |
| attack suite 1–18 (prevention) | **NOT YET EXECUTED** |
| detection scoring (SIEM) | **NOT YET EXECUTED** |
| interlocking I1–I9 live | **NOT YET EXECUTED** |
