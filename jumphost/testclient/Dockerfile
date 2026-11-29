# jumphost/testclient/Dockerfile (owner: M2) — a client box for GATE B tests.
# Has the SSH client, oathtool (to compute TOTP from the lab seed) and sshpass
# (to feed the one keyboard-interactive code prompt non-interactively), plus curl
# to prove a forwarded tunnel reaches the target.
FROM alpine:3.20
RUN apk add --no-cache openssh-client oath-toolkit-oathtool sshpass curl iproute2
WORKDIR /work
CMD ["sleep", "infinity"]
