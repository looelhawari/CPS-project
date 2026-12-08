#!/usr/bin/env bash
# attacks/scenarios/_lib.sh (owner: M3) — shared helpers for every scenario.
# Scenarios run HOST-SIDE and drive the right container with `compose exec`,
# exactly like the blueprint's per-scenario commands. Each attack.sh must exit
# NON-ZERO when the attack is BLOCKED (so run_all.sh records prevented=yes) and
# ZERO only if the attack actually succeeds against the hardened lab.
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'
if docker compose version >/dev/null 2>&1; then COMPOSE="${COMPOSE:-docker compose}"; else COMPOSE="${COMPOSE:-docker-compose}"; fi
# Default to the root lab (compose.yaml). run_all.sh may export COMPOSE with -f.
DC="$COMPOSE"

# Target map (frozen contract). The two OT slots are REUSED in place for the
# railway migration: .10 = OCC (was the HMI slot), .20 = SEC (was the PLC slot).
# The old names HMI/PLC are kept so the gateway/auth scenarios (1-11) read the
# same; OCC/SEC are the railway-facing aliases used by scenarios 12-18.
JUMPHOST=10.10.2.10 ; GUAC=10.10.2.20
HMI=10.10.3.10 ; PLC=10.10.3.20
OCC=$HMI          # Railway OCC          10.10.3.10:1880 (static pages + /api proxy)
SEC=$PLC          # Signalling Eqpt Ctrl 10.10.3.20:8080 (REST/SSE engine)
RAIL_ILK=10.10.3.40   # Interlocking Monitoring Service :8080 (read-only, engineer1)
ATTACKER=10.10.1.66
SEC_API="/api/v1" ; ILK_API="/ilk"       # base paths on the two railway services

# Per-user lab TOTP seeds (base32). NOT secret; overridable from the environment,
# exactly as scenarios 3/4/6/7/11 already do. Used to drive legitimate logins.
SEED_operator1="${TOTP_SEED_OPERATOR1:-JBSWY3DPEHPK3PXP}"
SEED_engineer1="${TOTP_SEED_ENGINEER1:-KRSXG5A7ORSXG5BB}"
SEED_vendor1="${TOTP_SEED_VENDOR1:-MFRGGZDFMZTWQ2LK}"
SEED_admin1="${TOTP_SEED_ADMIN1:-NBSWY3DPEB3W64TM}"
seed_of(){ eval "printf '%s' \"\${SEED_$1:-}\""; }

at(){ $DC exec -T attacker sh -c "$1"; }        # run inside the attacker box
atd(){ $DC exec -d attacker sh -c "$1"; }       # DETACHED: persistent tunnels/proxies
jh(){ $DC exec -T jumphost sh -c "$1"; }        # simulate a shell on the jump host
kh(){ at "printf '@cert-authority 10.10.2.10,jumphost %s\n' \"\$(cut -d' ' -f1,2 /ca-pub/host_ca.pub)\" > /tmp/kh"; }
blocked(){ echo "[$SCEN] BLOCKED: $*"; exit 1; } # prevented=yes
worked(){  echo "[$SCEN] SUCCEEDED: $*"; exit 0; } # prevented=no (control failed!)

# rail_tunnel USER LOCALPORT TARGET TARGETPORT — open a DETACHED -L tunnel through
# the jump host as USER (cert+TOTP), forwarding 127.0.0.1:LOCALPORT in the attacker
# box to TARGET:TARGETPORT inside OT. Returns 0 if the forward came up. The gateway
# (PermitOpen + fw2) decides whether it is allowed; this helper does not — that is
# exactly the thing under test. Tear down with: at "pkill -f USER@ 2>/dev/null".
rail_tunnel(){
  local u="$1" lp="$2" tgt="$3" tp="$4" seed; seed="$(seed_of "$u")"
  local O="-o UserKnownHostsFile=/tmp/kh -o StrictHostKeyChecking=yes -o ConnectTimeout=8 -o ExitOnForwardFailure=yes"
  local K="-i /ca-keys/$u -o CertificateFile=/ca-keys/$u-cert.pub"
  kh; at "pkill -f $u@ 2>/dev/null; true" >/dev/null 2>&1
  local code; code=$(at "oathtool --totp -b $seed" | tr -d '[:space:]')
  atd "sshpass -P 'erification code' -p '$code' ssh $O $K -L $lp:$tgt:$tp -N $u@$JUMPHOST >/tmp/t_$u 2>&1"
  sleep 4
}
SCEN="${SCEN:-S?}"
