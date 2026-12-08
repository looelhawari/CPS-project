#!/usr/bin/env bash
# integration/demo.sh — LIVE DEMO driver for the discussion.
# Run it, then press Enter between steps while you explain each one.
#   bash integration/demo.sh
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'
cd "$(dirname "$0")/.."
if docker compose version >/dev/null 2>&1; then DC="docker compose"; else DC="docker-compose"; fi
DC="$DC -f compose.yaml"
line(){ printf '\n\033[1;36m============================================================\033[0m\n'; }
say(){ printf '\033[1;33m%s\033[0m\n' "$*"; }
pause(){ printf '\n\033[1;32m>> press Enter: %s\033[0m'  "$1"; read -r _; }

line; say "RAILWAY OT ZERO-TRUST GATEWAY — LIVE DEMO"
bash scripts/host_fw_setup.sh >/dev/null 2>&1   # ensure the host firewall rule is set
# Clear any fail2ban ban from an earlier run so the legit-login demo works, and
# make sure the user certs are fresh (not expired from an earlier session).
$DC exec -T jumphost sh -c 'fail2ban-client unban --all >/dev/null 2>&1; true' 2>/dev/null
for u in operator1 engineer1 admin1 vendor1; do
  docker-compose -f ca/compose.ca.yaml run --rm ca /usr/local/bin/enroll_key.sh "$u" 720 >/dev/null 2>&1
done

pause "1) Show the whole lab is running (corp, 2 firewalls, DMZ gateway, railway OT: OCC+SEC+ILK, SIEM)"
$DC ps --format 'table {{.Service}}\t{{.Status}}' 2>/dev/null

pause "2) SEGMENTATION — attacker on CORP tries to reach OT directly"
line; say "nmap from attacker(10.10.1.66) straight at the OT hosts:"
$DC exec -T attacker nmap -Pn -p 502,1880,8080 10.10.3.10 10.10.3.20 2>/dev/null | grep -E 'report|open|filtered|Nmap done'
say "--> every port FILTERED. Now prove the packet DIES AT THE FIREWALL (positive proof):"
$DC exec -T fw1 sh -c 'nft list chain inet filter forward | grep FW1-DROP' 2>/dev/null
$DC exec -T fw1 sh -c 'tail -2 /var/log/fw/fw.log' 2>/dev/null

pause "3) DIRECT BYPASS blocked — curl corp -> OCC times out"
$DC exec -T attacker sh -c 'curl -m6 -s -o /dev/null -w "corp->OCC direct = %{http_code}\n" http://10.10.3.10:1880/ || echo "corp->OCC direct = BLOCKED (timeout)"' 2>/dev/null

pause "4) LEGIT ACCESS — operator1 logs in with CA CERT + TOTP and reaches the OCC through the jump host"
$DC exec -T attacker sh -c "printf '@cert-authority 10.10.2.10,jumphost %s\n' \"\$(cut -d' ' -f1,2 /ca-pub/host_ca.pub)\" > /tmp/kh; pkill -f operator1@ 2>/dev/null; true" 2>/dev/null
$DC exec -d attacker sh -c "CODE=\$(oathtool --totp -b JBSWY3DPEHPK3PXP); sshpass -P 'erification code' -p \"\$CODE\" ssh -o UserKnownHostsFile=/tmp/kh -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes -i /ca-keys/operator1 -o CertificateFile=/ca-keys/operator1-cert.pub -L 19999:10.10.3.10:1880 -N operator1@10.10.2.10 >/tmp/demo 2>&1" 2>/dev/null
sleep 6
say "operator1 presented a CA-signed certificate AND a TOTP code, then forwarded ONLY the OCC on 1880:"
$DC exec -T attacker sh -c 'curl -s -m6 http://127.0.0.1:19999/ -o /dev/null -w "OCC through the jump-host tunnel = %{http_code}  (200 = reached the real control room)\n"' 2>/dev/null
$DC exec -T attacker sh -c 'pkill -f operator1@ 2>/dev/null; true' 2>/dev/null

pause "5) MODBUS 502 NEVER crosses fw2 — the railway OT speaks HTTP only; 502 is used nowhere and is dropped"
$DC exec -T jumphost sh -c 'timeout 5 bash -c "exec 3<>/dev/tcp/10.10.3.20/502" 2>&1 && echo "502 OPEN" || echo "jumphost->PLC:502 = BLOCKED by fw2 (Modbus stays inside OT)"' 2>/dev/null
$DC exec -T fw2 sh -c 'grep -m1 "DPT=502" /var/log/fw/fw.log' 2>/dev/null | sed 's/^/  fw2 drop log: /'

pause "6) THE HEADLINE — Unauthorised Railway Engineering Command (two layers)"
line; say "Trains are moving. An unauthorised engineering user tries to reach a railway control"
say "resource. Layer 1 (gateway): the Zero-Trust gateway refuses/confines them (scenarios 15/16)."
say "Layer 2 (safety): a separate command that IS permitted but UNSAFE is refused by the"
say "interlocking engine for violating an invariant (scenarios 13/14/17). ELK records the"
say "security event; the OCC shows the operational refusal. Two independent layers, end to end."
$DC exec -T attacker sh -c 'echo "  (run attacks/scenarios/15 + 13 live from the Attack Console at http://127.0.0.1:8095/)"' 2>/dev/null

pause "7) THE SCORE — 18 attacks, scored on TWO separate scorecards (never merged)"
line; say "Cybersecurity scorecard (gateway/network/auth/resource) and the operational-safety"
say "scorecard (interlocking invariants) are kept apart on purpose — safety and security are"
say "not one number. See integration/results/<tag>/scorecard_cyber.csv and scorecard_safety.csv."
column -s, -t integration/results/latest.csv 2>/dev/null || cat integration/results/latest.csv

line; say "Kibana dashboard:  http://127.0.0.1:5601   ->  Dashboards  ->  'OT Gateway — Security Monitoring'"
say "DONE."
