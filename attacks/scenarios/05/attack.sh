#!/usr/bin/env bash
# S5 — SSH agent-forwarding hijack. Control: AllowAgentForwarding no.
# A root attacker on the jump host hunts for a forwarded agent socket; with
# forwarding off, no SSH_AUTH_SOCK is ever created -> nothing to steal. The
# auditd /tmp watch (-k sshsock) fires on the hunt itself.
SCEN=S5; . "$(dirname "$0")/../_lib.sh"
echo "[$SCEN] (simulated root on jump host) search for /tmp/ssh-* agent sockets..."
# The search touches /tmp -> triggers the auditd sshsock watch (detection signal).
FOUND=$(jh "ls -d /tmp/ssh-* 2>/dev/null | wc -l" | tr -d '[:space:]')
jh "ls -la /tmp/ >/dev/null 2>&1; find /tmp -name 'agent.*' 2>/dev/null | head" | sed 's/^/  /'
# Also confirm the server policy denies agent forwarding.
POL=$(jh "sshd -T 2>/dev/null | grep -i allowagentforwarding")
echo "  policy: ${POL:-unknown}"
if [ "${FOUND:-0}" -gt 0 ]; then worked "a forwarded agent socket exists and is hijackable"; fi
blocked "no agent socket present (AllowAgentForwarding no); nothing to hijack"
