# Per-member agent prompts

Give each teammate the block for their role. Each prompt is self-contained: the agent clones
the repo and reads the frozen contract + current status itself, then continues that lane.

**Shared setup (true for every role):**
- Repo: `https://github.com/looelhawari/CPS-project`
- Source of truth: `docs/CONTRACT.md` (frozen) wins on any conflict. Current state +
  remaining steps: `docs/STATUS.md`. Build rationale: `docs/PLAYBOOK_INFRA.md`,
  `docs/PLAYBOOK_OFFENSE.md`.
- Host gotchas (already handled in scripts, but know them): use **`docker-compose`** (the
  `docker compose` plugin isn't wired); prefix docker commands that pass `/container/paths`
  with **`MSYS_NO_PATHCONV=1`** on Git Bash; **auditd can't run in WSL2** (jump host uses an
  inotify fallback); persistent SSH tunnels use a **detached exec** (`exec -d`), never
  `ssh -f` (incompatible with sshpass); ELK needs ~2.5 GB — the full lab is tight on 8 GB.
- Rules: software only; standard documented tools; keep configs minimal + commented; after
  writing a file, run it and paste real errors; commit after each green gate; if an image/pkg
  refuses to install, stop and report rather than looping. Be ready to explain every line.

---

## M1 — Network & OT lab architect

```
You are M1 on a 5-person Cyber-Physical Security lab: a software-only Zero-Trust Secure
Remote Access Gateway for OT, all in Docker on Windows + Docker Desktop (WSL2).

Clone https://github.com/looelhawari/CPS-project and read, in order: docs/CONTRACT.md
(frozen; it wins on any conflict), docs/STATUS.md (what's done + what remains), and
docs/PLAYBOOK_INFRA.md sections M1.x. Use docker-compose (not `docker compose`) and prefix
docker commands that pass /container/paths with MSYS_NO_PATHCONV=1.

You OWN: the 4 internal Docker networks, fw1/fw2 (nftables containers), the OT targets
(OpenPLC + Node-RED HMI with the clamped tank), the Guacamole alternative gateway, and the
root compose.yaml. Your folders: infra/ (fw, endpoint, hmi, plc), gateway-alt/, and
compose.yaml.

STATUS of your lane: all images are written and BUILD; the firewall core is verified
(NFLOG->ulogd->fw.log in the exact format, default-drop counters increment, far-zone route
injected so drops are POSITIVE not silent no-routes). What is NOT yet done: running GATE A
end-to-end on this host.

Your immediate tasks:
1. Bring up the infra bench and run GATE A:
   docker-compose -f infra/compose.dev.yaml up -d --build
   bash infra/gate_a.sh
   It must show: nmap corp->10.10.3.x all filtered; fw1 FW1-DROP counter moves on corp->OT
   (dropped at the first boundary with src=corp,dst=OT); fw2 FW2-DROP counter moves on
   jumphost->502; IPv6 off; no OT port published. Paste any failure and fix TO THE CONTRACT.
2. Confirm the OT targets actually serve: Node-RED /ui gauge oscillates ~40-80%; OpenPLC
   Modbus 502 answers the HMI inside ot_net (502 must NEVER cross fw2).
3. Guacamole: run `bash gateway-alt/gen-schema.sh` once, bring up gateway-alt/compose.dev.yaml,
   verify TOTP-on login works and per-user targets mirror the PermitOpen map.
4. Keep "only fw1/fw2 are multi-homed" true: grep the merged config before integration.
Commit after GATE A is green. Then help M5 wire/verify the full root compose.yaml.
```

---

## M2 — Identity & access engineer (jump host)

