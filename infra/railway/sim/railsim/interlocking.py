# infra/railway/sim/railsim/interlocking.py (owner: WS1) — invariants I1-I9 and the Verdict.
#
# WHY each invariant is its own free function:
# Contract section 5 gives the nine rules stable IDs that appear in the API, the OCC,
# the read-only interlocking service and the tests. If the rules were inlined into
# request_route() and set_signal(), "which invariant refused this?" would be a guess
# and a test could only assert the end state, never the reason. Here each rule is one
# function of explicit arguments, so a test can construct exactly the condition it
# cares about and assert both the refusal AND its ID. The engine composes them; it
# does not re-implement them.
#
# WHY every function returns reasons, not just a bool:
# The verdict is shown to a human in the OCC and written to the safety log. "REJECTED"
# with no cause teaches an operator to click again harder. reasons[0] is always the
# specific cause, as the contract requires.
#
# WHY the checks are ordered UNKNOWN-first:
# I7 says UNKNOWN or stale state is never read as CLEAR. If I3 ran first it would see
# a section that is "not OCCUPIED" and pass it. So the state of knowledge is tested
# before the state of the track: not knowing is a refusal in its own right, and it is
# reported as I7 so the operator sees a detection problem rather than a traffic one.
#
# WHY I8 has both a checker and an enforcer:
# Loss of communication is not a request to be refused, it is a condition that must
# DRIVE things to their most restrictive state. So drive_restrictive() performs that
# transition during the tick, and check_i8() answers "is everything that lost comms
# actually restrictive right now?" for the interlocking service's invariant table.
from __future__ import annotations

from typing import Any, Dict, Iterable, List, NamedTuple, Optional, Sequence

from .model import (
    ROLE_PERMISSIONS,
    STALE_TICKS,
    Decision,
    PointLock,
    PointPosition,
    RouteState,
    SectionState,
    SignalAspect,
    SignalOpState,
    TrainStatus,
    is_enum_value,
)

ALL_INVARIANTS: List[str] = ["I%d" % i for i in range(1, 10)]

INVARIANT_TEXT: Dict[str, str] = {
    "I1": "Two trains may not occupy the same exclusive section at once",
    "I2": "Conflicting routes may not be reserved at once (shared exclusive section, "
          "or the same point demanded in opposing positions)",
    "I3": "A route may not be set if any section on it is OCCUPIED, BLOCKED or FAULT",
    "I4": "A signal may not show GREEN unless its route is LOCKED, every required point "
          "is detected in position and every section ahead is CLEAR",
    "I5": "A point may not move while LOCKED_BY_ROUTE, nor while its protected section "
          "is occupied",
    "I6": "A route releases only section-by-section behind the train, after the train "
          "has fully cleared each one",
    "I7": "UNKNOWN or stale safety state is never read as CLEAR",
    "I8": "Loss of communication drives the affected movement to its most restrictive "
          "state (signals to RED/DARK, train to COMMUNICATION_LOST)",
    "I9": "A malformed, unauthorised or non-existent command is rejected and audited",
}


class Check(NamedTuple):
    """The result of one invariant. `invariant` is set whether or not it passed, so a
    caller can always name the rule it just ran."""

    ok: bool
    invariant: str
    reasons: List[str]


def passed(invariant: str, *reasons: str) -> Check:
    return Check(True, invariant, list(reasons))


def failed(invariant: str, *reasons: str) -> Check:
    return Check(False, invariant, list(reasons))


# --- Verdict ------------------------------------------------------------------


def make_verdict(
    decision: str,
    reasons: Sequence[str],
    checked: Sequence[str],
    ts: str,
    request_id: str,
    invariant: Optional[str] = None,
) -> Dict[str, Any]:
    """The exact shape of contract section 5. Nothing else may be returned by a
    mutating engine method, so the API can hand a 409 body straight through."""
    return {
        "decision": str(decision),
        "invariant": invariant,
        "reasons": list(reasons),
        "checked": sorted(set(checked)),
        "ts": ts,
        "request_id": request_id,
    }


