# infra/railway/api/roles.py (owner: WS2) — X-OT-Role -> capability mapping for the SEC.
#
# WHY this exists and WHAT IT IS NOT (RAILWAY_CONTRACT.md section 6):
# this is an APPLICATION-LAYER role for the simulation. It demonstrates least
# privilege *inside* the OT app and nothing more. It is NOT the security
# boundary: the real controls are the per-user PermitOpen list on the jump
# host, the nftables policy-drop on fw1/fw2 and the SSH certificates. A client
# that can already reach plc:8080 can set any header it likes, and we say so
# plainly rather than overclaiming.
#
# WHY least privilege on an unknown value: an unrecognised role string is NOT
# treated as the default. It collapses to `viewer` (read-only), so a typo or a
# hopeful `X-OT-Role: admin` can never gain more than a browser already has.
# The refusal that follows is audited as invariant I9.

READ = "read"        # every GET endpoint
OPERATE = "operate"  # routes, signals, points, alarm ack, normal train commands
SIMCTL = "simctl"    # simulation control + scenario loading
INJECT = "inject"    # fault injection (COMMS_LOSS / COMMS_RESTORE)

CAPABILITIES = {
    "viewer":   frozenset((READ,)),
    "operator": frozenset((READ, OPERATE)),
    "engineer": frozenset((READ, OPERATE, SIMCTL, INJECT)),
}

# The contract pins the default: the OCC proxy sets ?role=, and absent that the
# SEC behaves as an operator console, which is what the HMI slot used to be.
DEFAULT_ROLE = "operator"
LEAST_PRIVILEGE_ROLE = "viewer"

ROLE_NAMES = tuple(sorted(CAPABILITIES))


def from_header(value):
    """Map an X-OT-Role header value to (role, recognised, raw).

    recognised is False when the caller sent something we do not know; the role
    returned in that case is the least-privileged one, never the default.
    """
    raw = (value or "").strip()
    if raw == "":
        return DEFAULT_ROLE, True, ""
    norm = raw.lower()
    if norm in CAPABILITIES:
        return norm, True, raw
    return LEAST_PRIVILEGE_ROLE, False, raw[:64]


def permits(role, capability):
    return capability in CAPABILITIES.get(role, frozenset())


def capabilities_of(role):
    return sorted(CAPABILITIES.get(role, frozenset()))
