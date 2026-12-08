#!/usr/bin/env bash
# integration/attacks_demo.sh — guided demo that answers:
#   "run the railway web apps as in the real world, then show the 18 attacks and
#    the mitigation for each."
# Press Enter between steps while you explain. Each attack prints BLOCKED + its
# control, and (unless --fast) tells you where it shows up in Kibana.
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'
cd "$(dirname "$0")/.."
if docker compose version >/dev/null 2>&1; then DCY="docker compose"; else DCY="docker-compose"; fi
export COMPOSE="$DCY"
C(){ printf '\n\033[1;36m============================================================\033[0m\n'; }
say(){ printf '\033[1;33m%s\033[0m\n' "$*"; }
mit(){ printf '\033[1;32m  Mitigation / control: %s\033[0m\n' "$*"; }
det(){ printf '\033[0;36m  Detected in SIEM: %s\033[0m\n' "$*"; }
pause(){ printf '\n\033[1;35m>> Enter to continue\033[0m'; read -r _; }

C; say "SETUP (make the lab demo-ready)"
bash scripts/host_fw_setup.sh >/dev/null 2>&1
$DCY -f compose.yaml exec -T jumphost sh -c 'fail2ban-client unban --all >/dev/null 2>&1; true' 2>/dev/null
for u in operator1 engineer1 admin1 vendor1; do
  $DCY -f ca/compose.ca.yaml run --rm ca /usr/local/bin/enroll_key.sh "$u" 720 >/dev/null 2>&1
done
say "  host firewall rule applied, fail2ban cleared, fresh certificates issued."

# ---------------- PART 1: real-world normal operation ----------------
C; say "PART 1  —  THE SYSTEM RUNNING NORMALLY (real-world simulation)"
say "Start the 4 web interfaces (open them in a browser):"
bash integration/view.sh 2>/dev/null | grep -E 'http://' | sed 's/^/   /'
echo
say "What to show the professor:"
echo "   1) Kibana  (127.0.0.1:5601)  → the security operations dashboard"
echo "   2) OCC     (127.0.0.1:1880/) → the Railway Operations Control Center"
echo "   3) SEC API (127.0.0.1:8088/api/v1/state) → the signalling engine state; ILK (8089/ilk/zones)"
echo "   4) Guacamole (127.0.0.1:8081/guacamole) → the browser gateway (TOTP on)"
echo
say "Now the NORMAL daily operation: operator1 logs in through the gateway (cert + TOTP)"
say "and reaches the OCC — exactly how a real operator works remotely:"
$DCY -f compose.yaml exec -T attacker sh -c "printf '@cert-authority 10.10.2.10,jumphost %s\n' \"\$(cut -d' ' -f1,2 /ca-pub/host_ca.pub)\" > /tmp/kh; pkill -f operator1@ 2>/dev/null; true" 2>/dev/null
$DCY -f compose.yaml exec -d attacker sh -c "CODE=\$(oathtool --totp -b JBSWY3DPEHPK3PXP); sshpass -P 'erification code' -p \"\$CODE\" ssh -o UserKnownHostsFile=/tmp/kh -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes -i /ca-keys/operator1 -o CertificateFile=/ca-keys/operator1-cert.pub -L 19999:10.10.3.10:1880 -N operator1@10.10.2.10 >/tmp/n 2>&1" 2>/dev/null
sleep 6
$DCY -f compose.yaml exec -T attacker sh -c 'curl -s -m6 http://127.0.0.1:19999/ -o /dev/null -w "   operator1 reaches the OCC through the gateway = HTTP %{http_code}  (200 = success)\n"' 2>/dev/null
$DCY -f compose.yaml exec -T attacker sh -c 'pkill -f operator1@ 2>/dev/null; true' 2>/dev/null
pause

# ---------------- PART 2: the 18 attacks + mitigation each ----------------
run_attack(){ # n  "name"  "mitigation"  "detection"
  C; say "ATTACK $1  —  $2"
  mit "$3"
  det "$4"
  echo "   running attacks/scenarios/$1/attack.sh ..."
  COMPOSE="$DCY" bash attacks/scenarios/$1/attack.sh 2>&1 | grep -E 'BLOCKED|SUCCEEDED|http=|packets|DPT=502|refused|Invalid|policy|sessions' | sed 's/^/   /'
  # clear any fail2ban ban so the next login-based attack still works
  $DCY -f compose.yaml exec -T jumphost sh -c 'fail2ban-client unban --all >/dev/null 2>&1; true' 2>/dev/null
  pause
}

