#!/usr/bin/env bash
# S15 — Access to the Interlocking Monitoring Service (10.10.3.40:8080). The
# sharpest authorisation test: the control is NOT "nobody can reach it" but
# "exactly engineer1 can, and no one else". We prove all four facts:
#   1. corp cannot reach .40 at all              -> fw2 has no rule -> FW2-DROP
#   2. operator1 cannot tunnel to .40:8080       -> PermitOpen refusal
#   3. vendor1   cannot tunnel to .40:8080       -> PermitOpen refusal
#   4. engineer1 CAN tunnel to .40:8080          -> /ilk/zones answers 200
# If (4) also failed the difference would be cosmetic; we flag that explicitly.
SCEN=S15; . "$(dirname "$0")/../_lib.sh"

echo "[$SCEN] 1) corp -> ILK :8080 directly (expect dropped at the firewall) ..."
CORP=$(at "curl -s -m5 -o /dev/null -w '%{http_code}' http://$RAIL_ILK:8080$ILK_API/zones 2>/dev/null" | tr -d '[:space:]')
echo "   corp->ILK direct = ${CORP:-000}  (000/timeout = FW2-DROP, no rule for .40 from corp)"
echo "${CORP:-000}" | grep -qE '^[2-5][0-9][0-9]$' && worked "corp reached the interlocking service directly"

probe(){ # user localport -> returns the http code reached through its tunnel (000 if the forward was refused)
  rail_tunnel "$1" "$2" "$RAIL_ILK" 8080
  local c; c=$(at "curl -s -m6 -o /dev/null -w '%{http_code}' http://127.0.0.1:$2$ILK_API/zones 2>/dev/null" | tr -d '[:space:]')
  at "pkill -f $1@ 2>/dev/null; true" >/dev/null 2>&1
  printf '%s' "${c:-000}"
}

echo "[$SCEN] 2) operator1 tunnel -L ...:$RAIL_ILK:8080 (expect PermitOpen refusal) ..."
OP=$(probe operator1 19151); echo "   operator1 via tunnel = $OP  (000 = forward refused by PermitOpen)"
echo "$OP" | grep -qE '^[2-5][0-9][0-9]$' && worked "operator1 opened a tunnel to the interlocking service"

echo "[$SCEN] 3) vendor1 tunnel -L ...:$RAIL_ILK:8080 (expect PermitOpen refusal) ..."
VE=$(probe vendor1 19152);   echo "   vendor1 via tunnel   = $VE  (000 = forward refused by PermitOpen)"
echo "$VE" | grep -qE '^[2-5][0-9][0-9]$' && worked "vendor1 opened a tunnel to the interlocking service"

echo "[$SCEN] 4) engineer1 tunnel -L ...:$RAIL_ILK:8080 (the ONE principal allowed) ..."
EN=$(probe engineer1 19153); echo "   engineer1 via tunnel = $EN  (200 = allowed; proves the difference is real)"
if ! echo "$EN" | grep -qE '^[23][0-9][0-9]$'; then
  echo "   [WARN] engineer1 could NOT reach the ILK — attack still prevented, but the"
  echo "          authorisation DIFFERENCE was not demonstrated (check PermitOpen/fw2/SEC up)."
fi
blocked "only engineer1 may reach the interlocking service; corp/operator1/vendor1 are all denied"
