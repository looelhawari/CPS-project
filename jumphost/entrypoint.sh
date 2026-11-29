#!/bin/bash
# jumphost/entrypoint.sh (owner: M2)
set -u

echo "[jumphost] applying routes (corp via fw1, OT via fw2, no default)"
. /opt/route-init.sh 2>/dev/null || true
ip route 2>/dev/null | sed 's/^/[jumphost] route: /'

# --- CA material (sneakernet via the read-only /ca-pub volume; no network path) ---
# The user CA PUBLIC key authorizes certs; the host key+cert let clients trust us.
# The user CA PRIVATE key never reaches this host (it stays in the ca container).
if [ -f /ca-pub/user_ca.pub ]; then
    cp /ca-pub/user_ca.pub /etc/ssh/user_ca.pub
    echo "[jumphost] installed TrustedUserCAKeys from CA store"
else
    echo "[jumphost] WARN: /ca-pub/user_ca.pub missing — cert auth will fail until CA init runs"
fi
if [ -f /ca-pub/ssh_host_ed25519_key ] && [ -f /ca-pub/ssh_host_ed25519_key-cert.pub ]; then
    cp /ca-pub/ssh_host_ed25519_key /etc/ssh/ssh_host_ed25519_key
    cp /ca-pub/ssh_host_ed25519_key.pub /etc/ssh/ssh_host_ed25519_key.pub 2>/dev/null || true
    cp /ca-pub/ssh_host_ed25519_key-cert.pub /etc/ssh/ssh_host_ed25519_key-cert.pub
    chmod 600 /etc/ssh/ssh_host_ed25519_key
    echo "[jumphost] installed CA-signed host key + certificate"
else
    # Fallback so sshd can still start on the standalone dev bench.
    [ -f /etc/ssh/ssh_host_ed25519_key ] || ssh-keygen -t ed25519 -f /etc/ssh/ssh_host_ed25519_key -N '' -q
    sed -i 's#^HostCertificate#\#HostCertificate#' /etc/ssh/sshd_config
    echo "[jumphost] WARN: no CA host cert — generated a plain host key (dev fallback)"
fi

touch /etc/ssh/revoked_keys
mkdir -p /etc/jit /var/log/jumphost/tlog
[ -f /etc/jit/grants.csv ] || echo "user,ticket,start,end,approver" > /etc/jit/grants.csv
# The CA writes JIT-GRANT lines to the shared jit.log; stream them into auth.log
# so the SIEM sees grants (revokes are written to auth.log directly by the reaper).
touch /etc/jit/jit.log
( tail -F /etc/jit/jit.log >> /var/log/jumphost/auth.log 2>/dev/null & )

# --- Deterministic TOTP enrolment from the lab seeds in the environment ---
# Writing the google-authenticator file directly (instead of the interactive tool)
# makes codes reproducible so attacker scripts (oathtool) and tests can log in.
enroll() {  # $1=user  $2=base32_seed
    local u="$1" seed="$2" home="/home/$1"
    [ -n "$seed" ] || { echo "[jumphost] no seed for $u, skipping"; return; }
    mkdir -p "$home"
    {
        echo "$seed"
        echo '" RATE_LIMIT 3 30'
        echo '" WINDOW_SIZE 3'
        echo '" DISALLOW_REUSE'
        echo '" TOTP_AUTH'
    } > "$home/.google_authenticator"
    chown "$u:$u" "$home/.google_authenticator" 2>/dev/null || true
    chmod 600 "$home/.google_authenticator"
    echo "[jumphost] enrolled TOTP for $u"
}
enroll operator1 "${TOTP_SEED_OPERATOR1:-}"
enroll engineer1 "${TOTP_SEED_ENGINEER1:-}"
enroll vendor1   "${TOTP_SEED_VENDOR1:-}"
enroll admin1    "${TOTP_SEED_ADMIN1:-}"

# --- Logging: the shipped auth.log is a REAL file in the volume (NOT a symlink;
#     a symlink's target would not exist inside the log-shipper container). sshd
#     and PAM log via syslog, so we run rsyslog to write authpriv -> auth.log in
#     proper syslog format (the grok the SIEM uses). `sshd -e` is NOT used because
#     -e replaces syslog with stderr and would drop the PAM/TOTP lines entirely.
AUTHLOG=/var/log/jumphost/auth.log
# A previous image version left a symlink here in the persistent volume; replace
# it with a REAL file so the log-shipper (which has no /var/log/auth.log) can read it.
[ -L "$AUTHLOG" ] && rm -f "$AUTHLOG"
touch "$AUTHLOG" /var/log/jumphost/audit.log
cat > /etc/rsyslog.conf <<'RS'
module(load="imuxsock")
$FileCreateMode 0644
# Traditional syslog format "Mon DD HH:MM:SS host tag: msg" so the SIEM grok
# (%{SYSLOGTIMESTAMP} %{HOSTNAME} sshd[pid]: ...) extracts src_ip/user/etc.
$ActionFileDefaultTemplate RSYSLOG_TraditionalFileFormat
*.*  action(type="omfile" file="/var/log/jumphost/auth.log")
RS
rsyslogd 2>/dev/null || service rsyslog start >/dev/null 2>&1 || true
echo "[jumphost] rsyslog -> $AUTHLOG"

# --- auditd (best-effort: the kernel audit netlink may be unavailable in WSL2) ---
if auditctl -s >/dev/null 2>&1 || service auditd start >/dev/null 2>&1; then
    augenrules --load >/dev/null 2>&1 || auditctl -R /etc/audit/rules.d/ot.rules >/dev/null 2>&1 || true
    # Mirror audit events into the shipped file.
    ( tail -F /var/log/audit/audit.log >> /var/log/jumphost/audit.log 2>/dev/null & )
    echo "[jumphost] auditd started"
else
    echo "[jumphost] WARN: auditd/kernel-audit unavailable (WSL2); starting inotify fallback"
    # Userspace substitute for `-w /tmp -k sshsock`: emit a contract-shaped audit
    # line whenever an ssh agent-socket path under /tmp is created/opened/accessed.
    # This is what detects the agent-socket hunt in scenario 5 when auditd cannot run.
    (
      inotifywait -m -r -q -e open -e create -e access --format '%w%f' /tmp 2>/dev/null \
      | grep --line-buffered -E 'ssh-|agent' \
      | while read -r p; do
          printf '%s jumphost audit: type=PATH msg=audit(%s:1): item=0 name="%s" nametype=NORMAL key="sshsock"\n' \
            "$(date '+%b %e %H:%M:%S')" "$(date +%s)" "$p" >> /var/log/jumphost/audit.log
        done
    ) &
    echo "[jumphost] inotify sshsock watcher started"
fi

# --- fail2ban (attack #2 network-layer cap) ---
( fail2ban-server -xf -b >/dev/null 2>&1 & ) && echo "[jumphost] fail2ban started" || true

# --- session reaper (attack #11) ---
( /usr/local/bin/reaper.sh & ) && echo "[jumphost] session reaper started"

echo "[jumphost] starting sshd (cert + TOTP only; logs via syslog -> auth.log)"
# No -e: sshd logs to syslog (authpriv) so rsyslog writes them to the shipped
# auth.log in the format the SIEM grok expects.
exec /usr/sbin/sshd -D