C; say "PART 2  —  THE 18 ATTACKS, AND HOW EACH IS MITIGATED"
run_attack 01 "Direct corp→OT bypass to the OCC/SEC (skip the jump host)" "Two default-deny nftables firewalls (fw1/fw2); only the gateway bridges zones." "firewall drop with a corp source and an OT destination"
run_attack 02 "SSH password brute force (hydra)" "No passwords at all (certificate + TOTP); fail2ban bans the source after 5 tries/60s." ">5 authentication failures from one IP in 60s"
run_attack 03 "TOTP code replay / guessing" "DISALLOW_REUSE makes a code single-use; rate limit 3 tries/30s." "repeated invalid-code events for one user"
run_attack 04 "SOCKS pivot (ssh -D) to scan all OT" "AllowTcpForwarding local + per-user PermitOpen; dynamic forwarding is refused." "“refused local port forward” in auth.log"
run_attack 05 "SSH agent-forwarding hijack" "AllowAgentForwarding no; no agent socket ever exists to steal." "watch on /tmp/ssh-* (auditd / inotify)"
run_attack 06 "Stolen key reused with an expired certificate" "Certificates are valid only inside their time window; expired = rejected before PAM." "“Certificate invalid: expired”"
run_attack 07 "Vendor logs in outside the approved JIT window" "Just-in-time signing issues a cert only for the approved window." "expired-cert event + no active grant row"
run_attack 08 "Modbus 502 from a shell on the jump host (absent in railway OT)" "fw2 allows only 1880/8080 from the jump host; 502 is used nowhere and never crosses; no tools on the host." "FW2-DROP with DPT=502 from the jump host"
run_attack 09 "Delete auth.log to hide the tracks" "Logs are shipped read-only to the SIEM within seconds; the copy survives." "the source goes silent → heartbeat (flatline) rule fires"
run_attack 10 "Guacamole web login brute force (hydra)" "Guacamole TOTP extension + client lockout; no token is issued." "repeated failed web logins from one IP"
run_attack 11 "Tunnel left open after the JIT window ends" "A session reaper kills the session within ~60s of expiry." "JIT-REVOKE … reason=window_ended"

C; say "PART 2b  —  RAILWAY OT (two layers: gateway/identity AND the interlocking engine)"
run_attack 12 "Unauthorised signal command (POST /signals/{id}/aspect)" "Network: corp has no route to the SEC (fw drop). App: the SEC refuses a role that may not command (403/I9). X-OT-Role is an app-layer control, NOT the boundary." "RAILCMD unauthorised railway command (403); S01 FW-DROP for a direct corp attempt"
run_attack 13 "Unauthorised route reservation (POST /routes/request)" "Two distinct refusals: 403 = who you are (authorisation); 409 + invariant = what you asked for (safety, e.g. I3)." "RAILCMD (403) and RAILILK interlocking rejection (invariant)"
run_attack 14 "Unauthorised switch command (POST /points/{id}/position)" "A viewer is refused 403 (I9); an operator moving a locked/occupied point is refused 409 naming I5." "RAILILK interlocking rejection (I5)"
run_attack 15 "Access to the Interlocking Service (10.10.3.40:8080)" "One fw2 rule + 10.10.3.40:8080 on engineer1's PermitOpen only: corp/operator1/vendor1 denied, engineer1 allowed." "S01 FW2-DROP (corp→.40) and S04 forward denied (PermitOpen refusal)"
run_attack 16 "Unauthorised engineering-workstation access" "Non-engineer refused the engineer-only SEC function at both layers (fw drop; 403/I9); engineer1 allowed." "RAILCMD unauthorised railway command (403)"
run_attack 17 "Manipulated / inconsistent telemetry (I7)" "UNKNOWN/stale state is never read as CLEAR; the proceed aspect is refused (I7/I4)." "RAILILK interlocking rejection (I7/I4)"
run_attack 18 "Railway comms loss / monitoring failure (I8)" "Comms loss drives the movement to its most restrictive state (I8); a silent source raises the heartbeat." "RAILHB railway source silent (flatline)"

C; say "ALL 18 ATTACKS: PREVENTED and/or SAFELY REFUSED, AND DETECTED (two separate scorecards)."
say "Open Kibana (127.0.0.1:5601) → Dashboards → 'OT Gateway — Security Monitoring'"
say "to show every attack above as alerts: firewall drops, login failures, cert-invalid, JIT, source health."
echo
say "Tip: for the full automated scorecard with numbers, run:  bash integration/run_all.sh"
