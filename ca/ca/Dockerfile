# ca/ca/Dockerfile (owner: M2) — the air-gapped Certificate Authority.
# Runs with network_mode: none. The CA private keys live only in the ./ca/store
# volume on the host, never on the jump host, so a compromised jump host cannot
# mint new access.
FROM alpine:3.20
RUN apk add --no-cache openssh-keygen bash coreutils
COPY setup_ca.sh enroll_key.sh sign_access.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/*.sh
WORKDIR /ca
# Idle by default; operators `docker compose run` the scripts explicitly.
ENTRYPOINT ["/bin/bash"]
