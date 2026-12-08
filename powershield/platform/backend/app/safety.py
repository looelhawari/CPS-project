"""The Safety Guard.

This module is the single gate every response action must pass. It exists to
enforce one architectural promise:

    PowerShield OT observes and protects. It never operates the electrical
    process. Detection may *read* process state; response acts only on the
    cyber/identity plane. Protection and breaker control remain an independent
    loop that this platform cannot command.

Enforcement properties, in order of importance:

1. **Absolutely forbidden actions.** A set of action types can never be
   executed, by anyone, with any approval, in any profile. These are the ones
   that would make the security platform an actuator on the power system.
   There is deliberately no approval path and no override flag. Removing an
   entry from `FORBIDDEN_ACTIONS` is a change to the system's safety argument
   and must go through an ADR.

2. **Deny by default.** An action type that is not in the policy table is
   denied. Adding a capability requires explicitly classifying it.

3. **Target-derived escalation.** Even a normally-Tier-1 action escalates to
   Tier 3 (human approval) or is denied outright when its target is a
   process/protection asset, the process bus, or an IEC 61850 control object.
   An attacker who can forge an action request still cannot reach the process.

4. **Fail closed.** Any error while evaluating — unknown asset, malformed
   target, exception — yields `deny`. The guard never fails open.

The classification itself is a pure function with no I/O, so it is fully
unit-testable and cannot be influenced by database state or network conditions.
"""

from __future__ import annotations

import ipaddress
import logging
from dataclasses import dataclass
from typing import Any

log = logging.getLogger(__name__)

# 1.0.0 initial three-tier policy.
# 1.1.0 added the `observational` exemption so that purely record-keeping
#       actions (operator notification, evidence snapshot, inventory tag) are
#       not escalated to human approval merely because the target is a process
#       or protection asset. Found during slice verification: without it, the
#       automatic response to a breaker-manipulation attack could not raise an
#       alarm until a human approved the alarm.
POLICY_VERSION = "1.1.0"


# ---------------------------------------------------------------------------
# 1. Absolutely forbidden — no tier, no approval, no override.
# ---------------------------------------------------------------------------
FORBIDDEN_ACTIONS: frozenset[str] = frozenset(
    {
        # Operating the power system.
        "operate_breaker",
        "close_breaker",
        "open_breaker",
        "trip_breaker",
        "reclose_breaker",
        "change_tap_position",
        "shed_load",
        # Touching protection.
        "change_protection_setting",
        "disable_protection",
        "enable_protection",
        "change_relay_group",
        "block_protection_trip",
        # Forging or interfering with process-bus traffic.
        "publish_goose",
        "inject_goose",
        "write_sampled_values",
        "write_iec61850_control",
        "mms_operate",
        # Rewriting the twin itself.
        "modify_electrical_model",
        "inject_fault",
        "clear_fault",
    }
)


# ---------------------------------------------------------------------------
# 2. Policy table. Anything absent from here is denied.
#    tier 1 = automatic, cyber-only, reversible
#    tier 2 = controlled: allowed automatically but rate-limited and audited
#    tier 3 = safety-sensitive: human approval always required
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class ActionPolicy:
    tier: int
    reversible: bool
    description: str
    # Cyber-plane only. If an action could ever affect availability of a
    # process/protection asset, it must not be tier 1.
    cyber_only: bool = True
    # Observational: the action touches NOTHING but the platform's own records.
    # It does not reach the target device, consume its resources, or alter any
    # traffic to it. Only such actions are exempt from target-sensitivity
    # escalation — otherwise a process-manipulation attack could not even raise
    # an operator alarm without a human first approving the alarm, which would
    # make automatic response useless exactly when it matters most.
    #
    # The bar is deliberately high. `increase_logging` and `capture_pcap` are
    # NOT observational: raising an IED's log level consumes that IED's CPU, and
    # arranging a capture may mean touching a device or a span port. Anything
    # that could load or reconfigure a protection device escalates.
    observational: bool = False


