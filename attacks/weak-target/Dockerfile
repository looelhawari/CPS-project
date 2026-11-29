# attacks/weak-target/Dockerfile (owner: M3) — the "before" box: deliberately
# everything the hardened jump host is NOT (password SSH, all forwarding, root
# login, no MFA). M3 attacks this on Day 1 without waiting for M2's real host.
FROM ubuntu:22.04
RUN apt-get update && apt-get install -y --no-install-recommends \
        openssh-server && mkdir /run/sshd && rm -rf /var/lib/apt/lists/*
# Weak accounts (lab-only passwords mirrored in .env.example).
RUN useradd -m -s /bin/bash operator1 && echo 'operator1:Password1' | chpasswd && \
    useradd -m -s /bin/bash admin1    && echo 'admin1:admin123'    | chpasswd
# Intentionally weak sshd: passwords on, all forwarding on, root login on.
RUN sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication yes/' /etc/ssh/sshd_config && \
    sed -i 's/^#\?AllowAgentForwarding.*/AllowAgentForwarding yes/'     /etc/ssh/sshd_config && \
    sed -i 's/^#\?AllowTcpForwarding.*/AllowTcpForwarding yes/'         /etc/ssh/sshd_config && \
    printf '\nPermitRootLogin yes\nGatewayPorts yes\nPermitOpen any\n'  >> /etc/ssh/sshd_config
EXPOSE 22
CMD ["/usr/sbin/sshd","-D","-e"]