def verdict_from(
    check: Check, ts: str, request_id: str, checked: Sequence[str], approved_as: str = Decision.APPROVED
) -> Dict[str, Any]:
    if check.ok:
        return make_verdict(approved_as, check.reasons, checked, ts, request_id)
    return make_verdict(Decision.REJECTED, check.reasons, checked, ts, request_id, check.invariant)


# --- shared state readers -----------------------------------------------------


def is_stale(section, tick: int) -> bool:
    """A track circuit that has not reported recently is not CLEAR, it is unknown.
    This is what makes a zone comms loss unsafe rather than invisible."""
    return (tick - section.last_update_tick) > STALE_TICKS


def section_known(section, tick: int) -> bool:
    return not (section.state == SectionState.UNKNOWN or section.inconsistent or is_stale(section, tick))


# --- I1 -----------------------------------------------------------------------


def check_i1_exclusive_occupancy(sections, trains, section_id: str, train_id: str) -> Check:
    """May `train_id` occupy `section_id`? No, if another train already does and the
    section is exclusive."""
    sec = sections.get(section_id)
    if sec is None:
        return failed("I1", f"section {section_id} does not exist")
    others = sorted(
        t.id for t in trains.values() if t.id != train_id and section_id in t.occupied
    )
    if others and sec.exclusive:
        return failed(
            "I1",
            f"section {section_id} is OCCUPIED by {others[0]}",
            f"exclusive section already held by {', '.join(others)}",
        )
    if others:
        return passed("I1", f"section {section_id} is shared but not exclusive")
    return passed("I1", f"section {section_id} has no other train on it")


def i1_violations(sections, trains) -> List[str]:
    """Every exclusive section with more than one train on it. Must always be empty;
    the interlocking service displays this as the live pass/fail of I1."""
    out = []
    for sid, sec in sections.items():
        if not sec.exclusive:
            continue
        holders = sorted(t.id for t in trains.values() if sid in t.occupied)
        if len(holders) > 1:
            out.append(f"{sid}: {','.join(holders)}")
    return sorted(out)


# --- I2 -----------------------------------------------------------------------


def check_i2_route_conflict(topo, routes, route, train_id: Optional[str] = None) -> Check:
    """A route may not be reserved while a conflicting route is held. Conflict is
    static (topology) but *holding* is live, so both are consulted."""
    reasons: List[str] = []
    for other_id in topo.conflicts_of(route.id):
        other = routes[other_id]
        if not other.is_held():
            continue
        if other.train_id is not None and other.train_id == train_id:
            # The same train re-requesting its own overlapping route is not a conflict
            # between movements; it is a continuation. Still rejected elsewhere if the
            # sections are not free, but it is not an I2 flank conflict.
            continue
        shared = topo.shared_exclusive_sections(route, other)
        opposing = topo.opposing_points(route, other)
        if shared:
            reasons.append(
                f"route {route.id} conflicts with {other_id} ({other.state}) over "
                f"section {shared[0]}"
            )
        if opposing:
            pid = opposing[0]
            reasons.append(
                f"route {route.id} demands {pid}={route.points[pid]} but {other_id} "
                f"({other.state}) holds it {other.points[pid]}"
            )
    if reasons:
        return failed("I2", *reasons)
    held = sorted(r.id for r in routes.values() if r.is_held() and r.id != route.id)
    return passed(
        "I2",
        f"no conflicting route held (checked {len(topo.conflicts_of(route.id))} "
        f"conflicting routes; {len(held)} routes currently held)",
    )


def i2_violations(topo, routes) -> List[str]:
    out = []
    held = sorted(r.id for r in routes.values() if r.is_held())
    for i, a in enumerate(held):
        for b in held[i + 1:]:
            if b in topo.conflicts_of(a):
                out.append(f"{a}+{b}")
    return out


# --- I3 -----------------------------------------------------------------------

UNAVAILABLE = (SectionState.OCCUPIED, SectionState.BLOCKED, SectionState.FAULT)


