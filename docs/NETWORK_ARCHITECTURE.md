# Network Architecture

Four Docker networks, three of them `internal: true`. The only paths between zones
are the two multi-homed firewall containers. This file is the authoritative
description of the segmentation and the firewall rule set as shipped.

## 1. Zones

| Network | Subnet | `internal` | Hosts |
|---|---|---|---|
| `corp_net` | 10.10.1.0/24 | yes | `corp-ws` .10, `attacker` .66 |
| `dmz_net` | 10.10.2.0/24 | yes | `jumphost` .10, `guacamole` .20, fw1 .1, fw2 .254 |
| `ot_net` | 10.10.3.0/24 | yes | `hmi`/OCC .10, `plc`/SEC .20, `rail-ilk`/ILK .40, fw2 .1 |
| `mon_net` | 10.10.9.0/24 | no¹ | Logstash .10, ES .11, Kibana .12, ElastAlert .13, log-shipper .20 |

¹ `mon_net` is not `internal` so Docker can host-publish Kibana (127.0.0.1:5601)
and ES (127.0.0.1:9200) for the demo/harness plane. App-zone isolation is
preserved by **topology** — no firewall is multi-homed onto `mon_net`, and logs
arrive only by read-only volume — not by the `internal` flag.

Only `fw1` and `fw2` are multi-homed. Docker owns `.253` (host side); each firewall
owns `.1` (the router endpoint other hosts point at). Endpoints run a route-init
that replaces Docker's default route with "DMZ via the firewall, no default route",
so cross-zone traffic physically transits the firewall (positive proof, GATE A).

## 2. Flow direction

```
Corporate IT ──▶ fw1 ──▶ DMZ / Zero-Trust Gateway ──▶ fw2 ──▶ Railway OT
```

- Corp reaches **only** the jump host SSH and the Guacamole web port (fw1).
- The gateway reaches **only** named OT ports (fw2).
- OT may **never** initiate outbound (`FW2-DROP-EGRESS`).
- Logs leave every zone by read-only volume to `mon_net`, never over the network.

## 3. fw1 — corp ↔ DMZ (`infra/fw/fw1.nft`, `policy drop`)

| From | To | Port | Note |
|---|---|---|---|
| 10.10.1.0/24 | jumphost 10.10.2.10 | 22 | SSH to the gateway |
| 10.10.1.0/24 | guacamole 10.10.2.20 | 8080 | browser gateway |
| everything else | — | — | `FW1-DROP` (log group 1) + drop |

## 4. fw2 — DMZ ↔ OT (`infra/fw/fw2.nft`, `policy drop`)

| From | To | Port | Note |
|---|---|---|---|
| jumphost 10.10.2.10 | OCC 10.10.3.10 | 1880 | Railway OCC |
| jumphost 10.10.2.10 | SEC 10.10.3.20 | 8080 | SEC REST/SSE |
| guacamole 10.10.2.20 | OCC 10.10.3.10 | 1880 | browser path to the OCC |
| **jumphost 10.10.2.10** | **ILK 10.10.3.40** | **8080** | **the one additive rule — interlocking, engineer1 only** |
| 10.10.3.0/24 (any) | — | — | `FW2-DROP-EGRESS` (OT outbound) + drop |
| everything else (incl. Modbus 502) | — | — | `FW2-DROP` (log group 2) + drop |

**The single additive security change** (contract §2 — a new resource gets a new
least-privilege rule, nothing is weakened):

```
# jumphost (10.10.2.10) -> Interlocking Monitoring Service :8080 (engineer1
# only, per PermitOpen). New OT resource => one new least-privilege rule.
ip saddr 10.10.2.10 ip daddr 10.10.3.40 tcp dport 8080 ct state new accept
```

`policy drop`, `FW2-DROP-EGRESS` and the final logged drop are unchanged. **Modbus
502 appears nowhere**, so it still falls through to the logged drop (scenario 8).

## 5. Gateway authorisation — per-user `PermitOpen` (`jumphost/sshd_config`)

`PermitOpen` is the single most important OT control: each user may forward only to
the exact `host:port` they need. `ssh -D` (SOCKS) is refused because dynamic
forwarding has no fixed destination to match (scenario 4).

| Principal | OCC `.10:1880` | SEC `.20:8080` | ILK `.40:8080` |
|---|---|---|---|
| `operator1` | ✅ | ❌ | ❌ |
| `engineer1` | ✅ | ✅ | ✅ (added) |
| `vendor1` | ❌ | ✅ | ❌ |
| `admin1` | ❌ (`AllowTcpForwarding no`) | ❌ | ❌ |

The only change for the railway migration: `10.10.3.40:8080` was added to
**`engineer1`'s** `PermitOpen` line **only**. `operator1`, `vendor1` and `admin1`
gained nothing. Scenario 15 proves this difference is real (engineer1 reaches the
ILK; operator1/vendor1 are refused by `PermitOpen`; corp is dropped by fw2).

## 6. Why reusing the slots needed almost no firewall change
`hmi → plc` (OCC → SEC) is **intra-zone**: both are on `ot_net`, the same Docker
bridge, so that traffic is switched, never routed through `fw2`. The OCC proxies
`/api/*` to `plc:8080` while the existing `jumphost→.10:1880`, `jumphost→.20:8080`
and `guac→.10:1880` rules keep working exactly as before.
