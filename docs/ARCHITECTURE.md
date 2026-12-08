# Architecture

The system is a **zero-trust remote-access gateway** that is the only path from a
corporate network into a **simulated railway OT network**, plus the railway
simulation it protects and the SIEM that watches both. Everything runs in Docker;
there is no physical hardware and no safety-certification claim.

## 1. Zones and the one allowed direction of travel

```
Corporate IT        fw1            DMZ / Zero-Trust Gateway        fw2            Railway OT
10.10.1.0/24  ───▶  nftables  ───▶  10.10.2.0/24                ───▶ nftables ───▶ 10.10.3.0/24
corp-ws .10         policy          jumphost .10 (SSH cert+TOTP)     policy        OCC  .10:1880
attacker .66        drop            guacamole .20 (browser gw)       drop          SEC  .20:8080
                                                                                   ILK  .40:8080

                         logs leave every zone by READ-ONLY VOLUME only
                                             │
                                             ▼
                                   Monitoring  10.10.9.0/24
                                   Logstash .10 / ES .11 / Kibana .12 / ElastAlert .13 / shipper .20
```

- Only `fw1` (corp↔dmz) and `fw2` (dmz↔ot) are multi-homed. Both are nftables
  `policy drop`; every allowed flow is one explicit, commented rule.
- **No OT service is published to the host, and none is reachable from
  `corp_net`.** OT may never initiate outbound (`FW2-DROP-EGRESS`).
- Logs reach the SIEM only by **read-only volume**; no firewall is multi-homed onto
  `mon_net`. There is no network path from an app zone into monitoring.

This maps onto the Purdue model with the jump host as the Level 3.5 IT/OT boundary.

## 2. The three OT services (the railway)

| Service | Addr | Was | Is now |
|---|---|---|---|
| `hmi` | `10.10.3.10:1880` | Node-RED tank dashboard | **Railway OCC** — static ES-module pages + an `/api` reverse proxy to the SEC |
| `plc` | `10.10.3.20:8080` | `tank_sim.py` (Modbus+web) | **SEC** — authoritative tick-based simulation engine + REST/SSE API |
| `rail-ilk` | `10.10.3.40:8080` | *(new)* | **Interlocking Monitoring Service** — read-only safety state, `engineer1` only |

The two existing OT slots are **reused in place** (same service names, same
addresses), so `fw2.nft` and `sshd_config` needed only **one additive change** for
the new `rail-ilk` resource. `hmi → plc` is intra-zone (same Docker bridge), so the
OCC proxies `/api/*` to `plc:8080` without crossing `fw2`.

## 3. Component ownership (workstreams)

| WS | Owns | Key files |
|---|---|---|
| WS1 engine | the simulation core | `infra/railway/sim/railsim/**` |
| WS2 api | SEC REST/SSE + interlocking service | `infra/railway/api/**`, `infra/railway/ilk/**`, `infra/plc/{Dockerfile,entrypoint.sh}` |
| WS3 occ-core | OCC shell, map, core pages | `infra/railway/occ/{index.html,css,js/core,js/map,...}`, `infra/hmi/{Dockerfile,entrypoint.sh,server.py}` |
| WS4 occ-pages | OCC signals/tracks/routes/alarms/timeline/simctl/security pages | `infra/railway/occ/js/pages/**` |
| WS5 security+docs | firewalls, gateway config, compose wiring, attacks, integration, SIEM, docs | `infra/fw/fw2.nft`, `jumphost/sshd_config`, `infra/compose.infra.yaml`, `attacks/**`, `integration/**`, `monitoring/**`, `docs/**`, `README.md` |

## 4. Technology (no build step, stdlib only)

- OT services: **Python 3.11 standard library only** (`http.server`, `json`,
  `threading`, `urllib`). No Flask/FastAPI, no database, no message broker.
- Frontend: **vanilla ES modules + inline SVG**. No React, no npm, no bundler.
- Live updates: **Server-Sent Events**.
- Firewalls: Alpine + **nftables** + ulogd JSON drop logging.
- Gateway: OpenSSH (CA certificates) + TOTP (PAM) + JIT + a session reaper.
- SIEM: Elastic Stack 8.14.3 + ElastAlert2 + a read-only Filebeat shipper.

See `docs/TECH_STACK.md` for exact versions, `docs/NETWORK_ARCHITECTURE.md` for the
firewall rules and routing, `docs/RAILWAY_SIMULATION_DESIGN.md` for the engine, and
`docs/INTERLOCKING_DESIGN.md` for the safety invariants.

## 5. What is simulation vs. security control

- **Security boundary (real in the lab):** segmentation + firewalls, the jump host
  (cert + TOTP + per-user `PermitOpen` + JIT + reaper), read-only log shipping.
- **Simulation (modelled):** the railway itself, and the SEC's `X-OT-Role`
  application-layer least-privilege check — which is explicitly **not** the
  security boundary (contract §6). Both are tested, as two separate layers.