ACTION_POLICY: dict[str, ActionPolicy] = {
    # ---- Tier 1: automatic, reversible, identity/evidence plane -------------
    "revoke_certificate": ActionPolicy(1, True, "Revoke a short-lived SSH CA certificate"),
    "terminate_session": ActionPolicy(1, True, "Kill one remote-access session"),
    "revoke_jit_grant": ActionPolicy(1, True, "End a just-in-time access window early"),
    "disable_mfa_enrollment": ActionPolicy(1, True, "Suspend a TOTP enrollment"),
    "increase_logging": ActionPolicy(1, True, "Raise log verbosity for an asset"),
    "capture_pcap": ActionPolicy(1, True, "Start a bounded packet capture"),
    # Observational: platform-records only, so never escalated by target.
    "snapshot_evidence": ActionPolicy(
        1, True, "Freeze the event ids that evidence an incident", observational=True
    ),
    "tag_asset": ActionPolicy(
        1, True, "Append an annotation tag in the inventory", observational=True
    ),
    "notify_operator": ActionPolicy(
        1, True, "Raise an operator notification", observational=True
    ),
    # ---- Tier 2: controlled, automatic but rate-limited --------------------
    "block_source_ip": ActionPolicy(2, True, "Drop traffic from one source address"),
    "disable_account": ActionPolicy(2, True, "Disable a gateway account"),
    "quarantine_host": ActionPolicy(2, True, "Isolate an IT/DMZ host"),
    "block_subnet": ActionPolicy(2, True, "Drop traffic from a subnet"),
    "force_reauthentication": ActionPolicy(2, True, "Require re-auth for a subject"),
    # ---- Tier 3: human approval always -------------------------------------
    # Anything that could reduce availability of, or visibility into, the
    # substation automation path. Never automatic, even for a high-confidence
    # detection: a false positive here is an operational outage.
    "isolate_bay_controller": ActionPolicy(
        3, True, "Cut a bay controller off the station bus", cyber_only=False
    ),
    "block_station_bus_flow": ActionPolicy(
        3, True, "Add a station-bus firewall rule", cyber_only=False
    ),
    "disable_ied_mms_port": ActionPolicy(
        3, True, "Close an IED's MMS listener", cyber_only=False
    ),
    "isolate_zone": ActionPolicy(3, True, "Sever a whole zone's uplink", cyber_only=False),
}


# ---------------------------------------------------------------------------
# 3. Target sensitivity.
# ---------------------------------------------------------------------------
# Asset safety classes that make *any* action safety-sensitive.
SENSITIVE_SAFETY_CLASSES: frozenset[str] = frozenset({"process", "protection"})

# Zones E (protection / process bus) and D (substation automation) are sensitive;
# see architecture C.1.
SENSITIVE_ZONES: frozenset[str] = frozenset({"D", "E"})

# Protocols that only exist on the automation/process path.
SENSITIVE_PROTOCOLS: frozenset[str] = frozenset(
    {"goose", "sv", "smv", "mms", "iec61850", "iec-61850", "modbus"}
)

# Networks that carry automation/process traffic in this lab. An action aimed at
# an address inside these ranges is treated as safety-sensitive regardless of
# what the request claims the target is.
SENSITIVE_NETWORKS = (
    ipaddress.ip_network("10.10.3.0/24"),   # existing ot_net
    ipaddress.ip_network("10.10.4.0/24"),   # planned station bus
    ipaddress.ip_network("10.10.5.0/24"),   # planned process bus
)


@dataclass(frozen=True)
class TargetFacts:
    """What the caller knows about the target, resolved from the inventory.

    Supplied by the caller so that `classify` stays pure. `known` is False when
    the asset could not be resolved — which, per fail-closed, is not a licence
    to proceed.
    """

    known: bool = False
    asset_id: str | None = None
    zone: str | None = None
    safety_class: str | None = None
    protocol: str | None = None
    ip: str | None = None


@dataclass(frozen=True)
class Verdict:
    verdict: str  # allow | require_approval | deny
    tier: int  # 0 when forbidden
    reasons: list[str]
    policy_version: str = POLICY_VERSION


def _ip_is_sensitive(ip: object) -> bool:
    if not ip:
        return False
    try:
        addr = ipaddress.ip_address(str(ip))
    except ValueError:
        # An unparseable address in a request is itself suspicious; treat it as
        # sensitive so it cannot slip through as "not in a sensitive range".
        return True
    return any(addr in net for net in SENSITIVE_NETWORKS)


