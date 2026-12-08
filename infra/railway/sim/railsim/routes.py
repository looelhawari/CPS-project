# infra/railway/sim/railsim/routes.py (owner: WS1) — route reservation, locking and release.
#
# WHY a route is claimed, then locked, and only then signalled:
# I5 forbids moving a point that is LOCKED_BY_ROUTE. If a route locked its points at
# the moment of approval it could never swing them, so the lock would have to be
# ignored for "our own" route — and an invariant with an exception is not an
# invariant. The lifecycle is therefore three stages with one meaning each:
#   APPROVED -> the checks passed. The route CLAIMS its points (locked_by +
#               claim_position) so nothing else can grab them, and commands them.
#   PENDING  -> points are swinging. Nothing may show a permissive aspect.
#   LOCKED   -> every point is DETECTED in the demanded position; now the points are
#               LOCKED_BY_ROUTE and I4 can let the entry signal clear.
#   ACTIVE   -> the train has entered. From here only I6 may take sections back.
# A point that never reports detection leaves the route stuck in PENDING; after
# LOCK_TIMEOUT_TICKS the route is abandoned and a SWITCH_FAILURE alarm is raised.
# That is scenario SC05, and it is why the timeout is a constant and not a guess.
#
# WHY release is per-section and never wholesale:
# I6. A route that dropped all its sections when the train "looked finished" would
# hand the track behind a long train to the next movement while the rear coaches are
# still standing on it. So each section is given back only once the train's TAIL has
# passed it, which is why trains have a length at all.
#
# WHY cancellation is refused for an occupied route:
# Also I6. An operator cancelling a route from under a moving train is the classic
# way to strand it between two conflicting movements. Cancelling is allowed while the
# route is still PENDING or LOCKED and empty.
from __future__ import annotations

from typing import Any, Dict, List, Optional, Sequence, Tuple

from . import interlocking as il
from .model import (
    Decision,
    PointLock,
    PointPosition,
    RouteState,
    SectionState,
    SignalAspect,
)

# How long a route waits for its points to report detection before giving up. Two
# full transitions plus a margin: long enough that a healthy point always makes it,
# short enough that a failed point is visible to the operator within ~10 s of sim.
LOCK_TIMEOUT_TICKS = 14