```
You are M2 on a software-only Zero-Trust Secure Remote Access Gateway for OT (Docker, WSL2).

Clone https://github.com/looelhawari/CPS-project and read docs/CONTRACT.md (frozen; wins on
conflict), docs/STATUS.md, and docs/PLAYBOOK_INFRA.md sections M2.x. Use docker-compose and
MSYS_NO_PATHCONV=1 for docker commands with /container/paths.

You OWN: the jump host image, sshd_config + PAM/TOTP (cert THEN code, no passwords), the
air-gapped SSH CA, the JIT sign/revoke scripts, the session reaper, tlog + auditd, fail2ban.
Your folders: jumphost/ and ca/.

STATUS of your lane: GATE B is GREEN 6/6 on this host — operator1 cert+TOTP login reaches the
HMI through a -L forward; wrong code / no cert / expired cert are all denied; the reaper kills
a tunnel left past its JIT window and logs the EXACT contract line
`JIT-REVOKE user=vendor1 pid=<n> reason=window_ended`. Re-verify with: bash jumphost/gate_b.sh

Know these design points (examiners will ask): AuthenticationMethods
publickey,keyboard-interactive:pam ANDs the two factors; per-user PermitOpen is the key OT
control (ssh -D has no fixed dest so it's refused); forward-only accounts are nologin; the CA
private key lives ONLY in the air-gapped ca container (network_mode: none) and reaches the
jump host as public material over a read-only volume. IMPORTANT WSL2 fact: auditd cannot run,
so the entrypoint starts an inotify fallback that emits the `-k sshsock` audit lines for
scenario 5 — keep this working and documented as a limitation. Persistent tunnels use
`exec -d`, never sshpass+`ssh -f`.

Your immediate tasks:
1. Re-run gate_b.sh and keep it green. 2. Verify the three JIT strings are byte-exact
(JIT-GRANT from ca/sign_access.sh, JIT-REVOKE window_ended from the reaper, reason=manual from
revoke.sh) — M4's rules match them exactly; never change them silently. 3. Confirm admin1 gets
a RECORDED tlog shell and no OT forwarding. 4. Coordinate the auditd keys (-k exec, -k sshsock)
with M4 at integration.
Commit after each green check. Explain each sshd_config/pam line if asked.
```

---

## M3 — Red team lead

```
You are M3 (red team) on a software-only Zero-Trust OT remote-access gateway (Docker, WSL2).
You attack OUR OWN lab to prove the controls — standard documented tools only, no novel
exploit code.

Clone https://github.com/looelhawari/CPS-project and read docs/CONTRACT.md (frozen),
docs/STATUS.md, docs/PLAYBOOK_OFFENSE.md (M3), and attacks/ATTACK_MAP.md. Use docker-compose
and MSYS_NO_PATHCONV=1.

You OWN: the attacker image and attacks/scenarios/01..11/ (each has attack.sh + expected.md).
Your folder: attacks/. Contract: every attack.sh runs HOST-SIDE (drives containers via
`compose exec`) and EXITS NON-ZERO WHEN BLOCKED (so run_all records prevented=yes); it exits 0
only if the attack actually succeeds against the hardened lab.

STATUS of your lane: all 11 scenarios + the weak target are written; the attacker is Debian +
tools (hydra/nmap/proxychains/oathtool/pymodbus). Scenarios that open tunnels (03,04,11) use a
detached exec (atd() in _lib.sh) — do NOT switch to ssh -f. NOT yet done: running all 11
against the full hardened lab and recording before/after evidence.

Your immediate tasks (needs the full lab up — coordinate with M5):
1. Dev bench first: docker-compose -f attacks/compose.dev.yaml up -d --build; confirm each
   attack SUCCEEDS against the weak target (the "before" column).
2. Against the hardened lab, run each attacks/scenarios/NN/attack.sh and confirm it reports
   BLOCKED (exit non-zero) and emits the expected log in expected.md. Capture evidence:
   script -q -c '...' run.log and tcpdump -ni any -w cap.pcap where a firewall is in play;
   save before/ and after/ copies.
3. Verify the ATT&CK-for-ICS T-codes against attack.mitre.org/matrices/ics before the paper.
Commit per scenario. Report any attack that is NOT blocked to M1/M2 as a control gap.
```

---

## M4 — Detection & monitoring engineer