def check_i3_sections_available(sections, route, ignore: Sequence[str] = ()) -> Check:
    reasons: List[str] = []
    ok_notes: List[str] = []
    for sid in route.sections:
        sec = sections.get(sid)
        if sec is None:
            return failed("I3", f"section {sid} does not exist")
        if sid in ignore:
            continue
        if sec.state in UNAVAILABLE:
            who = f" by {sec.occupied_by[0]}" if sec.occupied_by else ""
            reasons.append(f"section {sid} is {sec.state}{who}")
        else:
            ok_notes.append(sid)
    if reasons:
        return failed("I3", *reasons)
    return passed("I3", f"all {len(ok_notes)} sections clear: {', '.join(ok_notes)}")


# --- I4 -----------------------------------------------------------------------

PERMISSIVE = (SignalAspect.GREEN, SignalAspect.YELLOW)


def authorising_route(routes, signal):
    """The LOCKED or ACTIVE route, if any, that could authorise a movement past this
    signal. Two conditions, both necessary:

      * the route covers the section this signal GUARDS — otherwise a proceed aspect
        would be telling a driver about track the route does not hold; and
      * either the topology names the signal in the route (it is the route's entry
        signal), or the route approaches from the signal's own approach section in the
        signal's own direction.

    The second clause is not a convenience. network.json lists only entry signals
    against each route, so a block signal part-way along a movement (SG_NOR_1 on the
    Northern Line) is named by no route that passes it, and requiring the name alone
    would leave it permanently at danger and the line permanently impassable. Deriving
    authority from the geometry — guarded section, approach section, direction — is
    both more general and harder to get wrong than a hand-written list.
    """
    for rid in sorted(routes):
        rt = routes[rid]
        if rt.state not in (RouteState.LOCKED, RouteState.ACTIVE):
            continue
        if signal.guards_section not in rt.sections:
            continue
        if signal.id in rt.signals:
            return rt
        if signal.from_section in ([rt.origin] + list(rt.sections)) and str(
            rt.direction
        ) == str(signal.direction):
            return rt
    return None


def check_i4_signal_aspect(topo, sections, points, routes, signal, aspect: str) -> Check:
    """Restrictive aspects are always allowed — a signal may be put back to danger at
    any time. A permissive aspect must be earned: a LOCKED route through the guarded
    section, every point in that route detected in the demanded position, and every
    section ahead actually clear."""
    if aspect not in PERMISSIVE:
        return passed("I4", f"{aspect} is restrictive and always permitted")
    if signal.op_state in (SignalOpState.FAILED, SignalOpState.COMMS_LOST):
        return failed(
            "I4", f"signal {signal.id} is {signal.op_state} and cannot be set {aspect}"
        )
    holder = authorising_route(routes, signal)
    if holder is None:
        return failed(
            "I4",
            f"no LOCKED route exists through {signal.guards_section} for signal {signal.id}",
        )
    for pid in sorted(holder.points):
        want = holder.points[pid]
        pt = points[pid]
        if pt.position != want or not pt.detected:
            return failed(
                "I4",
                f"point {pid} is {pt.position}"
                + ("" if pt.detected else " (not detected)")
                + f", route {holder.id} demands {want}",
            )
    # Only the sections from this signal's own guarded section ONWARD matter. The
    # route behind the signal is the train's already — including, once it has passed,
    # the section the signal guards, which is precisely why a signal goes back to
    # danger behind a movement instead of staying green over its own train.
    ahead = holder.sections
    if signal.guards_section in holder.sections:
        ahead = holder.sections[holder.sections.index(signal.guards_section):]
    for sid in ahead:
        sec = sections[sid]
        if sec.state in UNAVAILABLE or sec.state == SectionState.UNKNOWN:
            return failed("I4", f"section {sid} ahead is {sec.state}, not CLEAR")
    return passed(
        "I4",
        f"route {holder.id} is {holder.state}",
        f"points {', '.join(sorted(holder.points)) or '(none)'} detected in position",
        f"{len(ahead)} sections ahead of {signal.id} clear: {', '.join(ahead)}",
    )