class RouteManager:
    """Owns every transition of RouteState. The engine calls it; nothing else does."""

    def __init__(self, engine) -> None:
        self.e = engine

    # --- helpers --------------------------------------------------------------

    @property
    def topo(self):
        return self.e.topo

    def candidates(self, origin: str, destination: str) -> List[str]:
        return sorted(
            rid for rid, rt in self.e.routes_map.items()
            if rt.origin == origin and rt.destination == destination
        )

    def points_to_move(self, route) -> List[str]:
        out = []
        for pid in sorted(route.points):
            pt = self.e.points_map[pid]
            if pt.position != route.points[pid] or not pt.detected:
                out.append(pid)
        return out

    # --- validation (composes the invariants; implements none of them) --------

    def validate(self, route, train_id: Optional[str]) -> Tuple[List[str], List[str], Optional[il.Check]]:
        """Run the invariants for a route request. Returns (checked, reasons, failure)."""
        checked: List[str] = []
        reasons: List[str] = []

        checked.append("I7")
        c7 = il.check_i7_state_known(self.e.sections_map, route.sections, self.e.clock.tick)
        if not c7.ok:
            return checked, reasons, c7
        c7p = il.check_i7_point_known(self.e.points_map, sorted(route.points))
        if not c7p.ok:
            # A point whose position is not detected is unknown state, not a point
            # that merely needs moving — it must not be assumed movable.
            if any(self.e.points_map[pid].faulted for pid in route.points):
                return checked, reasons, c7p
        reasons.extend(c7.reasons)

        checked.append("I3")
        c3 = il.check_i3_sections_available(self.e.sections_map, route)
        if not c3.ok:
            return checked, reasons, c3
        reasons.extend(c3.reasons)

        checked.append("I2")
        c2 = il.check_i2_route_conflict(self.topo, self.e.routes_map, route, train_id)
        if not c2.ok:
            return checked, reasons, c2
        reasons.extend(c2.reasons)

        checked.append("I1")
        for sid in route.sections:
            c1 = il.check_i1_exclusive_occupancy(
                self.e.sections_map, self.e.trains_map, sid, train_id or ""
            )
            if not c1.ok:
                return checked, reasons, c1
        reasons.append(f"no train stands on any of {len(route.sections)} route sections")

        checked.append("I5")
        for pid in self.points_to_move(route):
            c5 = il.check_i5_point_move(
                self.e.sections_map, self.e.trains_map, self.e.points_map[pid], route.points[pid]
            )
            if not c5.ok:
                return checked, reasons, c5
        moving = self.points_to_move(route)
        reasons.append(
            f"points {', '.join(moving)} free to move" if moving
            else "every required point is already detected in position"
        )
        return checked, reasons, None

    def preview(self, origin: str, destination: str) -> List[Dict[str, Any]]:
        """Side-effect-free pre-validation for GET /routes/available."""
        out = []
        for rid in self.candidates(origin, destination):
            rt = self.e.routes_map[rid]
            checked, reasons, fail = self.validate(rt, None)
            if fail is None:
                v = il.make_verdict(
                    Decision.APPROVED, reasons, checked, self.e.clock.iso(), "rq-preview-" + rid
                )
            else:
                v = il.make_verdict(
                    Decision.REJECTED, fail.reasons, checked, self.e.clock.iso(),
                    "rq-preview-" + rid, fail.invariant,
                )
            out.append({
                "route": self.e.serialise_route(rt),
                "verdict": v,
                "conflicts": self.topo.conflicts_of(rid),
            })
        return out

    # --- the request ----------------------------------------------------------

    def request(
        self,
        origin: str,
        destination: str,
        train_id: Optional[str],
        actor: str,
        request_id: str,
        authorised: bool = True,
    ) -> Dict[str, Any]:
        e = self.e
        ts = e.clock.iso()
        cands = self.candidates(origin, destination)
        if not cands:
            v = il.make_verdict(
                Decision.REJECTED,
                [f"no route exists from {origin} to {destination}",
                 "a route request must name an origin and destination of a route in "
                 "the topology"],
                ["I9"], ts, request_id, "I9",
            )
            e.audit(v, "route.request", f"{origin}->{destination}", actor)
            e.alarms_mgr.raise_alarm(
                "INTERLOCKING_REJECTION", f"{origin}->{destination}",
                "route request refused by I9: no such route", invariant="I9",
            )
            e.event_log.emit(
                "COMMAND_REJECTED", f"{origin}->{destination}",
                f"route.request from '{actor}' refused by I9: {v['reasons'][0]}",
                severity="MEDIUM", invariant="I9", actor=actor,
            )
            return v

        route = e.routes_map[cands[0]]
        # Already set? Then there is nothing to decide. Re-claiming it would restart
        # the point moves and re-stamp the fairness clock under a movement that may
        # already be running over it, so the request is answered LOCKED (contract
        # section 5 decision vocabulary) and the railway is left exactly as it was.
        if route.is_held():
            v = il.make_verdict(
                Decision.LOCKED,
                [f"route {route.id} is already {route.state}"
                 + (f" for {route.train_id}" if route.train_id else ""),
                 "an existing route is never re-set; cancel it first if it is wrong"],
                ["I2"], ts, request_id, "I2",
            )
            e.audit(v, "route.request", route.id, actor)
            return v
        if train_id is None:
            train_id = self.infer_train(route)
        checked, reasons, fail = self.validate(route, train_id)
        if fail is not None:
            route.conflicts = self.topo.conflicts_of(route.id)
            v = il.make_verdict(
                Decision.REJECTED, fail.reasons, checked + [fail.invariant], ts,
                request_id, fail.invariant,
            )
            e.audit(v, "route.request", route.id, actor)
            category = "ROUTE_CONFLICT" if fail.invariant == "I2" else "INTERLOCKING_REJECTION"
            e.alarms_mgr.raise_alarm(
                category, route.id,
                f"route {route.id} refused by {fail.invariant}: {fail.reasons[0]}",
                invariant=fail.invariant,
            )
            e.event_log.emit(
                "ROUTE_REJECTED", route.id,
                f"{route.id} refused by {fail.invariant}: {fail.reasons[0]}",
                severity="MEDIUM", invariant=fail.invariant, actor=actor,
            )
            return v

        self.claim(route, train_id)
        decision = Decision.APPROVED
        v = il.make_verdict(decision, reasons, checked, ts, request_id)
        e.audit(v, "route.request", route.id, actor, {"train_id": train_id or ""})
        e.event_log.emit(
            "ROUTE_SET", route.id,
            f"{route.id} ({route.name}) reserved for {train_id or 'no train'}; state {route.state}",
            severity="INFORMATIONAL", train_id=train_id or "", actor=actor,
            state=str(route.state),
        )
        return v

    def infer_train(self, route) -> Optional[str]:
        """If the operator did not name a train, the one standing on the origin is the
        only one the route can be for."""
        for tid in sorted(self.e.trains_map):
            t = self.e.trains_map[tid]
            if t.section == route.origin or route.origin in t.occupied:
                return tid
        return None

    def claim(self, route, train_id: Optional[str]) -> None:
        e = self.e
        route.train_id = train_id
        route.requested_tick = e.clock.tick
        route.released_sections = []
        route.locked_sections = list(route.sections)
        route.conflicts = self.topo.conflicts_of(route.id)
        for sid in route.sections:
            sec = e.sections_map[sid]
            sec.reserved_by = route.id
        for pid in sorted(route.points):
            want = route.points[pid]
            pt = e.points_map[pid]
            pt.locked_by = route.id
            pt.claim_position = want
            if pt.position != want or not pt.detected:
                e.start_point_move(pt, want, route.id)
        if self.points_to_move(route):
            route.state = RouteState.PENDING
        else:
            self.lock(route)
        if train_id and train_id in e.trains_map:
            t = e.trains_map[train_id]
            t.route_id = route.id
            t.last_route_tick = e.clock.tick
            t.path = [sid for sid in route.sections if sid not in t.occupied]

    def lock(self, route) -> None:
        e = self.e
        for pid in sorted(route.points):
            pt = e.points_map[pid]
            pt.lock = PointLock.LOCKED_BY_ROUTE
            pt.locked_by = route.id
        route.state = RouteState.LOCKED
        for gid in route.signals:
            e.signals_map[gid].route_id = route.id
        v = il.make_verdict(
            Decision.LOCKED,
            [f"route {route.id} locked",
             f"points {', '.join(sorted(route.points)) or '(none)'} detected and locked"],
            ["I4", "I5"], e.clock.iso(), e.next_request_id(),
        )
        e.audit(v, "route.lock", route.id, "interlocking")
        e.event_log.emit(
            "ROUTE_LOCKED", route.id, f"{route.id} LOCKED", severity="INFORMATIONAL",
            train_id=route.train_id or "",
        )

    # --- per-tick progression -------------------------------------------------

    def tick(self) -> None:
        e = self.e
        for rid in sorted(e.routes_map):
            rt = e.routes_map[rid]
            if rt.state == RouteState.PENDING:
                if not self.points_to_move(rt):
                    self.lock(rt)
                elif e.clock.tick - rt.requested_tick > LOCK_TIMEOUT_TICKS:
                    stuck = self.points_to_move(rt)
                    e.alarms_mgr.raise_alarm(
                        "SWITCH_FAILURE", stuck[0],
                        f"point {stuck[0]} did not report detection within "
                        f"{LOCK_TIMEOUT_TICKS} ticks; route {rt.id} abandoned",
                        severity="HIGH", invariant="I7",
                    )
                    v = il.make_verdict(
                        Decision.REJECTED,
                        [f"point {stuck[0]} failed to detect {rt.points[stuck[0]]}",
                         "an undetected point is UNKNOWN, and UNKNOWN is never CLEAR"],
                        ["I5", "I7"], e.clock.iso(), e.next_request_id(), "I7",
                    )
                    e.audit(v, "route.lock", rt.id, "interlocking")
                    self.release_all(rt, "point failed to detect")
            if rt.state in (RouteState.LOCKED, RouteState.ACTIVE):
                # A route whose track stops being safe underneath it loses its
                # permissive aspects immediately; the aspect refresh does that via I4.
                t = e.trains_map.get(rt.train_id) if rt.train_id else None
                if t is not None and any(sid in t.occupied for sid in rt.sections):
                    if rt.state != RouteState.ACTIVE:
                        rt.state = RouteState.ACTIVE
                        e.event_log.emit(
                            "ROUTE_ACTIVE", rt.id,
                            f"{rt.id} ACTIVE: {t.id} entered the route",
                            train_id=t.id,
                        )

    # --- release --------------------------------------------------------------

    def progressive_release(self, train) -> None:
        """I6: hand back only what the train's tail has fully left, in route order."""
        e = self.e
        rid = train.route_id
        if not rid:
            return
        rt = e.routes_map[rid]
        if rt.state not in (RouteState.LOCKED, RouteState.ACTIVE):
            return
        for sid in il.releasable_sections(rt, train):
            rt.released_sections.append(sid)
            sec = e.sections_map[sid]
            if sec.reserved_by == rt.id:
                sec.reserved_by = None
            v = il.make_verdict(
                Decision.RELEASED,
                [f"{train.id} has fully cleared {sid}",
                 f"section {sid} released behind the train"],
                ["I6"], e.clock.iso(), e.next_request_id(), "I6",
            )
            e.audit(v, "route.release_section", sid, "interlocking", {"route": rt.id})
            e.event_log.emit(
                "SECTION_RELEASED", sid, f"{sid} released behind {train.id} (route {rt.id})",
                train_id=train.id, route=rt.id,
            )
            self.unlock_cleared_points(rt)
        if rt.state == RouteState.ACTIVE and len(rt.released_sections) == len(rt.sections):
            self.release_all(rt, "train cleared the whole route")
            return
        # Arrival release. A train that has run the whole route and come to a stand in
        # its last section is parked, not moving: the route is holding nothing that is
        # protecting anything. The sections it is standing on stay OCCUPIED by their
        # own track circuits, so I1 and I3 keep every other movement out of them just
        # as before, and the points behind it stay unmovable under I5 because its tail
        # is still over them. Without this the destination platform would be reserved
        # for the rest of time and the train could never be given a route out of it.
        remaining = [sid for sid in rt.sections if sid not in rt.released_sections]
        standing = set(train.occupied)
        if (
            remaining
            and not train.path
            and train.speed_kmh == 0
            and all(sid in standing for sid in remaining)
        ):
            v = il.make_verdict(
                Decision.RELEASED,
                [f"{train.id} has arrived and is standing in {remaining[-1]}",
                 f"route {rt.id} released; {', '.join(remaining)} stay OCCUPIED by "
                 f"detection, so nothing may enter them"],
                ["I6"], e.clock.iso(), e.next_request_id(), "I6",
            )
            e.audit(v, "route.release_arrival", rt.id, "interlocking",
                    {"train_id": train.id})
            self.release_all(rt, f"{train.id} arrived in {remaining[-1]}")

    def unlock_cleared_points(self, rt) -> None:
        """A point is given back once every route section it protects has been
        released: until then the train's tail may still be over the switch."""
        e = self.e
        for pid in sorted(rt.points):
            pt = e.points_map[pid]
            if pt.locked_by != rt.id:
                continue
            guarded = [sid for sid in rt.sections if sid in pt.protects]
            if guarded and all(sid in rt.released_sections for sid in guarded):
                pt.lock = PointLock.UNLOCKED
                pt.locked_by = None
                pt.claim_position = None
                e.event_log.emit("POINT_UNLOCKED", pid, f"{pid} unlocked after {rt.id} cleared")

    def release_all(self, rt, reason: str) -> None:
        e = self.e
        for sid in rt.sections:
            sec = e.sections_map[sid]
            if sec.reserved_by == rt.id:
                sec.reserved_by = None
        for pid in sorted(rt.points):
            pt = e.points_map[pid]
            if pt.locked_by == rt.id:
                pt.lock = PointLock.UNLOCKED
                pt.locked_by = None
                pt.claim_position = None
        for gid in rt.signals:
            g = e.signals_map[gid]
            if g.route_id == rt.id:
                g.route_id = None
                g.manual_hold = False
        t = e.trains_map.get(rt.train_id) if rt.train_id else None
        if t is not None and t.route_id == rt.id:
            t.route_id = None
        rt.state = RouteState.RELEASED
        rt.train_id = None
        rt.locked_sections = []
        rt.released_sections = []
        e.event_log.emit("ROUTE_RELEASED", rt.id, f"{rt.id} released: {reason}", reason=reason)

    def cancel(self, route_id: str, actor: str, request_id: str) -> Dict[str, Any]:
        e = self.e
        ts = e.clock.iso()
        rt = e.routes_map[route_id]
        if not rt.is_held():
            v = il.make_verdict(
                Decision.REJECTED,
                [f"route {route_id} is {rt.state} and holds nothing to cancel"],
                ["I9"], ts, request_id, "I9",
            )
            e.audit(v, "route.cancel", route_id, actor)
            return v
        t = e.trains_map.get(rt.train_id) if rt.train_id else None
        c6 = il.check_i6_release(rt, t, full=True)
        if not c6.ok:
            v = il.make_verdict(
                Decision.REJECTED, c6.reasons, ["I6"], ts, request_id, "I6"
            )
            e.audit(v, "route.cancel", route_id, actor)
            e.alarms_mgr.raise_alarm(
                "INTERLOCKING_REJECTION", route_id,
                f"cancellation of {route_id} refused by I6: {c6.reasons[0]}",
                invariant="I6",
            )
            return v
        self.release_all(rt, f"cancelled by {actor}")
        v = il.make_verdict(
            Decision.RELEASED, c6.reasons + [f"route {route_id} cancelled by {actor}"],
            ["I6"], ts, request_id, "I6",
        )
        e.audit(v, "route.cancel", route_id, actor)
        return v
