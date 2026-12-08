# infra/railway/sim/railsim/engine.py (owner: WS1) — the one authoritative simulation state.
#
# WHY there is exactly one Engine and it owns everything:
# Contract section 3: no database, state is in memory in the SEC. If the API layer,
# the OCC and the interlocking service each kept their own copy of "where is TR1001",
# the three would disagree and the OCC would show a safe railway while the engine
# refused routes. So the Engine is the single mutable object; everyone else reads
# state() or subscribes. The API layer (WS2) adds HTTP, roles and nothing else.
#
# WHY tick() is a fixed pipeline in a fixed order:
# The order IS the safety argument, so it is written out once, here, and not spread
# across modules:
#   1 clock           — simulated time only; the wall clock is never consulted
#   2 scenario steps  — the ONLY source of faults (determinism rule, contract 3)
#   3 points          — transitions finish, or fail to detect
#   4 comms (I8)      — anything that lost comms is driven restrictive FIRST, so
#                       every decision later in the tick sees the restrictive state
#   5 detection       — track circuits report; stale or contradicted means UNKNOWN (I7)
#   6 routes          — PENDING -> LOCKED once points are detected
#   7 aspects         — signals recomputed from I4; never upgraded past a human's RED
#   8 dispatch        — the engine's own timetable requests routes like a signaller
#   9 movement        — trains may only move where authority exists
#  10 detection again — positions changed, so the circuits must re-report before
#                       anything is released
#  11 release (I6)    — section-by-section behind the train
#  12 alarms, mode, KPIs, publish
# Detection runs twice on purpose: once so decisions are made on fresh data, once so
# a release decision is never made on last tick's occupancy.
#
# WHY the live tables are named *_map:
# The pinned public interface spells the readers eng.sections(), eng.trains() and so
# on, so those names belong to methods. The mutable dictionaries behind them get the
# _map suffix rather than something vague, and every other module addresses them that
# way: there is no second place where "the sections" could mean something else.
#
# WHY every mutating method returns a Verdict and writes the safety log:
# Contract section 5. The OCC shows the operator which invariant refused them, the
# API hands the same object back as a 409 body, and the SIEM gets the audit trail.
# A refusal is a successful safety action, not an error, so it is logged as a
# decision with an ID rather than raised as an exception.
from __future__ import annotations

import copy
import queue
from typing import Any, Dict, Iterable, List, Optional, Tuple

from . import interlocking as il
from . import scenarios as scen
from .alarms import AlarmManager
from .events import EventLog, SafetyLog, SimClock
from .model import (
    ROLE_PERMISSIONS,
    TICK_MS,
    Decision,
    OperatingMode,
    PointLock,
    PointPosition,
    RouteState,
    SectionState,
    SignalAspect,
    SignalOpState,
    SimAction,
    TrainCommand,
    TrainStatus,
)
from .routes import RouteManager
from .topology import Topology, load_topology
from .trains import TrainMover

HISTORY_LIMIT = 300
# How long every train must be held, with nothing moving anywhere, before the engine
# reports its own dispatcher as deadlocked (ticks). Generous: a single-line viaduct
# legitimately holds everything else for a while.
GRIDLOCK_TICKS = 240
SUBSCRIBER_QUEUE_MAX = 64

# Point positions an operator may actually command. TRANSITIONING and UNKNOWN are
# states the equipment reports, never orders it can be given — commanding one is
# malformed, and I9 says so.
COMMANDABLE_POSITIONS = (PointPosition.NORMAL, PointPosition.REVERSE)
SPEED_MIN, SPEED_MAX = 0.25, 10.0