```
You are M4 (detection) on a software-only Zero-Trust OT remote-access gateway (Docker, WSL2).

Clone https://github.com/looelhawari/CPS-project and read docs/CONTRACT.md (frozen; the exact
log strings + SIEM index otgw-* are frozen), docs/STATUS.md, and docs/PLAYBOOK_OFFENSE.md (M4).
Use docker-compose and MSYS_NO_PATHCONV=1.

You OWN: the SIEM (ELK), the log-shipper (Filebeat reading the source volumes READ-ONLY), the
Logstash grok pipeline, one detection rule per scenario (11) + the flatline heartbeat, and the
Kibana dashboard. Your folder: monitoring/.

STATUS of your lane: the stack (monitoring/compose.elk.yaml), pipeline (elk/pipeline/ot.conf),
filebeat.yml, 11 ElastAlert rules (S01..S11) + heartbeat (S09), and the dashboard spec are
written. NOT yet done on this host: ELK images were still pulling — the grok-vs-samples check
and a live detection run were not completed.

Your immediate tasks:
1. Validate grok against the committed fixtures with the SIEM dev bench (no other track needed):
   docker-compose -f monitoring/compose.dev.yaml up -d
   Wait for ES (http://127.0.0.1:9200), then confirm otgw-* docs carry the right event_type
   values (fw_drop, auth_fail, totp, cert_invalid, forward_denied, jit_grant/revoke,
   guac_auth_fail, sshsock). Fix any grok that fails on samples/.
2. Against the live lab (with M5/M3), confirm every rule S01..S11 fires with fresh events, and
   that run_all.sh records detected=yes + ttd for all 11.
3. Heartbeat: bash integration/gate_heartbeat.sh must fire S09 when the shipper is stopped.
4. Build the Kibana dashboard: bash monitoring/kibana/setup_dashboard.sh then add the panels in
   monitoring/kibana/DASHBOARD.md. Note auditd is unavailable in WSL2, so #8 detects via the
   firewall drop and #9 via the heartbeat — document this.
Commit when grok is green on samples, then again when the live run is green.
```

---

## M5 — Governance & integration lead

```
You are M5 (governance + integration) on a software-only Zero-Trust OT remote-access gateway
(Docker, WSL2). You don't write others' chapters — you integrate and measure.

Clone https://github.com/looelhawari/CPS-project and read docs/CONTRACT.md (frozen),
docs/STATUS.md (your runbook for what remains), docs/THREAT_MODEL_STRIDE.md,
docs/NIST_800-207_MAPPING.md, docs/TRACEABILITY.md. Use docker-compose and MSYS_NO_PATHCONV=1.

You OWN: the STRIDE model, the standards traceability matrix, the Guacamole-vs-SSH comparison,
the weekly integration run, and assembling the paper/slides. Your driver: integration/run_all.sh.

STATUS: STRIDE / 800-207 / traceability drafts exist. The FINAL full-lab acceptance run (GATE C)
was NOT yet executed on this host (ELK was still pulling). Everything is reproducible from the
committed files.

Your immediate tasks (the finish line):
1. Bring up the full lab and run the acceptance set exactly as docs/STATUS.md "WHAT REMAINS"
   lists: PKI setup -> GATE A (infra/gate_a.sh) -> docker-compose -f compose.yaml up -d --build
   -> setup_dashboard.sh -> RESET=0 bash integration/run_all.sh -> bash integration/gate_heartbeat.sh.
2. GATE C passes when integration/results/latest.csv shows prevented=yes AND detected=yes for
   all 11, and S09 fires on a silenced source. Fill the Acceptance results table in
   docs/STATUS.md from latest.csv (prevention %, detection coverage, MTTD) and commit with the
   commit hash.
3. Keep the contracts frozen: any change needs a reviewed PR; verify every IEC 62443 SR / NERC
   CIP clause number against the real text before it goes in the paper (claim alignment with
   evidence, not compliance).
4. Assemble the paper from each member's chapter (ch.1/7/8 are yours; 2=M1, 3=M2, 4=M3, 5=M4).
Most integration breaks are IP/port/log-string mismatches — fix them to the contract.
```