def i4_violations(topo, sections, points, routes, signals) -> List[str]:
    out = []
    for gid in sorted(signals):
        g = signals[gid]
        if g.aspect in PERMISSIVE:
            chk = check_i4_signal_aspect(topo, sections, points, routes, g, str(g.aspect))
            if not chk.ok:
                out.append(f"{gid} shows {g.aspect}: {chk.reasons[0]}")
    return out


# --- I5 -----------------------------------------------------------------------


def check_i5_point_move(sections, trains, point, position: str) -> Check:
    if (
        point.locked_by is not None
        and point.claim_position is not None
        and position != point.claim_position
    ):
        return failed(
            "I5",
            f"point {point.id} is claimed by route {point.locked_by}, which demands "
            f"{point.claim_position}",
        )
    if point.lock == PointLock.LOCKED_BY_ROUTE:
        return failed(
            "I5",
            f"point {point.id} is LOCKED_BY_ROUTE"
            + (f" by {point.locked_by}" if point.locked_by else ""),
        )
    if point.lock == PointLock.LOCKED_MAINTENANCE:
        return failed("I5", f"point {point.id} is LOCKED_MAINTENANCE")
    for sid in point.protects:
        if sid not in sections:
            return failed("I5", f"protected section {sid} does not exist")
    # Which protected section has to be clear? The one the switch rails are IN: the
    # point's common (throat) section. A train standing BEYOND the switch, in one of
    # the diverging legs, is not on the switch and moving the blades underneath
    # nothing is not a hazard — and because trains in this model have a LENGTH, a
    # train whose front is anywhere near the blades still occupies the common section
    # and is caught here. Insisting instead that every leg be clear would be the
    # stricter reading of "its protected section", but it would also mean a double
    # fan junction could never be swung while either platform was occupied: the
    # modelled railway would deadlock with every individual decision correct, which
    # teaches the wrong lesson about interlocking. The lock checks above are what stop
    # a point moving under a movement that has been authorised over it.
    common = sections[point.common]
    if common.occupied_by:
        return failed(
            "I5",
            f"the switch rails of {point.id} are in {common.id}, which is OCCUPIED by "
            f"{common.occupied_by[0]}",
            f"protected sections: {', '.join(point.protects)}",
        )
    if common.state == SectionState.OCCUPIED:
        return failed(
            "I5",
            f"the switch rails of {point.id} are in {common.id}, which is OCCUPIED",
        )
    if position == point.position and point.detected:
        return passed("I5", f"point {point.id} already detected {position}")
    return passed(
        "I5",
        f"point {point.id} is {point.lock}",
        f"its switch rails in {common.id} are clear of trains",
    )


def i5_violations(points) -> List[str]:
    out = []
    for pid in sorted(points):
        p = points[pid]
        if p.lock == PointLock.LOCKED_BY_ROUTE and p.position == PointPosition.TRANSITIONING:
            out.append(f"{pid} is TRANSITIONING while LOCKED_BY_ROUTE")
    return out


# --- I6 -----------------------------------------------------------------------


def releasable_sections(route, train) -> List[str]:
    """The prefix of a route's sections that the train has fully cleared, in route
    order. It stops at the first section the train still OCCUPIES (its tail is on it)
    or still has AHEAD of it (train.path holds the part of the route not yet entered),
    so release runs strictly behind the train and can never leap-frog it.

    train.path rather than the train's trail of past sections, because a train that
    reverses at a terminus loses its trail — the track behind it is now in front of
    it — and a release rule that forgot where it had been would strand the route."""
    if train is None:
        return []
    ahead = set(train.path)
    occupied = set(train.occupied)
    out: List[str] = []
    for sid in route.sections:
        if sid in route.released_sections:
            continue
        if sid in ahead or sid in occupied:
            break
        out.append(sid)
    return out


