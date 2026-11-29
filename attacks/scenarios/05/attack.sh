#!/usr/bin/env bash
# S5 — SSH agent-forwarding hijack. Control: AllowAgentForwarding no -> no
# SSH_AUTH_SOCK is ever created, so there is nothing to steal. The auditd /tmp
# watch (-k sshsock; inotify fallback on WSL2) fires on the hunt itself.
SCEN=S5; . "$(dirname "$0")/../_lib.sh"
echo "[$SCEN] (simulated root on jump host) hunt for forwarded agent sockets..."
# Server policy must forbid agent forwarding (the prevention).
POL=$(jh "sshd -T 2>/dev/null | grep -i allowagentforwarding" | tr -d '\r')
echo "  policy: ${POL:-unknown}"
# The hunt: look for real agent sockets (there are none), then touch/access a
# decoy socket path to exercise the /tmp sshsock watch (the detection signal).
jh "ls -la /tmp 2>/dev/null | grep -i ssh || true
    mkdir -p /tmp/ssh-DECOY 2>/dev/null; : > /tmp/ssh-DECOY/agent.1337 2>/dev/null
    ls -la /tmp/ssh-DECOY/ >/dev/null 2>&1; cat /tmp/ssh-DECOY/agent.1337 >/dev/null 2>&1; echo hunted" | sed 's/^/  /'
REAL=$(jh "ls -d /tmp/ssh-*/agent.* 2>/dev/null | grep -v DECOY | wc -l" | tr -d '[:space:]')
echo "  real forwarded agent sockets found: ${REAL:-0}"
if [ "${REAL:-0}" -gt 0 ] || echo "$POL" | grep -qi 'allowagentforwarding yes'; then
  worked "a forwarded agent socket exists / agent forwarding allowed"
fi
blocked "no agent socket present (AllowAgentForwarding no); nothing to hijack"
