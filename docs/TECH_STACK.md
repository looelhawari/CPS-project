# Technology Stack & Libraries

Zero-Trust Secure Remote Access Gateway for OT — the complete software stack, with
exact versions as declared in the Dockerfiles and compose files. Everything is
software-only and reproducible; nothing requires licensed or proprietary tooling.

The lab runs as **17 containers across 4 segmented networks** (corp / dmz / ot / mon),
assembled with Docker Compose `include` fragments. The only paths between zones are the
two multi-homed firewall containers.

---

## 1. Platform & orchestration

| Technology | Version | Role |
|---|---|---|
| Docker Engine + Docker Compose | — | Container runtime; 17 services, 4 internal networks, shared read-only log volumes |
| Windows 11 + WSL2 | — | Host platform |
| Bash | — | All automation drivers (`run_all.sh`, `demo.sh`, `view.sh`, `host_fw_setup.sh`, per-attack scripts) |

## 2. Network segmentation & firewalls — `fw1`, `fw2` (Alpine 3.20)

| Package | Role |
|---|---|
| **nftables** | Default-deny (`policy drop`) stateful firewalls at the IT→DMZ and DMZ→OT boundaries |
| **ulogd + ulogd-json** | NFLOG drop logging (positive proof via per-rule counters) |
| **iproute2** | Routing between the multi-homed zones |
| **conntrack-tools** | Connection-state tracking |
| **tcpdump** | Packet capture / verification |

## 3. Secure jump host — the gateway (Debian 12-slim)

| Package | Role |
|---|---|
| **OpenSSH server** | The single enforced entry point; SSH **certificate** authentication (no passwords) |
| **libpam-google-authenticator** | **TOTP** second factor (RFC 6238) via `AuthenticationMethods publickey,keyboard-interactive` |
| **fail2ban** | Brute-force detection and banning (aggressive mode) |
| **auditd** | Host audit events |
| **tlog** | Recorded admin shell session (`admin1`) |
| **rsyslog** | Ships `auth.log` to the SIEM in traditional format |
| **inotify-tools** | auditd fallback (the WSL2 kernel blocks auditd in-container) |
| **iptables** | Supplemental host-side rules |

Forward-only accounts (`operator1`, `engineer1`, `vendor1`) use `/usr/sbin/nologin` and exist
only to hold a least-privilege `PermitOpen` tunnel; a stolen session cannot become a shell.

## 4. Air-gapped Certificate Authority (Alpine 3.20)

| Package | Role |
|---|---|
| **openssh-keygen + bash + coreutils** | Offline `ssh-keygen` CA that signs time-limited user/host certificates (just-in-time access) |

## 5. Browser-based gateway — alternative path

| Technology | Version | Role |
|---|---|---|
| **Apache Guacamole** (`guacamole` + `guacd`) | 1.5.5 | Clientless SSH-in-the-browser gateway, TOTP enabled |
| **PostgreSQL** | 16 | Guacamole authentication / connection store |
| **alpine/socat** | 3.20 | Return-route sidecar so Guacamole can reach back to the corp zone |

## 6. OT devices (the physical process)

| Device | Stack | Notes |
|---|---|---|
| **PLC** | Python 3.11-slim + **pymodbus 3.6.9** (Modbus TCP :502) + stdlib `http.server` web dashboard | Executes the control logic of `tank.st` (IEC 61131-3); hysteresis + hard 0–100 % clamp. OpenPLC_v3 build attempted (`Dockerfile.openplc`) but its source deps don't build on the host, so pymodbus runs the identical semantics. |
| **HMI** | **Node-RED 3.1** — core nodes only (`http in/response`, `template`, `http request`, `function`) | Live SVG tank gauge; no contrib modules, for a reliable build. |

**Industrial protocol:** Modbus TCP (port 502) — intentionally unauthenticated/unencrypted, kept inside OT.

## 7. SIEM / monitoring — Elastic Stack 8.14.3

| Technology | Version | Role |
|---|---|---|
| **Elasticsearch** | 8.14.3 | Log store (`otgw-*` index) |
| **Logstash** | 8.14.3 | Ingest + grok parsing of firewall / auth / app logs |
| **Kibana** | 8.14.3 | "OT Gateway — Security Monitoring" dashboard |
| **Filebeat** | 8.14.3 | Read-only log shipper (logs leave sources before an attacker can touch them) |
| **ElastAlert2** (jertel) | 2.21.0 | Detection rules + flatline heartbeat (source-silence alert) |

## 8. Firewall Control Console — 5th dashboard (Python 3.12-slim)

| Package | Role |
|---|---|
| **docker SDK for Python** (`docker>=7,<8`) | Drives `nftables` in fw1/fw2 through the Docker management API — an out-of-band admin plane with **no network path into any security zone** |
| stdlib `http.server` | Serves the live dashboard, `/api` (JSON) and `/cmd` (reversible policy toggles) |

## 9. Offense / red team (Debian 12-slim)

| Package | Role |
|---|---|
| **nmap** | Segmentation / port scanning |
| **hydra** | Credential brute-force (SSH, Guacamole login) |
| **proxychains4** | SOCKS pivot attempts |
| **ncat / netcat-traditional** | Raw connection probes |
| **python3-scapy** | Packet crafting |
| **pymodbus 3.6.9** | Scriptable Modbus client (register read/write attempts) |
| **oathtool** | Generates TOTP codes for legitimate-login simulation |
| **sshpass** | Non-interactive SSH for attack automation |
| **jq, curl, iproute2, iputils-ping** | Scripting helpers |

A `weak-target` box (Ubuntu 22.04) provides an insecure baseline for comparison.

## 10. Supporting endpoints

| Container | Stack |
|---|---|
| **corp-ws / endpoint** | Alpine 3.20 + iproute2, curl, bind-tools |
| **scanner** | Alpine 3.20 + nmap, iproute2, curl, bind-tools |
| **testclient** | Alpine 3.20 + openssh-client, oath-toolkit (oathtool), sshpass, curl |

## 11. Launcher & deliverables (tooling, not part of the runtime)

| Technology | Version | Role |
|---|---|---|
| **C# / csc.exe (.NET Framework 4.0)** | — | Compiles `OT_Gateway.exe` — the one-button launcher |
| Windows batch (`.bat`) | — | Double-clickable fallback launcher |
| Git Bash (Git for Windows) | — | Runs the lab commands the launcher invokes |
| **pptxgenjs** | 4.0.1 | Generates the PowerPoint presentation |
| **docx** | 9.16.2 | Generates the Word report |
| **Playwright (Python)** + Chromium | — | Captures the web-app evidence screenshots |

## 12. Standards & frameworks referenced (methodology, not libraries)

- **NIST SP 800-207** — Zero Trust Architecture
- **IEC 62443-3-3** — Industrial communication network security
- **NERC CIP-005** — Electronic Security Perimeters / remote access
- **Purdue Enterprise Reference Architecture** — the jump host as the Level 3.5 IT/OT boundary
- **MITRE ATT&CK for ICS** — attack technique mapping
