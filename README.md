# Zero-Trust Secure Remote Access Gateway for a Simulated Railway OT (software-only lab)

A fully containerised remote-access gateway that is the **only** path from a
corporate network into a **simulated railway signalling network** — then attacked
and hardened until each attack fails. Everything runs in Docker; no physical
hardware, and no SIL/ETCS/CBTC or safety-certification claim. The protected OT is a
railway: an Operations Control Center (OCC), a Signalling Equipment Controller (SEC)
and a read-only Interlocking Monitoring Service, defended as two layers — the
zero-trust gateway (security) and the interlocking engine (safety), scored separately.

> **Source of truth:** [docs/RAILWAY_CONTRACT.md](docs/RAILWAY_CONTRACT.md) (frozen).
> Overview: [docs/FULL_REPORT.md](docs/FULL_REPORT.md) ·
> [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) ·
> [docs/NETWORK_ARCHITECTURE.md](docs/NETWORK_ARCHITECTURE.md) ·
> [docs/RAILWAY_SIMULATION_DESIGN.md](docs/RAILWAY_SIMULATION_DESIGN.md) ·
> [docs/INTERLOCKING_DESIGN.md](docs/INTERLOCKING_DESIGN.md) ·
> [docs/API_DOCUMENTATION.md](docs/API_DOCUMENTATION.md) ·
> [docs/ATTACK_MAP.md](docs/ATTACK_MAP.md) · [docs/TESTING_REPORT.md](docs/TESTING_REPORT.md).
> (Earlier water-tank build: [docs/CONTRACT.md](docs/CONTRACT.md), legacy history.)

## Zones
```
corp_net 10.10.1.0/24  corp-ws .10, attacker .66
dmz_net  10.10.2.0/24  jumphost .10:22, guacamole .20:8080
ot_net   10.10.3.0/24  OCC .10:1880, SEC .20:8080, ILK .40:8080 (interlocking, engineer1 only)
mon_net  10.10.9.0/24  siem .10 (Kibana 5601 / Logstash 5044), log-shipper .20
```
Only `fw1` (corp↔dmz) and `fw2` (dmz↔ot) are multi-homed. nftables default DROP.
Modbus 502 is used **nowhere** in the railway OT, so it still falls through fw2's
logged drop (scenario 8). The one additive change for the new interlocking service
is a single fw2 rule plus `10.10.3.40:8080` on **engineer1's** `PermitOpen` only.

## Quick start (full lab)
```bash
cp .env.example .env
cp secrets/guacdb_pw.example secrets/guacdb_pw
docker compose up -d --build
bash scripts/host_fw_setup.sh      # REQUIRED on Docker 28/29 (see note below)
bash integration/run_all.sh    # 18 scenarios; two separate scorecards
```

> **Docker 28/29 host step:** `internal: true` makes Docker drop cross-subnet packets
> before they reach the firewall containers, so `scripts/host_fw_setup.sh` adds one
> `DOCKER-USER` ACCEPT for `10.10.0.0/16` to let traffic reach fw1/fw2 (which still enforce
> all policy). It needs a privileged host-net container. See `docs/STATUS.md` → *CRITICAL
> FINDING*.

## Build tracks (each has its own standalone bench)
| Track | Folder(s) | Standalone bench |
|-------|-----------|------------------|
| A Infra & OT | `infra/`, `gateway-alt/` | `docker compose -f infra/compose.dev.yaml up -d` |
| B Identity   | `jumphost/`, `ca/`       | `docker compose -f jumphost/compose.dev.yaml up -d` |
| C Offense/Detect/Gov | `attacks/`, `monitoring/`, `integration/` | `docker compose -f attacks/compose.dev.yaml up -d` |

See [docs/STATUS.md](docs/STATUS.md) for acceptance results.