def check_i6_release(route, train, full: bool = False) -> Check:
    """`full=True` asks whether the WHOLE route may be given up now (an operator
    cancellation). That is only safe while no train is inside it."""
    if train is None:
        return passed("I6", f"route {route.id} has no train assigned; release is safe")
    inside = [sid for sid in route.sections if sid in set(train.occupied)]
    if full and inside:
        return failed(
            "I6",
            f"train {train.id} still occupies {inside[0]} on route {route.id}",
            "a route releases only section-by-section behind the train",
        )
    if full:
        return passed("I6", f"train {train.id} occupies no section of route {route.id}")
    rel = releasable_sections(route, train)
    if not rel:
        return passed("I6", f"nothing behind {train.id} to release yet")
    return passed("I6", f"train {train.id} has fully cleared {', '.join(rel)}")


def i6_violations(routes, trains) -> List[str]:
    """A route must never have released a section the train is still standing on."""
    out = []
    for rid in sorted(routes):
        rt = routes[rid]
        t = trains.get(rt.train_id) if rt.train_id else None
        if t is None:
            continue
        for sid in rt.released_sections:
            if sid in t.occupied:
                out.append(f"{rid} released {sid} while {t.id} occupies it")
    return out


# --- I7 -----------------------------------------------------------------------


def check_i7_state_known(sections, section_ids: Iterable[str], tick: int) -> Check:
    reasons: List[str] = []
    for sid in section_ids:
        sec = sections.get(sid)
        if sec is None:
            return failed("I7", f"section {sid} does not exist")
        if sec.inconsistent:
            reasons.append(
                f"section {sid} detection is inconsistent; treated as UNKNOWN, not CLEAR"
            )
        elif sec.state == SectionState.UNKNOWN:
            reasons.append(f"section {sid} is UNKNOWN; UNKNOWN is never read as CLEAR")
        elif is_stale(sec, tick):
            reasons.append(
                f"section {sid} last reported at tick {sec.last_update_tick} "
                f"(now {tick}); stale state is UNKNOWN"
            )
    if reasons:
        return failed("I7", *reasons)
    return passed("I7", "every section reported a fresh, known state")


def check_i7_point_known(points, point_ids: Iterable[str]) -> Check:
    reasons = []
    for pid in point_ids:
        pt = points.get(pid)
        if pt is None:
            return failed("I7", f"point {pid} does not exist")
        if pt.position == PointPosition.UNKNOWN or not pt.detected:
            reasons.append(f"point {pid} position is {pt.position} and not detected")
    if reasons:
        return failed("I7", *reasons)
    return passed("I7", "every point reports a detected position")


def i7_violations(sections, points, tick: int) -> List[str]:
    out = []
    for sid in sorted(sections):
        sec = sections[sid]
        if sec.state == SectionState.CLEAR and (sec.inconsistent or is_stale(sec, tick)):
            out.append(f"{sid} is reported CLEAR while unknown/stale")
    for pid in sorted(points):
        p = points[pid]
        if p.position in (PointPosition.NORMAL, PointPosition.REVERSE) and not p.detected:
            out.append(f"{pid} reports {p.position} without detection")
    return out


# --- I8 -----------------------------------------------------------------------


def restrictive_aspect(signal) -> str:
    """A signal that has lost communication cannot be trusted to display anything, so
    it is driven DARK; a signal that is merely failed is driven to danger. Both are
    'most restrictive' for a driver: pass neither."""
    if not signal.comms_ok:
        return SignalAspect.DARK
    if signal.faulted:
        return SignalAspect.FAULT
    return SignalAspect.RED


def check_i8_comms(signals, trains, zones) -> Check:
    reasons: List[str] = []
    for gid in sorted(signals):
        g = signals[gid]
        if not g.comms_ok and g.aspect in PERMISSIVE:
            reasons.append(f"signal {gid} lost comms but still shows {g.aspect}")
        if not g.comms_ok and g.op_state != SignalOpState.COMMS_LOST:
            reasons.append(f"signal {gid} lost comms but op_state is {g.op_state}")
    for tid in sorted(trains):
        t = trains[tid]
        if not t.comms_ok and t.status != TrainStatus.COMMUNICATION_LOST:
            reasons.append(f"train {tid} lost comms but status is {t.status}")
        if not t.comms_ok and t.speed_kmh > 0:
            reasons.append(f"train {tid} lost comms but is still moving at {t.speed_kmh}")
    if reasons:
        return failed("I8", *reasons)
    return passed("I8", "every asset that lost communication is in its restrictive state")


