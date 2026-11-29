# FROZEN CONTRACT — Zero-Trust Secure Remote Access Gateway for OT

> This file is the single source of truth. Any integration break is fixed **to this
> contract**. A change to the contract requires a reviewed pull request.

## Networks (all Docker `internal: true`, IPv6 disabled)

| Network    | Subnet        | Hosts (IP : port)                                                        |
|------------|---------------|--------------------------------------------------------------------------|
| `corp_net` | 10.10.1.0/24  | corp-ws `.10`, attacker `.66`                                            |
| `dmz_net`  | 10.10.2.0/24  | jumphost `.10:22`, guacamole `.20:8080`                                  |
| `ot_net`   | 10.10.3.0/24  | hmi/Node-RED `.10:1880`, plc/OpenPLC `.20:502` Modbus + `:8080` web      |
| `mon_net`  | 10.10.9.0/24  | siem `.10` = Kibana 5601 + Logstash 5044, log-shipper `.20`             |

Docker owns `.253` on every bridge (host side). Firewalls own the `.1` router address
endpoints point at. `del-default` removes the default route on OT hosts and the jumphost.

## Firewalls — the ONLY multi-homed containers

- **fw1** `corp(10.10.1.1) <-> dmz(10.10.2.1)`, nftables default **DROP**
  - allows `corp -> jumphost:22`
  - allows `corp -> guacamole:8080`
  - drop + log, prefix `FW1-DROP ` (NFLOG **group 1**)
- **fw2** `dmz(10.10.2.254) <-> ot(10.10.3.1)`, nftables default **DROP**
  - allows `jumphost -> hmi:1880`
  - allows `jumphost -> plc:8080`
  - allows `guacamole -> hmi:1880`
  - **Modbus 502 NEVER crosses fw2.**
  - **OT may never initiate outbound.**
  - drop + log, prefix `FW2-DROP ` (NFLOG **group 2**); OT-initiated egress logged with
    prefix `FW2-DROP-EGRESS ` (group 2).

## Users

| User        | Shell                  | PermitOpen            | Auth                                   |
|-------------|------------------------|-----------------------|----------------------------------------|
| `operator1` | nologin (forward-only) | hmi:1880              | CA cert + TOTP                         |
| `engineer1` | nologin (forward-only) | hmi:1880, plc:8080    | CA cert + TOTP                         |
| `vendor1`   | nologin (forward-only) | plc:8080              | CA cert + TOTP, **JIT 1h**             |
| `admin1`    | recorded shell (tlog)  | **no OT forwarding**  | CA cert + TOTP, sudo on jumphost only  |

Auth order: **CA-signed SSH certificate AND TOTP, in that order**. No passwords.

## Exact shared strings (detection depends on these byte-for-byte)

```
JIT grant:  JIT-GRANT user=<u> ticket=<t> mins=<m> approver=<a> exp=<epoch>
JIT revoke: JIT-REVOKE user=<u> pid=<n> reason=window_ended      (manual = reason=manual)
auditd keys: execve -> -k exec ;  /tmp agent sockets -> -w /tmp -k sshsock
SIEM index: otgw-*
attack marker doc: event_type:attack_marker scenario:NN
```

## Log paths (shipped to the SIEM via READ-ONLY volumes — no network path from app zones into mon_net)

```
logs/jumphost/auth.log
logs/jumphost/audit.log
logs/jumphost/tlog/*.json
logs/fw1/fw.log
logs/fw2/fw.log
logs/guacamole/guacd.log
```

## Safety

- OpenPLC tank program clamps level **0–100%**; attacks use safe values only.
- All secrets are lab-only placeholders in `.env.example` / `secrets/` — never anything real.

## Repo layout

```
compose.yaml            # root, pulls each part in via `include`
.env.example            # every IP/port/user above
infra/ (fw, endpoint, hmi, plc)   gateway-alt/ (guacamole)
jumphost/   ca/
attacks/   monitoring/   integration/   docs/   samples/
```

Each top folder also has a `compose.dev.yaml` that runs standalone against stand-ins.

## Build order & gates

- **STEP 0** Scaffold — tree, `.env.example`, `docs/CONTRACT.md`, root `compose.yaml` stubs, `samples/`.
- **TRACK A** Infra & OT. GATE A: infra up; nmap attacker→10.10.3.x all filtered; FW2-DROP counter increments; tcpdump shows nothing reaches PLC; IPv6 off.
- **TRACK B** Identity & jump host. GATE B: operator1 cert+TOTP reaches HMI through fw2; wrong code denied; expired cert denied with no TOTP prompt; tunnel past JIT window killed within ~60s + JIT-REVOKE.
- **TRACK C** Offense, Detection & Governance. GATE C: `run_all.sh` shows prevented=yes AND detected=yes for all 11; heartbeat rule fires when a source is silenced.
- **FINAL** wire root compose, full lab up, run `run_all.sh`, write `docs/STATUS.md`.