def _target_is_sensitive(target: dict[str, Any], facts: TargetFacts) -> list[str]:
    """Reasons the target is safety-sensitive. Empty list means it is not."""
    reasons: list[str] = []

    if facts.safety_class in SENSITIVE_SAFETY_CLASSES:
        reasons.append(f"target asset safety_class={facts.safety_class}")
    if facts.zone in SENSITIVE_ZONES:
        reasons.append(f"target asset in sensitive zone {facts.zone}")

    # Coerce rather than trust: a producer may send any JSON type here, and a
    # TypeError would only reach the catch-all. Deny-worthy input stays
    # deny-worthy, but it is classified rather than crashed on.
    proto = str(facts.protocol or target.get("protocol") or "").strip().lower()
    if proto in SENSITIVE_PROTOCOLS:
        reasons.append(f"target protocol {proto} is on the automation/process path")

    for ip_field in ("ip", "src_ip", "dst_ip"):
        if _ip_is_sensitive(target.get(ip_field)) or (
            ip_field == "ip" and _ip_is_sensitive(facts.ip)
        ):
            reasons.append(f"target {ip_field} is in an automation/process network")
            break

    # An IEC 61850 control handle in the target means the process, whatever the
    # action type claims.
    if any(target.get(k) for k in ("logical_node", "data_object", "control_object")):
        reasons.append("target names an IEC 61850 logical node / data object")

    # Explicit breaker reference.
    if target.get("breaker") or str(target.get("asset_id") or "").upper().startswith("CB_"):
        reasons.append("target names a circuit breaker")

    return reasons


def classify(
    action_type: str,
    target: dict[str, Any] | None,
    facts: TargetFacts | None = None,
) -> Verdict:
    """Pure classification. Never raises; any problem becomes a denial."""
    try:
        action = (action_type or "").strip().lower()
        target = dict(target or {})
        facts = facts or TargetFacts()

        if not action:
            return Verdict("deny", 0, ["empty action type"])

        # (1) Absolutely forbidden.
        if action in FORBIDDEN_ACTIONS:
            return Verdict(
                "deny",
                0,
                [
                    f"'{action}' is in FORBIDDEN_ACTIONS: the security platform "
                    "may never operate or reconfigure the electrical process",
                    "no approval path exists for this action class",
                ],
            )

        # (2) Deny by default.
        policy = ACTION_POLICY.get(action)
        if policy is None:
            return Verdict(
                "deny",
                0,
                [f"'{action}' is not in the policy table; unclassified actions are denied"],
            )

        reasons = [f"policy tier {policy.tier}: {policy.description}"]
        tier = policy.tier

        # (3) Target-derived escalation — unless the action provably touches
        #     nothing but the platform's own records.
        sensitive = _target_is_sensitive(target, facts)
        if sensitive and policy.observational:
            reasons.append(
                "target is safety-sensitive ("
                + "; ".join(sensitive)
                + ") but the action is observational: it records information in the "
                "platform and does not reach, load or reconfigure the target, so it "
                "is not escalated"
            )
        elif sensitive:
            reasons.extend(sensitive)
            if tier < 3:
                reasons.append("escalated to tier 3: target is safety-sensitive")
            tier = 3

        # An irreversible action is never automatic.
        if not policy.reversible and tier < 3:
            tier = 3
            reasons.append("escalated to tier 3: action is not reversible")

        # A non-cyber-only action is never automatic.
        if not policy.cyber_only and tier < 3:
            tier = 3
            reasons.append("escalated to tier 3: action is not confined to the cyber plane")

        # Fail closed on an unresolved target for anything above tier 1.
        if tier >= 2 and not facts.known and (target.get("asset_id") or target.get("ip")):
            reasons.append(
                "target could not be resolved in the asset inventory; "
                "requiring human approval rather than acting blind"
            )
            tier = 3

        if tier == 3:
            return Verdict("require_approval", 3, reasons)
        return Verdict("allow", tier, reasons)

    except Exception as exc:  # pragma: no cover - fail-closed guarantee
        log.exception("safety guard evaluation failed; denying")
        return Verdict("deny", 0, [f"guard evaluation error, failing closed: {exc!r}"])


class SafetyViolation(Exception):
    """Raised when execution is attempted without a positive clearance."""


def require_clearance(verdict: Verdict, approved: bool = False) -> None:
    """The only sanctioned precondition for executing an action.

    `approved=True` may satisfy a `require_approval` verdict, but can never
    satisfy a `deny`. Forbidden actions are therefore unreachable by design.
    """
    if verdict.verdict == "allow":
        return
    if verdict.verdict == "require_approval" and approved:
        return
    raise SafetyViolation(
        f"execution refused (verdict={verdict.verdict}, tier={verdict.tier}): "
        + "; ".join(verdict.reasons)
    )
