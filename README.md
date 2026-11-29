# Zero-Trust Secure Remote Access Gateway for OT (software-only lab)

A fully containerised remote-access gateway that is the **only** path from a
corporate network into a simulated OT network — then attacked and hardened until
each attack fails. Everything runs in Docker; no physical hardware.

> **Source of truth:** [docs/CONTRACT.md](docs/CONTRACT.md) (frozen).
> Full build rationale: [docs/PLAYBOOK_INFRA.md](docs/PLAYBOOK_INFRA.md),
> [docs/PLAYBOOK_OFFENSE.md](docs/PLAYBOOK_OFFENSE.md).

## Zones
```
corp_net 10.10.1.0/24  corp-ws .10, attacker .66
dmz_net  10.10.2.0/24  jumphost .10:22, guacamole .20:8080
ot_net   10.10.3.0/24  hmi .10:1880, plc .20:502(Modbus)+:8080(web)
mon_net  10.10.9.0/24  siem .10 (Kibana 5601 / Logstash 5044), log-shipper .20
```
Only `fw1` (corp↔dmz) and `fw2` (dmz↔ot) are multi-homed. nftables default DROP.

## Quick start (full lab)
```bash
cp .env.example .env
cp secrets/guacdb_pw.example secrets/guacdb_pw
docker compose up -d --build
bash scripts/host_fw_setup.sh      # REQUIRED on Docker 28/29 (see note below)
bash integration/run_all.sh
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
