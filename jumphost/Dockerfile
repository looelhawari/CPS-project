# jumphost/Dockerfile (owner: M2) — hardened SSH jump host.
FROM debian:12-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
        openssh-server libpam-google-authenticator \
        tlog auditd fail2ban iproute2 procps iptables \
        rsyslog inotify-tools ca-certificates && \
    rm -rf /var/lib/apt/lists/*

RUN mkdir -p /var/run/sshd /var/log/jumphost/tlog /etc/ssh/principals /etc/jit /ca-pub

# Forward-only accounts: no shell, exist only to hold a tunnel. A stolen session
# cannot become command execution — it can only open the one PermitOpen target.
RUN groupadd fwd-only && \
    for u in operator1 engineer1 vendor1; do \
        useradd -m -s /usr/sbin/nologin -G fwd-only "$u"; \
    done && \
    # admin1 gets a RECORDED shell (tlog) + sudo on the jump host only.
    useradd -m -s /usr/bin/tlog-rec-session admin1 && adduser admin1 sudo

COPY sshd_config /etc/ssh/sshd_config
COPY pam.sshd /etc/pam.d/sshd
COPY principals/ /etc/ssh/principals/
COPY tlog-rec-session.conf /etc/tlog/tlog-rec-session.conf
COPY audit.rules /etc/audit/rules.d/ot.rules
COPY jail.local /etc/fail2ban/jail.local
COPY route-init.sh /opt/route-init.sh
COPY reaper.sh /usr/local/bin/reaper.sh
COPY revoke.sh /usr/local/bin/revoke.sh
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /opt/route-init.sh /usr/local/bin/reaper.sh /usr/local/bin/revoke.sh /entrypoint.sh

EXPOSE 22
ENTRYPOINT ["/entrypoint.sh"]
