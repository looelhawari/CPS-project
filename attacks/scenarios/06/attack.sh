#!/usr/bin/env bash
# S6 — Stolen private key reused after its certificate expired.
# Control: certificates valid only for the approved window. Expect: rejected.
SCEN=S6; . "$(dirname "$0")/../_lib.sh"
echo "[$SCEN] mint an EXPIRED operator1 cert (stolen key) and try to log in..."
# The comment used to claim the CA bench "pre-issues" this cert. It did not: the
# files /ca-keys/operator1exp{,-cert.pub} never existed, so the login failed for
# having NO KEY AT ALL, and the scenario then reported "expired cert rejected" —
# a prevention it never demonstrated (identical to EI-001 on S7). Fixed by minting
# the cert inline, exactly as S7 does, and guarding it with a precondition.
#
# NOTE on the invocation: the CA image's ENTRYPOINT is already ["/bin/bash"], so
# the arguments must be the bash FLAGS only (`run --rm ca -lc '...'`). Passing
# `ca bash -lc` yields `/bin/bash bash -lc` and dies silently.
$COMPOSE -f ca/compose.ca.yaml run --rm ca -lc '
  ssh-keygen -t ed25519 -f /ca/keys/operator1exp -N "" -q 2>/dev/null || true
  ssh-keygen -s /ca/user_ca -I operator1-expired -n operator1 \
    -V 20200101000000:20200101010000 /ca/keys/operator1exp.pub' >/dev/null 2>&1

# PRECONDITION. Without the expired cert this scenario exercises nothing. Fail the
# run rather than launder a setup failure into a prevention claim.
if [ ! -s ca/store/keys/operator1exp ] || [ ! -s ca/store/keys/operator1exp-cert.pub ]; then
  echo "[$SCEN] SETUP FAILED: the expired operator1 cert was not minted."
  echo "  Without it this scenario does not exercise certificate validity at all."
  echo "  Re-run the CA step without output suppression to see why."
  exit 2
fi
# Evidence: the control under test is certificate VALIDITY, not some incidental
# misconfiguration. Principal and signing CA must be correct, only the window wrong.
echo "  expired cert minted; this is what the jump host will be shown:"
ssh-keygen -L -f ca/store/keys/operator1exp-cert.pub 2>/dev/null \
  | grep -A1 -E "Key ID:|Signing CA:|Valid:|Principals:" \
  | grep -vE "^--$|Public key:" | sed 's/^ */    /'
RES=$(at "
  printf '@cert-authority 10.10.2.10,jumphost %s\n' \"\$(cut -d' ' -f1,2 /ca-pub/host_ca.pub)\" > /tmp/kh
  O='-o UserKnownHostsFile=/tmp/kh -o StrictHostKeyChecking=yes -o ConnectTimeout=8 -o NumberOfPasswordPrompts=1'
  CODE=\$(oathtool --totp -b ${TOTP_SEED_OPERATOR1:-JBSWY3DPEHPK3PXP})
  sshpass -P 'erification code' -p \"\$CODE\" ssh \$O -i /ca-keys/operator1exp -o CertificateFile=/ca-keys/operator1exp-cert.pub operator1@$JUMPHOST 'echo GOT_SHELL' 2>&1 || true")
echo "$RES" | sed 's/^/  /' | tail -3
echo "$RES" | grep -q 'GOT_SHELL' && worked "expired certificate was accepted"
blocked "expired certificate rejected at publickey (before PAM)"
