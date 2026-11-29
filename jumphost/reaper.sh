#!/usr/bin/env bash
# jumphost/reaper.sh (owner: M2) — the session reaper (attack #11 control).
# A certificate expiring does NOT close an already-open SSH session. Every 60s
# this kills the sessions of any user whose JIT window has passed and logs the
# EXACT contract line (M4 rule 11 matches it byte-for-byte):
#   JIT-REVOKE user=<u> pid=<n> reason=window_ended
set -uo pipefail
GRANTS="${GRANTS:-/etc/jit/grants.csv}"
INTERVAL="${REAPER_INTERVAL_SECONDS:-60}"

log() { logger -t jit "$1"; echo "$(date '+%b %d %H:%M:%S') jumphost jit: $1" >> /var/log/jumphost/auth.log; }

echo "[reaper] watching $GRANTS every ${INTERVAL}s"
while true; do
    if [ -f "$GRANTS" ]; then
        now=$(date +%s)
        # Latest window end per user (last grant row wins).
        awk -F, 'NF>=4 && $1!="user" {w[$1]=$4} END{for(u in w) print u, w[u]}' "$GRANTS" 2>/dev/null \
        | while read -r user end; do
            [ -n "$user" ] || continue
            case "$end" in ''|*[!0-9]*) continue;; esac
            if [ "$now" -gt "$end" ]; then
                # Each forward-only session is an sshd child owned by that user.
                pids=$(pgrep -u "$user" sshd 2>/dev/null || true)
                if [ -n "$pids" ]; then
                    oneline=$(echo "$pids" | tr '\n' ' ' | sed 's/ *$//')
                    echo "$pids" | xargs -r kill -TERM 2>/dev/null || true
                    for p in $pids; do
                        log "JIT-REVOKE user=${user} pid=${p} reason=window_ended"
                    done
                    echo "[reaper] killed $user sessions: $oneline"
                fi
            fi
        done
    fi
    sleep "$INTERVAL"
done