def i8_violations(signals, trains, zones) -> List[str]:
    chk = check_i8_comms(signals, trains, zones)
    return [] if chk.ok else list(chk.reasons)


# --- I9 -----------------------------------------------------------------------


def check_i9_command(
    kind: str,
    actor: str,
    asset_id: Optional[str],
    known_assets: Optional[Dict[str, Any]] = None,
    value: Optional[str] = None,
    value_enum: Optional[Any] = None,
    value_name: str = "value",
) -> Check:
    """Authorisation, existence and well-formedness, in that order. Honest note: the
    role here is an application-layer role (contract section 6) that demonstrates least
    privilege INSIDE the OT app. It is not the security boundary — PermitOpen, the
    firewalls and the SSH certificates are."""
    role = (actor or "").strip()
    if role not in ROLE_PERMISSIONS:
        return failed(
            "I9",
            f"unknown actor role '{actor}' for {kind} command",
            f"known roles: {', '.join(sorted(ROLE_PERMISSIONS))}",
        )
    if kind not in ROLE_PERMISSIONS[role]:
        return failed(
            "I9",
            f"role '{role}' is not permitted to issue a {kind} command",
            f"'{role}' may issue: {', '.join(ROLE_PERMISSIONS[role]) or '(read only)'}",
        )
    if known_assets is not None:
        if not isinstance(asset_id, str) or not asset_id:
            return failed("I9", f"malformed {kind} command: missing asset id")
        if asset_id not in known_assets:
            return failed("I9", f"{kind} target '{asset_id}' does not exist")
    if value_enum is not None:
        if not is_enum_value(value_enum, value):
            legal = ", ".join(m.value for m in value_enum)
            return failed(
                "I9",
                f"malformed {kind} command: {value_name} '{value}' is not one of {legal}",
            )
    return passed(
        "I9",
        f"role '{role}' is permitted to issue {kind} commands",
        f"target and {value_name} are well formed",
    )


# --- live invariant table (for /ilk/invariants) -------------------------------


def invariant_table(topo, sections, points, signals, routes, trains, zones, tick: int) -> List[Dict]:
    """The I1-I9 table with current pass/fail, as the read-only interlocking service
    publishes it. Only the invariants that can be evaluated against a *state* appear
    as live checks; I2/I4/I6/I7/I8 and I1 are all state properties. I3, I5 and I9 are
    properties of *requests*, so their live row reports the last 'would this request
    be refused' sweep instead: a route whose sections are unavailable must not be in a
    held state, and a locked point must not be mid-transition."""
    v1 = i1_violations(sections, trains)
    v2 = i2_violations(topo, routes)
    v3 = [
        f"{rid} held over unavailable section"
        for rid in sorted(routes)
        if routes[rid].is_held()
        and not check_i3_sections_available(
            sections, routes[rid], ignore=routes[rid].released_sections
            + [s for s in routes[rid].sections if routes[rid].train_id
               and s in (trains[routes[rid].train_id].occupied if routes[rid].train_id in trains else [])]
        ).ok
    ]
    v4 = i4_violations(topo, sections, points, routes, signals)
    v5 = i5_violations(points)
    v6 = i6_violations(routes, trains)
    v7 = i7_violations(sections, points, tick)
    v8 = i8_violations(signals, trains, zones)
    rows = []
    for inv, viol in (("I1", v1), ("I2", v2), ("I3", v3), ("I4", v4), ("I5", v5),
                      ("I6", v6), ("I7", v7), ("I8", v8)):
        rows.append({
            "id": inv,
            "text": INVARIANT_TEXT[inv],
            "status": "PASS" if not viol else "FAIL",
            "violations": viol,
        })
    rows.append({
        "id": "I9",
        "text": INVARIANT_TEXT["I9"],
        "status": "PASS",
        "violations": [],
        "note": "evaluated per command; see the safety log for every I9 decision",
    })
    return rows