class Engine:
    def __init__(
        self,
        topology_path: str,
        jsonl_path: Optional[str] = None,
        auto_dispatch: bool = True,
    ) -> None:
        """topology_path is a str path to network.json. jsonl_path, if given, is the
        append-only event sink the SIEM reads by read-only volume. auto_dispatch runs
        the engine's own timetable; tests that assert exact interlocking behaviour
        turn it off so nothing else touches the railway underneath them."""
        self.topology_path = topology_path
        self.jsonl_path = jsonl_path
        self.auto_dispatch = auto_dispatch
        self.topo: Topology = load_topology(topology_path)
        self.subscribers: List[queue.Queue] = []
        self.scenario_defs = scen.build()
        self._init_state()

    # --- lifecycle ------------------------------------------------------------

    def _init_state(self) -> None:
        """Build (or rebuild) every live object from the topology. RESET calls this, so
        a reset engine is indistinguishable from a freshly constructed one — which is
        itself a determinism property worth having."""
        topo = self.topo
        self.clock = SimClock()
        self.event_log = EventLog(self.clock, jsonl_path=self.jsonl_path)
        self.safety = SafetyLog(self.clock, jsonl_path=self.jsonl_path)
        self.alarms_mgr = AlarmManager(self.clock, self.event_log)
        self.alarms_mgr.publisher = self.publish

        self.sections_map = {sid: copy.deepcopy(s) for sid, s in topo.sections.items()}
        self.points_map = {pid: copy.deepcopy(p) for pid, p in topo.points.items()}
        self.signals_map = {gid: copy.deepcopy(g) for gid, g in topo.signals.items()}
        self.routes_map = {rid: copy.deepcopy(r) for rid, r in topo.routes.items()}
        self.trains_map = {tid: copy.deepcopy(t) for tid, t in topo.trains.items()}
        for z in topo.zones.values():
            z.comms_ok = True
            z.locked = False

        self.request_seq = 0
        self.paused = False
        self.speed = 1.0
        self.mode = OperatingMode.NORMAL
        self.scenario: Optional[str] = None
        self.scenario_steps: List[Tuple[int, Any]] = []
        self._gridlock_since: Optional[int] = None
        self.train_hist: Dict[str, List[Dict[str, Any]]] = {t: [] for t in self.trains_map}
        self.signal_hist: Dict[str, List[Dict[str, Any]]] = {g: [] for g in self.signals_map}

        # (approach section, guarded section) -> signal. Built once; movement asks it
        # on every tick and must never scan the signal table.
        self.boundary_signals: Dict[Tuple[str, str], str] = {}
        for gid, g in self.signals_map.items():
            self.boundary_signals[(g.from_section, g.guards_section)] = gid

        self.mover = TrainMover(self)
        self.routemgr = RouteManager(self)
        for tid in sorted(self.trains_map):
            self.mover.place_initial(self.trains_map[tid])
        self._update_detection()
        self._refresh_aspects()
        for tid in sorted(self.trains_map):
            self.record_train_history(self.trains_map[tid], "INITIAL")
        for gid in sorted(self.signals_map):
            self.record_signal_history(self.signals_map[gid], "initial state")
        self.event_log.emit(
            "SIM_INIT", "simulation",
            f"engine initialised from {self.topo.meta.get('network_name', 'network.json')}: "
            f"{len(self.sections_map)} sections, {len(self.routes_map)} routes, "
            f"{len(self.trains_map)} trains",
        )

    # --- identity / audit -----------------------------------------------------

    def next_request_id(self) -> str:
        self.request_seq += 1
        return "rq-%06d" % self.request_seq

    def audit(
        self, verdict: Dict[str, Any], kind: str, asset: str, actor: str,
        detail: Optional[Dict] = None,
    ) -> Dict[str, Any]:
        rec = self.safety.record(verdict, kind, asset, actor, detail)
        self.publish("safety", rec)
        return rec

    def publish(self, kind: str, payload: Any) -> None:
        for q in list(self.subscribers):
            try:
                q.put_nowait((kind, payload))
            except queue.Full:
                # A slow SSE client must not stall the interlocking. It catches up
                # from the next full state frame.
                pass

    def subscribe(self) -> queue.Queue:
        q: queue.Queue = queue.Queue(maxsize=SUBSCRIBER_QUEUE_MAX)
        self.subscribers.append(q)
        return q

    def unsubscribe(self, q: queue.Queue) -> None:
        if q in self.subscribers:
            self.subscribers.remove(q)

    # --- the tick -------------------------------------------------------------

    def tick(self) -> Dict[str, Any]:
        """Advance exactly TICK_MS of simulated time. Pure with respect to simulated
        time: no wall clock, no randomness, no input that is not an injected fault."""
        if self.paused:
            return self.state()
        self.clock.advance()
        self._run_scenario_steps()
        self._tick_points()
        self._enforce_comms()
        self._update_detection()
        self.routemgr.tick()
        self._refresh_aspects()
        self._dispatch()
        self.mover.tick()
        self._update_detection()
        for tid in sorted(self.trains_map):
            self.routemgr.progressive_release(self.trains_map[tid])
        self._update_detection()
        # Aspects are refreshed a SECOND time, after the trains have moved and the
        # circuits have been read again. A signal is a function of the interlocking
        # state, so the state this tick publishes must be the state the signals are
        # showing: without this pass a signal could be published still showing YELLOW
        # for one tick after a train dropped the circuit ahead of it, which is exactly
        # the "signal shows a permissive aspect over an occupied section" condition
        # that I4 forbids (test_no_signal_ever_shows_a_permissive_aspect_it_should_not).
        self._refresh_aspects()
        self._sweep_alarms()
        self._check_gridlock()
        self._update_mode()
        st = self.state()
        self.publish("state", st)
        return st

    # --- 3. points ------------------------------------------------------------

    def start_point_move(self, pt, want: str, by: str) -> None:
        pt.commanded = PointPosition(want)
        pt.position = PointPosition.TRANSITIONING
        pt.detected = False
        pt.transition_remaining = pt.transition_ticks
        pt.last_move_tick = self.clock.tick
        self.event_log.emit(
            "POINT_MOVING", pt.id,
            f"{pt.id} commanded to {want} by {by} ({pt.transition_ticks} ticks)",
            commanded=str(want), by=by,
        )

    def _tick_points(self) -> None:
        for pid in sorted(self.points_map):
            p = self.points_map[pid]
            if not p.comms_ok or not self.topo.zones[p.zone].comms_ok:
                # I7/I8: a point we cannot interrogate has no known position. It is
                # UNKNOWN, which I4 and train movement both refuse to read as CLEAR.
                if p.position != PointPosition.UNKNOWN or p.detected:
                    p.position = PointPosition.UNKNOWN
                    p.detected = False
                    self.event_log.emit(
                        "POINT_UNKNOWN", pid,
                        f"{pid} position UNKNOWN: communication lost",
                        severity="HIGH",
                    )
                self.alarms_mgr.raise_alarm(
                    "COMMUNICATION_LOSS", pid,
                    f"no communication with point {pid}; position UNKNOWN",
                    invariant="I8",
                )
                continue
            if p.transition_remaining > 0:
                p.transition_remaining -= 1
                if p.transition_remaining == 0:
                    if p.faulted:
                        p.position = PointPosition.UNKNOWN
                        p.detected = False
                        self.alarms_mgr.raise_alarm(
                            "SWITCH_FAILURE", pid,
                            f"{pid} failed to detect {p.commanded}; position UNKNOWN",
                            severity="HIGH", invariant="I7",
                        )
                        self.event_log.emit(
                            "POINT_FAILED", pid,
                            f"{pid} did not detect {p.commanded}: switch failure",
                            severity="HIGH",
                        )
                    else:
                        p.position = p.commanded
                        p.detected = True
                        self.event_log.emit(
                            "POINT_DETECTED", pid, f"{pid} detected {p.position}",
                            position=str(p.position),
                        )

    # --- 4. comms (I8) --------------------------------------------------------

    def _enforce_comms(self) -> None:
        """I8: everything that has lost communication is driven to its most restrictive
        state. The aspect itself is set in _refresh_aspects (which reads comms_ok
        before anything else) and the train in the mover; this method raises the
        alarms, so the condition is visible and not merely implied by a dark signal."""
        for zid in sorted(self.topo.zones):
            z = self.topo.zones[zid]
            if not z.comms_ok:
                self.alarms_mgr.raise_alarm(
                    "COMMUNICATION_LOSS", zid,
                    f"zone {zid} ({z.name}) is unreachable: its signals are DARK and "
                    f"its sections are going UNKNOWN",
                    severity="CRITICAL", invariant="I8",
                )
        for gid in sorted(self.signals_map):
            if not self.signals_map[gid].comms_ok:
                self.alarms_mgr.raise_alarm(
                    "COMMUNICATION_LOSS", gid,
                    f"no communication with signal {gid}; driven DARK",
                    invariant="I8",
                )
        for tid in sorted(self.trains_map):
            t = self.trains_map[tid]
            if not t.comms_ok:
                self.alarms_mgr.raise_alarm(
                    "COMMUNICATION_LOSS", tid,
                    f"no communication with train {tid} ({t.number}): reported "
                    f"COMMUNICATION_LOST and treated as stationary",
                    severity="CRITICAL", invariant="I8",
                )

    # --- 5. detection ---------------------------------------------------------

    def _update_detection(self) -> None:
        """What the track circuits report, and therefore what the interlocking is
        allowed to believe. A circuit in a zone that has lost comms simply stops
        reporting, which makes it stale, which makes it UNKNOWN (I7) — the fail-safe
        direction, with no special case needed."""
        tick = self.clock.tick
        physical: Dict[str, List[str]] = {sid: [] for sid in self.sections_map}
        for tid in sorted(self.trains_map):
            for sid in self.trains_map[tid].occupied:
                if sid in physical:
                    physical[sid].append(tid)
        for sid in sorted(self.sections_map):
            sec = self.sections_map[sid]
            if self.topo.zones[sec.zone].comms_ok:
                sec.last_update_tick = tick
            here = physical[sid]
            sec.occupied_by = here
            report = sec.sensor_force or (
                SectionState.OCCUPIED if here else SectionState.CLEAR
            )
            # A circuit insisting CLEAR while the train describer says a train stands
            # there is a contradiction, and the safe reading of a contradiction is
            # UNKNOWN rather than the optimistic one (I7; scenario SC09).
            was_inconsistent = sec.inconsistent
            sec.inconsistent = bool(sec.sensor_force == SectionState.CLEAR and here)
            if sec.inconsistent and not was_inconsistent:
                self.alarms_mgr.raise_alarm(
                    "SENSOR_FAILURE", sid,
                    f"{sid} reports CLEAR while {here[0]} is detected on it; the "
                    f"section is treated as UNKNOWN",
                    severity="HIGH", invariant="I7",
                )
                self.event_log.emit(
                    "SENSOR_INCONSISTENT", sid,
                    f"{sid} detection contradicts the train describer ({', '.join(here)})",
                    severity="HIGH",
                )
            prev = sec.state
            if sec.sensor_faulted:
                sec.state = SectionState.FAULT
            elif sec.inconsistent or il.is_stale(sec, tick):
                sec.state = SectionState.UNKNOWN
            elif report == SectionState.UNKNOWN:
                sec.state = SectionState.UNKNOWN
            elif report == SectionState.OCCUPIED:
                sec.state = SectionState.OCCUPIED
            elif sec.blocked:
                sec.state = SectionState.BLOCKED
            elif sec.reserved_by:
                sec.state = SectionState.RESERVED
            else:
                sec.state = SectionState.CLEAR
            if prev != sec.state and tick > 0:
                self.event_log.emit(
                    "SECTION_STATE", sid, f"{sid} {prev} -> {sec.state}",
                    severity="INFORMATIONAL" if sec.state in (
                        SectionState.CLEAR, SectionState.OCCUPIED, SectionState.RESERVED
                    ) else "HIGH",
                    previous=str(prev), state=str(sec.state),
                    occupied_by=",".join(here),
                )

    # --- 7. aspects -----------------------------------------------------------

    def _refresh_aspects(self) -> None:
        """Signals are a FUNCTION of the interlocking state, recomputed every tick.
        That is what makes them fail-safe: when the state stops supporting a permissive
        aspect the aspect goes away on the next tick, without anyone asking it to."""
        for gid in sorted(self.signals_map):
            g = self.signals_map[gid]
            if not g.comms_ok or not self.topo.zones[g.zone].comms_ok:
                self._apply_aspect(g, SignalAspect.DARK, SignalOpState.COMMS_LOST,
                                   "communication lost (I8)")
                continue
            if g.faulted:
                self._apply_aspect(g, SignalAspect.FAULT, SignalOpState.FAILED,
                                   "lamp/driver failure")
                continue
            if g.manual_hold:
                self._apply_aspect(g, SignalAspect.RED, SignalOpState.NORMAL,
                                   "held at danger by the operator")
                continue
            holder = self._holding_route(g)
            if holder is None:
                self._apply_aspect(g, SignalAspect.RED, SignalOpState.NORMAL,
                                   "no locked route")
                continue
            chk = il.check_i4_signal_aspect(
                self.topo, self.sections_map, self.points_map, self.routes_map,
                g, SignalAspect.GREEN,
            )
            if not chk.ok:
                self._apply_aspect(g, SignalAspect.RED, SignalOpState.NORMAL,
                                   f"I4: {chk.reasons[0]}")
                continue
            onward_clear = self._onward_clear(holder)
            self._apply_aspect(
                g,
                SignalAspect.GREEN if onward_clear else SignalAspect.YELLOW,
                SignalOpState.NORMAL,
                f"route {holder.id} {holder.state}"
                + ("" if onward_clear else "; next block beyond the route is not clear"),
            )

    def _holding_route(self, g):
        return il.authorising_route(self.routes_map, g)

    def _onward_clear(self, rt) -> bool:
        """Is the block beyond the end of the route clear? That is the difference
        between GREEN and YELLOW: a caution means 'the authority ends soon'."""
        node = self.topo.shared_node(rt.origin, rt.sections[0])
        if node is None:
            return False
        cur = rt.origin
        for sid in rt.sections:
            node = self.topo.other_node(sid, node)
            cur = sid
        onward = self.topo.onward_sections(cur, node)
        if len(onward) != 1:
            return False
        return self.sections_map[onward[0]].state == SectionState.CLEAR

    def _apply_aspect(self, g, aspect: str, op: str, why: str) -> None:
        if g.aspect == aspect and g.op_state == op:
            return
        prev = g.aspect
        g.aspect = SignalAspect(aspect)
        g.op_state = SignalOpState(op)
        g.last_change_tick = self.clock.tick
        self.event_log.emit(
            "SIGNAL_ASPECT", g.id, f"{g.id} {prev} -> {aspect}: {why}",
            severity="HIGH" if aspect in (SignalAspect.FAULT, SignalAspect.DARK)
            else "INFORMATIONAL",
            previous=str(prev), aspect=str(aspect), reason=why,
        )
        self.record_signal_history(g, why)

    # --- 8. dispatch ----------------------------------------------------------

    def _dispatch(self) -> None:
        """The engine's own signaller. It requests routes through exactly the same
        interlocking as a human operator — there is no privileged path — and it works
        the trains NEAREST their booked stop first, so the queue for a platform is
        decided by who is closest and not by who happens to be asked first.

        Two guards keep a linear railway from gridlocking while every individual
        decision stays correct. The corridor rule refuses to run a train towards a
        train that is facing it. The platform rule refuses to run a train towards a
        station with nowhere to put it, counting the trains already closer to it. Both
        are REGULATION, not interlocking: they decide what to ask for, never what is
        safe. A train that cannot be dispatched for any other reason claims no
        platform, so one blocked movement cannot hold a platform hostage.
        """
        if not self.auto_dispatch:
            return
        queue_order: List[Tuple[int, int, str, str]] = []
        for tid in sorted(self.trains_map):
            t = self.trains_map[tid]
            if t.route_id or not t.comms_ok or t.emergency or t.paused or t.stop_commanded:
                continue
            if t.stop_at is not None:
                continue
            # Progress is measured towards the FINAL destination, room towards the
            # NEXT booked stop. Both are needed and they are different questions.
            # Measured against the next stop alone a northbound train calling at the
            # Junction would happily be put into Junction platform 2 — which has no
            # northbound exit in this topology, so it would arrive and never leave.
            # Measured against the destination alone a train would be sent down a
            # corridor towards a station whose platforms are all occupied.
            here = self.topo.hops_to_station(t.section, t.destination)
            # Longest without a route goes first, then nearest its destination, then
            # by train id. Waiting time rather than distance as the primary key is
            # what makes this fair: on distance alone a short shuttle with a lucky
            # tie-break takes the corridor every time and the trains behind it never
            # move again, which looks exactly like a deadlock and is really a queue
            # with no memory.
            queue_order.append(
                (t.last_route_tick, 999 if here is None else here, tid,
                 t.next_stop or t.destination)
            )
        queue_order.sort()
        claimed: Dict[str, int] = {}
        for _last, here, tid, goal in queue_order:
            t = self.trains_map[tid]
            rid = self._best_route_for(t, t.destination, here)
            if rid is None:
                t.regulation_note = ""
                continue
            if not self._station_has_room(goal, t, claimed.get(goal, 0)):
                # Say so, rather than leaving the train looking mysteriously idle.
                t.regulation_note = (
                    f"regulation: waiting for a platform at {goal}"
                    f" ({self.topo.stations[goal].name})"
                    if goal in self.topo.stations else f"regulation: no room at {goal}"
                )
                continue
            t.regulation_note = ""
            claimed[goal] = claimed.get(goal, 0) + 1
            self.routemgr.request(
                t.section, self.routes_map[rid].destination, t.id, "auto-dispatch",
                self.next_request_id(),
            )

    def _best_route_for(self, t, goal: str, here: int) -> Optional[str]:
        """The available route from where this train stands that gets it closest to
        its booked stop. None if there is nothing it can legally be given."""
        best: Optional[Tuple[int, str]] = None
        for rid in self.topo.routes_from.get(t.section, []):
            rt = self.routes_map[rid]
            if rt.is_held():
                continue
            if rt.sections[0] not in self.topo.onward_sections(t.section, t.to_node):
                continue
            d = self.topo.hops_to_station(rt.destination, goal)
            if d is None or d >= here:
                continue
            if self._corridor_busy(self._dispatch_chain(rt), t, rt):
                continue
            # Pre-validate with the same invariants the request itself will run. The
            # dispatcher is the engine's own signaller deciding whether to ASK, so its
            # "not yet" must not land in the safety log as a refusal: that log is the
            # record of decisions taken on real requests, and filling it with the
            # dispatcher's patience would make it useless as an audit trail.
            if self.routemgr.validate(rt, t.id)[2] is not None:
                continue
            if best is None or (d, rid) < best:
                best = (d, rid)
        return None if best is None else best[1]

    def _station_has_room(self, station_id: str, t, already_claimed: int = 0) -> bool:
        """Will there be a platform at `station_id` for THIS train when it gets there?
        Free platforms are counted, less the ones claimed earlier in this same tick,
        and a train is held back if the trains already closer to the station and booked
        to call there would use them all up. Nearest wins, ties broken by train id, so
        the outcome is identical on every run."""
        platforms = self.topo.platforms_of_station.get(station_id, [])
        if not platforms:
            return True
        if any(sid in t.occupied for sid in platforms):
            return True
        free_sids: List[str] = []
        free_any = 0
        for sid in platforms:
            sec = self.sections_map[sid]
            if sec.occupied_by or sec.reserved_by is not None:
                continue
            if sec.state not in (SectionState.CLEAR, SectionState.RESERVED):
                continue
            free_any += 1
            if self._platform_usable(sid, t):
                free_sids.append(sid)
        free = len(free_sids) - already_claimed
        free_any -= already_claimed
        if free <= 0:
            return False
        # Who else is in the queue for those platforms? A train counts if it is
        # already COMMITTED to the station — it holds a route towards it, or it is
        # standing out on the road rather than in a platform — AND it is nearer the
        # station than this train is. Both halves earn their place:
        #
        #   * Committed only. A train waiting in a platform somewhere has been
        #     promised nothing; counting it would let a train that cannot move for an
        #     unrelated reason hold a platform hostage against the very train that is
        #     blocking it, which is a deadlock built from two correct decisions.
        #   * Nearer only. The ordering has to be antisymmetric or two trains
        #     approaching the same single free platform from opposite ends each count
        #     the other and neither ever moves. Nearest wins, ties by train id, and
        #     'nearest' rather than 'longest waiting' on purpose: a train already out
        #     on the road cannot be told to wait somewhere else, and stranding it in a
        #     corridor is exactly what gridlocks a linear railway.
        mine = self._queue_key(t, station_id)
        ahead = 0
        for other_id in sorted(self.trains_map):
            if other_id == t.id:
                continue
            o = self.trains_map[other_id]
            if (o.next_stop or o.destination) != station_id:
                continue
            if any(sid in o.occupied for sid in platforms):
                continue  # already standing at the station: not queueing for it
            committed = (
                o.route_id is not None
                or self.sections_map[o.section].platform is None
            )
            if not committed:
                continue
            # ...and only if it is queueing for a platform THIS train could have used.
            # A train coming down the Northern Line can only be admitted to Junction
            # platform 1, so it is no competition at all for a train from the west
            # whose only free option is platform 2.
            if not any(self._platform_usable(sid, o) for sid in free_sids):
                continue
            if self._queue_key(o, station_id) < mine:
                ahead += 1
        # Two counts, two questions. There has to be a platform THIS train can use,
        # with nobody closer in the queue for it; and a train only CALLING here needs
        # the station to keep one platform spare, because it will leave again and
        # something may have to come the other way to let it out. Two trains at each
        # end of a single-line shuttle, all four wanting to cross, is a state that no
        # sequence of safe moves recovers — there is nowhere for anything to go — so
        # the reserve is held at dispatch time, which is the last moment it can be.
        #
        # This is a heuristic and it is not free. On this layout, with the maintenance
        # unit stabled in the Junction siding, the Junction rarely has two platforms
        # free at once, so the two InterCity services — which call there rather than
        # terminate — spend long periods held at their platforms while the three short
        # shuttles run. That is reported, not hidden: the train carries a
        # regulation_note saying which station it is waiting for a platform at, its
        # delay climbs, and a TRAIN_DELAY alarm is raised. Tried and rejected: no
        # reserve at all (the railway reaches a terminal four-train standoff within
        # about 2000 ticks), and a reserve for terminating trains instead (nothing
        # moves at all from tick 0, because the booked starting positions already fill
        # the Junction). An over-subscribed railway cannot be regulated into
        # satisfying everyone, and the honest options were a railway that stops dead
        # or one that runs and says who is waiting.
        need = 1 if station_id == t.destination else 2
        return free >= ahead + 1 and free_any >= need

    def _platform_usable(self, section_id: str, t) -> bool:
        """Is this platform ON THIS TRAIN'S WAY? True when going through it costs no
        more than the train's shortest path to its destination does.

        Platforms are not interchangeable and counting them as if they were is what
        gridlocks this layout. Junction platform 2 is served from the west and leads
        only back to the west: it is a good platform for a train terminating there or
        bound for Central, and a trap for one bound for North Terminal, which would
        arrive and never leave. A train coming down the Northern Line cannot reach it
        at all without reversing. Both facts fall out of this one test, so the
        dispatcher counts a platform as room only for the trains that could really
        use it."""
        to_here = self.topo.hops(t.section, section_id)
        onward = self.topo.hops_to_station(section_id, t.destination)
        total = self.topo.hops_to_station(t.section, t.destination)
        if to_here is None or onward is None or total is None:
            return False
        return to_here + onward == total

    def _queue_key(self, t, station_id: str) -> Tuple[int, str]:
        d = self.topo.hops_to_station(t.section, station_id)
        return (999 if d is None else d, t.id)

    def _has_forward_route(self, section_id: str, via_node: str) -> bool:
        onward = self.topo.onward_sections(section_id, via_node)
        return any(
            self.routes_map[rid].sections[0] in onward
            for rid in self.topo.routes_from.get(section_id, [])
        )

    def _dispatch_chain(self, rt) -> List[Tuple[str, str, bool]]:
        """The route's own sections plus the unsignalled plain line beyond it, up to and
        including the next place a route can be set — the next regulation point. Each
        section is paired with the node a movement would ENTER it by, which is what
        makes it possible to tell an opposing train from one going the same way."""
        node = self.topo.shared_node(rt.origin, rt.sections[0])
        if node is None:
            return [(sid, "", True) for sid in rt.sections]
        chain: List[Tuple[str, str, bool]] = []
        cur = rt.origin
        for sid in rt.sections:
            chain.append((sid, node, True))
            node = self.topo.other_node(sid, node)
            cur = sid
        for _ in range(4):
            if self._has_forward_route(cur, node):
                break
            onward = self.topo.onward_sections(cur, node)
            if len(onward) != 1:
                break
            cur = onward[0]
            chain.append((cur, node, False))
            node = self.topo.other_node(cur, node)
        return chain

    def _corridor_busy(self, chain: Iterable[Tuple[str, str, bool]], t, rt) -> bool:
        """Would setting this route run the train into something it cannot pass?
        On the route's OWN sections any other train blocks it — I3 would refuse the
        request anyway. On the plain line BEYOND the route only an opposing train
        blocks it: a train ahead going the same way is fine, the block signals and I1
        keep them apart and the follower simply closes up, whereas on a single line two
        trains facing each other would each hold what the other needs and both would
        stand there forever. 'Facing us' means heading for the node this movement would
        enter that section by."""
        for sid, entry_node, on_route in chain:
            sec = self.sections_map[sid]
            if sec.reserved_by not in (None, rt.id):
                return True
            if sec.state in (SectionState.FAULT, SectionState.BLOCKED, SectionState.UNKNOWN):
                return True
            for other_id in sec.occupied_by:
                if other_id == t.id:
                    continue
                other = self.trains_map[other_id]
                if on_route or other.to_node == entry_node:
                    return True
                if not other.comms_ok or other.emergency:
                    return True
        return False

    # --- 12. alarms, mode, KPIs ----------------------------------------------

    def _sweep_alarms(self) -> None:
        """Clear the alarms whose cause has demonstrably gone. Nothing else clears an
        alarm — acknowledging never does (contract section 6) — and a delay is not
        cleared at all, because the time was really lost."""
        for a in list(self.alarms_mgr.active()):
            cat, asset = str(a.category), a.asset
            if cat == "COMMUNICATION_LOSS":
                restored = (
                    (asset in self.signals_map and self.signals_map[asset].comms_ok)
                    or (asset in self.trains_map and self.trains_map[asset].comms_ok)
                    or (asset in self.topo.zones and self.topo.zones[asset].comms_ok)
                    or (asset in self.points_map and self.points_map[asset].comms_ok
                        and self.topo.zones[self.points_map[asset].zone].comms_ok)
                )
                if restored:
                    self.alarms_mgr.clear(cat, asset, "communication restored")
            elif cat == "SIGNAL_FAILURE" and asset in self.signals_map:
                if not self.signals_map[asset].faulted:
                    self.alarms_mgr.clear(cat, asset, "signal repaired")
            elif cat == "SWITCH_FAILURE" and asset in self.points_map:
                p = self.points_map[asset]
                if not p.faulted and p.detected:
                    self.alarms_mgr.clear(cat, asset, "point detected in position")
            elif cat == "SENSOR_FAILURE" and asset in self.sections_map:
                if not self.sections_map[asset].inconsistent:
                    self.alarms_mgr.clear(cat, asset, "detection consistent again")
            elif cat == "TRACK_OCCUPANCY_FAULT" and asset in self.sections_map:
                sec = self.sections_map[asset]
                if sec.sensor_force is None and not sec.sensor_faulted:
                    self.alarms_mgr.clear(cat, asset, "track circuit healthy")

    def _check_gridlock(self) -> None:
        """Honesty check on the regulator, not on the interlocking.

        The dispatcher's rules are meant to make a state where nothing can move
        unreachable, but they are heuristics about a railway, not a proof. If every
        train really is held and no route is held either, for long enough that it
        cannot be ordinary congestion, that is reported as a SIMULATOR_FAULT with the
        reason each train gives — rather than left to look like a quiet timetable.
        The interlocking is not implicated: every train is standing still because it
        was refused authority, which is the safe answer."""
        moving = any(
            t.speed_kmh > 0 or t.dwell_remaining > 0 or t.route_id
            for t in self.trains_map.values()
        )
        waiting = [
            t for t in self.trains_map.values()
            if t.held and not t.paused and not t.stop_commanded and t.comms_ok
            and not t.emergency
        ]
        if moving or not waiting:
            self._gridlock_since = None
            self.alarms_mgr.clear("SIMULATOR_FAULT", "dispatcher", "a movement started")
            return
        if self._gridlock_since is None:
            self._gridlock_since = self.clock.tick
            return
        if self.clock.tick - self._gridlock_since >= GRIDLOCK_TICKS:
            self.alarms_mgr.raise_alarm(
                "SIMULATOR_FAULT", "dispatcher",
                "automatic dispatch is deadlocked: "
                + "; ".join(f"{t.id} held ({t.hold_reason})" for t in waiting[:4]),
                severity="MEDIUM",
            )

    def _update_mode(self) -> None:
        prev = self.mode
        if self.paused:
            mode = OperatingMode.SIMULATION_PAUSED
        elif any(t.emergency for t in self.trains_map.values()):
            mode = OperatingMode.EMERGENCY_SIMULATION
        elif any(p.lock == PointLock.LOCKED_MAINTENANCE for p in self.points_map.values()):
            mode = OperatingMode.MAINTENANCE
        elif (
            any(not z.comms_ok for z in self.topo.zones.values())
            or any(not g.comms_ok or g.faulted for g in self.signals_map.values())
            or any(p.faulted or not p.comms_ok for p in self.points_map.values())
            or any(
                s.sensor_faulted or s.inconsistent or s.sensor_force or s.blocked
                for s in self.sections_map.values()
            )
            or any(not t.comms_ok for t in self.trains_map.values())
        ):
            mode = OperatingMode.DEGRADED
        else:
            mode = OperatingMode.NORMAL
        self.mode = mode
        if mode != prev:
            self.event_log.emit(
                "MODE_CHANGE", "simulation", f"operating mode {prev} -> {mode}",
                severity="HIGH" if mode != OperatingMode.NORMAL else "INFORMATIONAL",
                previous=str(prev), mode=str(mode),
            )

    def kpis(self) -> Dict[str, int]:
        secs = self.sections_map.values()
        return {
            "trains_total": len(self.trains_map),
            "trains_moving": sum(1 for t in self.trains_map.values() if t.speed_kmh > 0),
            "trains_stopped": sum(1 for t in self.trains_map.values() if t.speed_kmh <= 0),
            "sections_occupied": sum(1 for s in secs if s.state == SectionState.OCCUPIED),
            "sections_clear": sum(1 for s in secs if s.state == SectionState.CLEAR),
            "sections_faulted": sum(
                1 for s in secs if s.state in (SectionState.FAULT, SectionState.UNKNOWN)
            ),
            "routes_active": sum(
                1 for r in self.routes_map.values() if r.state == RouteState.ACTIVE
            ),
            "routes_reserved": sum(
                1 for r in self.routes_map.values()
                if r.state in (RouteState.PENDING, RouteState.LOCKED)
            ),
            "signals_total": len(self.signals_map),
            "signals_faulted": sum(
                1 for g in self.signals_map.values()
                if g.op_state in (SignalOpState.FAILED, SignalOpState.COMMS_LOST)
            ),
            "points_total": len(self.points_map),
            "points_faulted": sum(
                1 for p in self.points_map.values()
                if p.faulted or not p.detected or p.position == PointPosition.UNKNOWN
            ),
            "alarms_active": self.alarms_mgr.active_count(),
        }

    # --- serialisation --------------------------------------------------------

    def serialise_section(self, s) -> Dict[str, Any]:
        return {
            "id": s.id, "name": s.name, "state": str(s.state),
            "occupied_by": list(s.occupied_by), "reserved_by": s.reserved_by,
            "zone": s.zone, "station": s.station, "platform": s.platform,
            "length_m": s.length_m, "from": s.from_node, "to": s.to_node,
            "exclusive": s.exclusive, "bidirectional": s.bidirectional,
            "single_line": s.single_line, "geometry": [list(p) for p in s.geometry],
            "last_update_tick": s.last_update_tick, "stale": il.is_stale(s, self.clock.tick),
            "inconsistent": s.inconsistent, "blocked": s.blocked,
            "sensor_faulted": s.sensor_faulted,
        }

    def serialise_signal(self, g) -> Dict[str, Any]:
        return {
            "id": g.id, "name": g.name, "type": g.type, "zone": g.zone,
            "aspect": str(g.aspect), "op_state": str(g.op_state),
            "guards_section": g.guards_section, "from_section": g.from_section,
            "direction": str(g.direction), "at": list(g.at),
            "comms_ok": g.comms_ok, "manual_hold": g.manual_hold, "faulted": g.faulted,
            "route_id": g.route_id, "last_change_tick": g.last_change_tick,
        }

    def serialise_point(self, p) -> Dict[str, Any]:
        return {
            "id": p.id, "name": p.name, "zone": p.zone, "node": p.node, "at": list(p.at),
            "position": str(p.position), "commanded": str(p.commanded),
            "detected": p.detected, "lock": str(p.lock), "locked_by": p.locked_by,
            "claim_position": p.claim_position,
            "transition_remaining": p.transition_remaining,
            "transition_ticks": p.transition_ticks, "common": p.common,
            "normal_to": p.normal_to, "reverse_to": p.reverse_to,
            "protects": list(p.protects), "faulted": p.faulted, "comms_ok": p.comms_ok,
            "legs": {k: [list(q) for q in v] for k, v in p.legs.items()},
        }

    def serialise_route(self, r) -> Dict[str, Any]:
        return {
            "id": r.id, "name": r.name, "origin": r.origin, "destination": r.destination,
            "direction": str(r.direction), "sections": list(r.sections),
            "points": dict(r.points), "signals": list(r.signals),
            "entry_signal": r.entry_signal, "state": str(r.state),
            "train_id": r.train_id, "released_sections": list(r.released_sections),
            "conflicts": self.topo.conflicts_of(r.id), "requested_tick": r.requested_tick,
        }

    def serialise_train(self, t) -> Dict[str, Any]:
        sec = self.sections_map[t.section]
        frac = 0.0 if sec.length_m == 0 else max(0.0, min(1.0, t.offset_m / sec.length_m))
        return {
            "id": t.id, "number": t.number, "type": t.type, "status": str(t.status),
            "section": t.section, "offset_m": round(t.offset_m, 2),
            "progress": round(frac, 4),
            "at": self.topo.point_on_section(t.section, frac, t.from_node),
            "speed_kmh": round(t.speed_kmh, 1), "max_speed_kmh": t.max_speed_kmh,
            "direction": str(t.direction), "destination": t.destination,
            "next_stop": t.next_stop, "occupied": list(t.occupied),
            "route_id": t.route_id, "delay_s": round(t.delay_s, 1),
            "dwell_remaining": t.dwell_remaining, "comms_ok": t.comms_ok,
            "held": t.held, "hold_reason": t.hold_reason,
            "regulation_note": t.regulation_note, "length_m": t.length_m,
            "stops_made": t.stops_made, "from_node": t.from_node, "to_node": t.to_node,
            "emergency": t.emergency, "paused": t.paused,
        }

    def serialise_zone(self, z) -> Dict[str, Any]:
        locked_points = sorted(
            pid for pid in z.points if self.points_map[pid].lock != PointLock.UNLOCKED
        )
        return {
            "id": z.id, "name": z.name, "sections": list(z.sections),
            "points": list(z.points), "signals": list(z.signals),
            "comms_ok": z.comms_ok, "locked": bool(locked_points),
            "locked_points": locked_points,
            "reserved_routes": sorted(
                rid for rid, r in self.routes_map.items()
                if r.is_held() and any(s in z.sections for s in r.sections)
            ),
            "sections_occupied": sorted(
                sid for sid in z.sections
                if self.sections_map[sid].state == SectionState.OCCUPIED
            ),
        }

    def serialise_station(self, st) -> Dict[str, Any]:
        return {
            "id": st.id, "name": st.name, "code": st.code, "at": list(st.at),
            "zone": st.zone,
            "platforms": [
                {
                    "id": pf.id, "name": pf.name, "section": pf.section,
                    "length_m": pf.length_m,
                    "state": str(self.sections_map[pf.section].state),
                    "occupied_by": list(self.sections_map[pf.section].occupied_by),
                }
                for pf in st.platforms
            ],
        }

    def state(self) -> Dict[str, Any]:
        """Exactly the GET /api/v1/state payload of contract section 6."""
        return {
            "tick": self.clock.tick,
            "sim_time": self.clock.iso(),
            "mode": str(self.mode),
            "paused": self.paused,
            "speed": self.speed,
            "scenario": self.scenario,
            "trains": self.trains(),
            "sections": self.sections(),
            "signals": self.signals(),
            "points": self.points(),
            "routes": self.routes(),
            "zones": self.zones(),
            "kpis": self.kpis(),
            "alarms_recent": self.alarms_mgr.recent(10),
            "events_recent": self.event_log.recent(20),
        }

    def topology_raw(self) -> Dict[str, Any]:
        return self.topo.raw

    # --- read API (the pinned readers) ---------------------------------------

    def trains(self) -> List[Dict[str, Any]]:
        return [self.serialise_train(self.trains_map[t]) for t in sorted(self.trains_map)]

    def sections(self) -> List[Dict[str, Any]]:
        return [self.serialise_section(self.sections_map[s]) for s in sorted(self.sections_map)]

    def signals(self) -> List[Dict[str, Any]]:
        return [self.serialise_signal(self.signals_map[g]) for g in sorted(self.signals_map)]

    def points(self) -> List[Dict[str, Any]]:
        return [self.serialise_point(self.points_map[p]) for p in sorted(self.points_map)]

    def routes(self) -> List[Dict[str, Any]]:
        return [self.serialise_route(self.routes_map[r]) for r in sorted(self.routes_map)]

    def zones(self) -> List[Dict[str, Any]]:
        return [self.serialise_zone(self.topo.zones[z]) for z in sorted(self.topo.zones)]

    def stations(self) -> List[Dict[str, Any]]:
        return [self.serialise_station(self.topo.stations[s]) for s in sorted(self.topo.stations)]

    def alarms(
        self, severity: Optional[str] = None, category: Optional[str] = None,
        status: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        return self.alarms_mgr.query(severity, category, status)

    def events(
        self, type: Optional[str] = None, asset: Optional[str] = None,
        since: Optional[str] = None, limit: int = 200,
    ) -> List[Dict[str, Any]]:
        return self.event_log.query(type, asset, since, limit)

    def safety_log(self, limit: int = 200) -> List[Dict[str, Any]]:
        return self.safety.query(limit)

    def invariants(self) -> List[Dict[str, Any]]:
        """The I1-I9 table with live pass/fail, for the read-only interlocking service."""
        return il.invariant_table(
            self.topo, self.sections_map, self.points_map, self.signals_map,
            self.routes_map, self.trains_map, self.topo.zones, self.clock.tick,
        )

    def simulation(self) -> Dict[str, Any]:
        return {
            "tick": self.clock.tick, "sim_time": self.clock.iso(), "tick_ms": TICK_MS,
            "mode": str(self.mode), "paused": self.paused, "speed": self.speed,
            "scenario": self.scenario, "auto_dispatch": self.auto_dispatch,
            "event_write_failures": self.event_log.write_failures,
        }

    def routes_available(self, origin: str, destination: str) -> List[Dict[str, Any]]:
        return self.routemgr.preview(origin, destination)

    def record_train_history(self, t, kind: str) -> None:
        h = self.train_hist.setdefault(t.id, [])
        h.append({
            "tick": self.clock.tick, "ts": self.clock.iso(), "event": kind,
            "section": t.section, "offset_m": round(t.offset_m, 2),
            "speed_kmh": round(t.speed_kmh, 1), "status": str(t.status),
            "delay_s": round(t.delay_s, 1), "next_stop": t.next_stop,
        })
        if len(h) > HISTORY_LIMIT:
            del h[:-HISTORY_LIMIT]

    def record_signal_history(self, g, why: str) -> None:
        h = self.signal_hist.setdefault(g.id, [])
        h.append({
            "tick": self.clock.tick, "ts": self.clock.iso(), "aspect": str(g.aspect),
            "op_state": str(g.op_state), "reason": why,
        })
        if len(h) > HISTORY_LIMIT:
            del h[:-HISTORY_LIMIT]

    def train_history(self, train_id: str) -> List[Dict[str, Any]]:
        return list(self.train_hist.get(train_id, []))

    def signal_history(self, signal_id: str) -> List[Dict[str, Any]]:
        return list(self.signal_hist.get(signal_id, []))

    def signal_at_boundary(self, from_section: str, to_section: str) -> Optional[str]:
        return self.boundary_signals.get((from_section, to_section))

    # --- command API ----------------------------------------------------------

    def _reject(
        self, chk: il.Check, kind: str, asset: str, actor: str,
        category: str = "INTERLOCKING_REJECTION",
    ) -> Dict[str, Any]:
        """One refusal path: verdict, safety log, alarm, operational event. I9 says a
        rejected command is AUDITED, so there is no way to refuse quietly."""
        v = il.make_verdict(
            Decision.REJECTED, chk.reasons, [chk.invariant], self.clock.iso(),
            self.next_request_id(), chk.invariant,
        )
        self.audit(v, kind, asset, actor)
        self.alarms_mgr.raise_alarm(
            category, asset or kind,
            f"{kind} refused by {chk.invariant}: {chk.reasons[0]}",
            invariant=chk.invariant,
        )
        self.event_log.emit(
            "COMMAND_REJECTED", asset or kind,
            f"{kind} from '{actor}' refused by {chk.invariant}: {chk.reasons[0]}",
            severity="MEDIUM", invariant=chk.invariant, actor=actor,
        )
        return v

    def request_route(
        self, origin: str, destination: str, train_id: Optional[str] = None,
        actor: str = "operator",
    ) -> Dict[str, Any]:
        c9 = il.check_i9_command("route", actor, None)
        if not c9.ok:
            return self._reject(c9, "route.request", f"{origin}->{destination}", actor)
        for name, sid in (("origin", origin), ("destination", destination)):
            if sid not in self.sections_map:
                return self._reject(
                    il.failed("I9", f"route.request {name} '{sid}' is not a section of "
                                    f"this network"),
                    "route.request", f"{origin}->{destination}", actor,
                )
        if train_id is not None and train_id not in self.trains_map:
            return self._reject(
                il.failed("I9", f"route.request names train '{train_id}', which does "
                                f"not exist"),
                "route.request", f"{origin}->{destination}", actor,
            )
        return self.routemgr.request(
            origin, destination, train_id, actor, self.next_request_id()
        )

    def cancel_route(self, route_id: str, actor: str = "operator") -> Dict[str, Any]:
        c9 = il.check_i9_command("route", actor, route_id, self.routes_map)
        if not c9.ok:
            return self._reject(c9, "route.cancel", route_id or "unknown", actor)
        return self.routemgr.cancel(route_id, actor, self.next_request_id())

    def set_signal(self, signal_id: str, aspect: str, actor: str = "operator") -> Dict[str, Any]:
        c9 = il.check_i9_command(
            "signal", actor, signal_id, self.signals_map, aspect, SignalAspect, "aspect"
        )
        if not c9.ok:
            return self._reject(c9, "signal.aspect", signal_id or "unknown", actor)
        g = self.signals_map[signal_id]
        c4 = il.check_i4_signal_aspect(
            self.topo, self.sections_map, self.points_map, self.routes_map, g, aspect
        )
        if not c4.ok:
            return self._reject(c4, "signal.aspect", signal_id, actor)
        prev = g.aspect
        # RED and DARK are holds: the automatic refresh must not quietly undo a human's
        # stop order. Any other aspect hands the signal back to the interlocking.
        g.manual_hold = aspect in (SignalAspect.RED, SignalAspect.DARK)
        self._apply_aspect(g, aspect, str(g.op_state), f"set {aspect} by {actor}")
        v = il.make_verdict(
            Decision.APPROVED,
            c4.reasons + [f"{signal_id} {prev} -> {aspect} by {actor}"],
            ["I4", "I9"], self.clock.iso(), self.next_request_id(),
        )
        self.audit(v, "signal.aspect", signal_id, actor, {"aspect": aspect})
        return v

    def set_point(self, point_id: str, position: str, actor: str = "operator") -> Dict[str, Any]:
        c9 = il.check_i9_command("point", actor, point_id, self.points_map)
        if not c9.ok:
            return self._reject(c9, "point.position", point_id or "unknown", actor)
        if position not in COMMANDABLE_POSITIONS:
            return self._reject(
                il.failed(
                    "I9",
                    f"malformed point command: position '{position}' is not one of "
                    f"{', '.join(COMMANDABLE_POSITIONS)}",
                ),
                "point.position", point_id, actor,
            )
        p = self.points_map[point_id]
        c5 = il.check_i5_point_move(self.sections_map, self.trains_map, p, position)
        if not c5.ok:
            return self._reject(c5, "point.position", point_id, actor)
        if p.position == position and p.detected:
            v = il.make_verdict(
                Decision.APPROVED, [f"{point_id} is already detected {position}"],
                ["I5", "I9"], self.clock.iso(), self.next_request_id(),
            )
            self.audit(v, "point.position", point_id, actor, {"position": position})
            return v
        self.start_point_move(p, position, actor)
        v = il.make_verdict(
            Decision.APPROVED,
            c5.reasons + [f"{point_id} moving to {position} over {p.transition_ticks} ticks"],
            ["I5", "I9"], self.clock.iso(), self.next_request_id(),
        )
        self.audit(v, "point.position", point_id, actor, {"position": position})
        return v

    def train_command(
        self, train_id: str, command: str, actor: str = "operator"
    ) -> Dict[str, Any]:
        c9 = il.check_i9_command(
            "train", actor, train_id, self.trains_map, command, TrainCommand, "command"
        )
        if not c9.ok:
            return self._reject(c9, "train.command", train_id or "unknown", actor)
        t = self.trains_map[train_id]
        checked = ["I9"]
        reasons = [f"{command} applied to {train_id}"]
        if command == TrainCommand.PAUSE:
            t.paused = True
        elif command == TrainCommand.RESUME:
            if t.emergency:
                reasons.append("emergency stop reset by the operator")
            t.paused = False
            t.stop_commanded = False
            t.emergency = False
        elif command == TrainCommand.STOP:
            t.stop_commanded = True
        elif command == TrainCommand.EMERGENCY_STOP:
            t.emergency = True
            t.speed_kmh = 0.0
            t.status = TrainStatus.EMERGENCY_STOP
            self.alarms_mgr.raise_alarm(
                "SIMULATOR_FAULT", train_id,
                f"emergency stop applied to {train_id} ({t.number}) by {actor}",
                severity="CRITICAL",
            )
            reasons.append("train brought to a stand; mode becomes EMERGENCY_SIMULATION")
        elif command == TrainCommand.COMMS_LOSS:
            t.comms_ok = False
            t.speed_kmh = 0.0
            t.status = TrainStatus.COMMUNICATION_LOST
            checked.append("I8")
            reasons.append(
                "I8: driven to COMMUNICATION_LOST and treated as stationary where it "
                "was last seen"
            )
        elif command == TrainCommand.COMMS_RESTORE:
            t.comms_ok = True
            t.status = TrainStatus.STOPPED
            checked.append("I8")
            reasons.append("communication restored; the train re-enters normal control")
        self.event_log.emit(
            "TRAIN_COMMAND", train_id, f"{command} issued to {train_id} by {actor}",
            severity="MEDIUM" if command in (
                TrainCommand.EMERGENCY_STOP, TrainCommand.COMMS_LOSS
            ) else "INFORMATIONAL",
            command=str(command), actor=actor,
        )
        self.record_train_history(t, str(command))
        v = il.make_verdict(
            Decision.APPROVED, reasons, checked, self.clock.iso(), self.next_request_id()
        )
        self.audit(v, "train.command", train_id, actor, {"command": command})
        return v

    def ack_alarm(self, alarm_id: str, by: str) -> Dict[str, Any]:
        """`by` doubles as the actor: if it names a role the command is authorised as
        that role, otherwise it is a named human working under the operator role."""
        role = by if by in ROLE_PERMISSIONS else "operator"
        c9 = il.check_i9_command("alarm", role, alarm_id, self.alarms_mgr.by_id)
        if not c9.ok:
            return self._reject(c9, "alarm.ack", alarm_id or "unknown", by)
        a = self.alarms_mgr.ack(alarm_id, by)
        if a is None:
            return self._reject(
                il.failed("I9", f"alarm {alarm_id} is not ACTIVE and cannot be "
                                f"acknowledged"),
                "alarm.ack", alarm_id, by,
            )
        v = il.make_verdict(
            Decision.APPROVED,
            [f"{alarm_id} acknowledged by {by}",
             "acknowledgement does not clear the underlying cause"],
            ["I9"], self.clock.iso(), self.next_request_id(),
        )
        self.audit(v, "alarm.ack", alarm_id, by)
        return v

    def sim_control(
        self, action: str, speed: Optional[float] = None, actor: str = "engineer"
    ) -> Dict[str, Any]:
        c9 = il.check_i9_command("simulation", actor, None, None, action, SimAction, "action")
        if not c9.ok:
            return self._reject(c9, "simulation.control", "simulation", actor)
        reasons: List[str] = []
        if action in (SimAction.START, SimAction.RESUME):
            self.paused = False
            reasons.append("simulation running")
        elif action == SimAction.PAUSE:
            self.paused = True
            reasons.append("simulation paused; tick() advances no simulated time")
        elif action == SimAction.RESET:
            keep = self.subscribers
            self._init_state()
            self.subscribers = keep
            reasons.append("state rebuilt from network.json at tick 0")
        elif action == SimAction.SPEED:
            if not isinstance(speed, (int, float)) or isinstance(speed, bool) or not (
                SPEED_MIN <= float(speed) <= SPEED_MAX
            ):
                return self._reject(
                    il.failed(
                        "I9",
                        f"malformed simulation command: speed '{speed}' is not a number "
                        f"between {SPEED_MIN} and {SPEED_MAX}",
                    ),
                    "simulation.control", "simulation", actor,
                )
            self.speed = round(float(speed), 2)
            reasons.append(
                f"wall-clock replay speed {self.speed}x; TICK_MS of simulated time per "
                f"tick is unchanged"
            )
        self._update_mode()
        self.event_log.emit(
            "SIM_CONTROL", "simulation", f"{action} by {actor}",
            command=str(action), actor=actor, speed=self.speed,
        )
        v = il.make_verdict(
            Decision.APPROVED, reasons, ["I9"], self.clock.iso(), self.next_request_id()
        )
        self.audit(v, "simulation.control", "simulation", actor, {"action": action})
        return v

    # --- scenarios ------------------------------------------------------------

    def scenarios(self) -> List[Dict[str, Any]]:
        return [scen.as_dict(s) for s in self.scenario_defs]

    def load_scenario(self, scenario_id: str, actor: str = "engineer") -> Dict[str, Any]:
        known = {s.defn.id: s for s in self.scenario_defs}
        c9 = il.check_i9_command("simulation", actor, scenario_id, known)
        if not c9.ok:
            return self._reject(c9, "simulation.scenario", scenario_id or "unknown", actor)
        sc = known[scenario_id]
        keep = self.subscribers
        self._init_state()
        self.subscribers = keep
        self.scenario = scenario_id
        self.scenario_steps = list(sc.steps)
        self.event_log.emit(
            "SCENARIO_LOADED", "simulation",
            f"scenario {scenario_id} ({sc.defn.name}): {sc.defn.description}",
            scenario=scenario_id,
        )
        self._run_scenario_steps()
        self._update_detection()
        self._refresh_aspects()
        self._update_mode()
        v = il.make_verdict(
            Decision.APPROVED,
            [f"scenario {scenario_id} loaded: {sc.defn.name}"]
            + [f"expected safety response: {r}" for r in sc.defn.expected_safety_response],
            ["I9"], self.clock.iso(), self.next_request_id(),
        )
        self.audit(v, "simulation.scenario", scenario_id, actor)
        return v

    def _run_scenario_steps(self) -> None:
        for at, fn in self.scenario_steps:
            if at == self.clock.tick:
                fn(self)

    # --- fault injection (engineer only; the ONLY source of faults) ----------

    def inject(self, kind: str, target: str = "", actor: str = "engineer", **kw) -> Dict[str, Any]:
        """Faults never 'happen'. They are injected here, by a scenario or by an
        explicit API call, which is exactly what makes tick() deterministic
        (contract section 3) — and what makes an attack visible as an event."""
        c9 = il.check_i9_command("inject", actor, None)
        if not c9.ok:
            return self._reject(c9, "inject", target or kind, actor)
        handler = getattr(self, "_inj_" + str(kind).lower(), None)
        if handler is None or not str(kind).isupper():
            return self._reject(
                il.failed("I9", f"unknown fault injection '{kind}'"),
                "inject", target or str(kind), actor,
            )
        tables = {
            "section": self.sections_map, "signal": self.signals_map,
            "point": self.points_map, "train": self.trains_map, "zone": self.topo.zones,
        }
        table = tables.get(str(kind).split("_")[0].lower())
        if table is not None and target not in table:
            return self._reject(
                il.failed("I9", f"inject {kind} names '{target}', which does not exist"),
                "inject", target or str(kind), actor,
            )
        reasons = handler(target, **kw)
        self.event_log.emit(
            "FAULT_INJECTED", target or "simulation",
            f"{kind} injected on {target or 'simulation'} by {actor}: {reasons[0]}",
            severity="HIGH", kind=str(kind), actor=actor,
        )
        self._update_detection()
        self._refresh_aspects()
        self._update_mode()
        v = il.make_verdict(
            Decision.APPROVED, reasons, ["I9"], self.clock.iso(), self.next_request_id()
        )
        self.audit(v, "inject", target or str(kind), actor, {"kind": str(kind)})
        return v

    def _inj_section_stuck_occupied(self, target: str, **kw) -> List[str]:
        self.sections_map[target].sensor_force = SectionState.OCCUPIED
        self.alarms_mgr.raise_alarm(
            "TRACK_OCCUPANCY_FAULT", target,
            f"{target} track circuit reports OCCUPIED with no train detected on it",
            severity="HIGH", invariant="I3",
        )
        return [f"{target} track circuit forced OCCUPIED",
                "the interlocking must believe the circuit, so no route may be set "
                "across it (I3) — the fail-safe direction"]

    def _inj_section_sensor_lie(self, target: str, **kw) -> List[str]:
        self.sections_map[target].sensor_force = SectionState.CLEAR
        return [f"{target} track circuit forced to report CLEAR",
                "with a train detected there the reading is contradictory, so the "
                "section becomes UNKNOWN, never CLEAR (I7)"]

    def _inj_section_fault(self, target: str, **kw) -> List[str]:
        self.sections_map[target].sensor_faulted = True
        self.alarms_mgr.raise_alarm(
            "TRACK_OCCUPANCY_FAULT", target, f"{target} track circuit FAULT",
            severity="HIGH", invariant="I3",
        )
        return [f"{target} is FAULT", "no route may be set over a FAULT section (I3)"]

    def _inj_section_unknown(self, target: str, **kw) -> List[str]:
        self.sections_map[target].sensor_force = SectionState.UNKNOWN
        return [f"{target} reports UNKNOWN", "UNKNOWN is never read as CLEAR (I7)"]

    def _inj_section_block(self, target: str, **kw) -> List[str]:
        self.sections_map[target].blocked = True
        return [f"{target} BLOCKED for maintenance", "I3 refuses any route over it"]

    def _inj_section_repair(self, target: str, **kw) -> List[str]:
        sec = self.sections_map[target]
        sec.sensor_force = None
        sec.sensor_faulted = False
        sec.blocked = False
        sec.inconsistent = False
        return [f"{target} detection restored"]

    def _inj_signal_comms_loss(self, target: str, **kw) -> List[str]:
        self.signals_map[target].comms_ok = False
        return [f"communication lost with signal {target}",
                "I8: the signal is driven DARK and can show no permissive aspect"]

    def _inj_signal_comms_restore(self, target: str, **kw) -> List[str]:
        self.signals_map[target].comms_ok = True
        return [f"communication restored with signal {target}"]

    def _inj_signal_failure(self, target: str, **kw) -> List[str]:
        self.signals_map[target].faulted = True
        self.alarms_mgr.raise_alarm(
            "SIGNAL_FAILURE", target,
            f"signal {target} lamp/driver failure; displays FAULT",
            severity="HIGH", invariant="I4",
        )
        return [f"signal {target} FAILED",
                "it can no longer display a permissive aspect (I4), so every movement "
                "past it is stopped"]

    def _inj_signal_repair(self, target: str, **kw) -> List[str]:
        self.signals_map[target].faulted = False
        return [f"signal {target} repaired"]

    def _inj_point_failure(self, target: str, **kw) -> List[str]:
        self.points_map[target].faulted = True
        return [f"point {target} will not report detection when it next moves",
                "its position becomes UNKNOWN, so the route cannot lock and I4 refuses "
                "every permissive aspect over it"]

    def _inj_point_repair(self, target: str, **kw) -> List[str]:
        self.points_map[target].faulted = False
        return [f"point {target} repaired"]

    def _inj_point_maintenance_lock(self, target: str, **kw) -> List[str]:
        self.points_map[target].lock = PointLock.LOCKED_MAINTENANCE
        return [f"point {target} LOCKED_MAINTENANCE", "I5 refuses to move it"]

    def _inj_point_maintenance_unlock(self, target: str, **kw) -> List[str]:
        p = self.points_map[target]
        if p.lock == PointLock.LOCKED_MAINTENANCE:
            p.lock = PointLock.UNLOCKED
        return [f"point {target} maintenance lock removed"]

    def _inj_zone_comms_loss(self, target: str, **kw) -> List[str]:
        z = self.topo.zones[target]
        z.comms_ok = False
        return [f"communication lost with interlocking zone {target} ({z.name})",
                "I8: its signals go DARK, its points go UNKNOWN, and its sections go "
                "stale and therefore UNKNOWN (I7)"]

    def _inj_zone_comms_restore(self, target: str, **kw) -> List[str]:
        z = self.topo.zones[target]
        z.comms_ok = True
        for sid in z.sections:
            self.sections_map[sid].last_update_tick = self.clock.tick
        return [f"communication restored with zone {target}"]

    def _inj_train_delay(self, target: str, ticks: int = 40, **kw) -> List[str]:
        t = self.trains_map[target]
        t.dwell_remaining += int(ticks)
        t.delay_s = round(t.delay_s + int(ticks) * TICK_MS / 1000.0, 1)
        self.alarms_mgr.raise_alarm(
            "TRAIN_DELAY", target,
            f"{target} ({t.number}) held at {t.section} for {int(ticks)} ticks "
            f"({int(ticks) * TICK_MS // 1000}s): extended station dwell",
            severity="LOW",
        )
        return [f"{target} delayed by {int(ticks)} ticks at {t.section}",
                "the delay reaches the trains behind it through the interlocking, not "
                "through a timetable"]

    def _inj_train_comms_loss(self, target: str, **kw) -> List[str]:
        self.train_command(target, TrainCommand.COMMS_LOSS, actor="engineer")
        return [f"communication lost with train {target}",
                "I8: COMMUNICATION_LOST and treated as stationary"]

    def _inj_train_comms_restore(self, target: str, **kw) -> List[str]:
        self.train_command(target, TrainCommand.COMMS_RESTORE, actor="engineer")
        return [f"communication restored with train {target}"]
