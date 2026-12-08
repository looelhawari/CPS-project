# infra/railway/sim/railsim/trains.py (owner: WS1) — train movement and telemetry.
#
# WHY trains have a length and an offset instead of just "a section":
# I6 says a route releases a section only once the train has FULLY cleared it. With
# one-section trains that is the same instant it enters the next section and the
# invariant becomes untestable. Here a train is a span: its head sits `offset_m`
# along its current section and its body trails back through the sections it came
# from, so a 240 m freight genuinely stands on three of the 160 m junction throats at
# once and the progressive release has something to be progressive about.
#
# WHY movement is permissive-by-signal and never by fiat:
# A train may enter the next section only if the detection says it is clear and known
# (I1, I7), nothing else has it reserved, the point at the joint is DETECTED in a
# position that actually connects the two sections, and the signal protecting the
# joint shows a permissive aspect. There is no code path that moves a train past a
# red. That is the point of the whole exercise: the attacker's lever has to be the
# signalling, not the physics.
#
# WHY auto-extension exists:
# Routes in this topology only cover interlocked areas (throats, the viaduct, the
# platform fans). Between N_CST_M and N_NOR_M there is plain line with exactly one way
# onward and no points. A train running there needs no route, so when its route runs
# out the mover extends its path by one section IF the joint is unambiguous. At a
# point node the path stops dead and the train waits for a route — which is what a
# junction is for.
#
# WHY the itinerary is a fixed two-leg shuttle:
# The determinism rule forbids random(), and a timetable generator would need either
# randomness or a schedule file that is not part of the frozen topology. Each train
# therefore shuttles between its destination and its home station, calling at its
# declared next_stop. Fixed, legible, and it keeps the railway busy for the SIEM.
from __future__ import annotations

from typing import Dict, List, Optional, Tuple

from . import interlocking as il
from .model import (
    ACCEL_KMH,
    CAUTION_DEN,
    CAUTION_NUM,
    DECEL_KMH,
    DWELL_TICKS_STOP,
    DWELL_TICKS_TERMINUS,
    TERMINUS_DWELL_BY_TYPE,
    TICK_MS,
    Direction,
    PointPosition,
    SectionState,
    SignalAspect,
    TrainStatus,
)

DT_S = TICK_MS / 1000.0
# Metres covered in one tick at 1 km/h: 1000/3600 * 0.5.
M_PER_TICK_PER_KMH = 1000.0 / 3600.0 * DT_S

# Approach control. A train facing a red runs up to it at this speed and then stops
# at the section boundary; the clamp at the boundary is what guarantees it never
# crosses, whatever the arithmetic does.
APPROACH_KMH = 50
APPROACH_ZONE_M = 120.0
PLATFORM_CRAWL_KMH = 20
PLATFORM_ZONE_M = 80.0

# A train held this long is reported DELAYED and raises a TRAIN_DELAY alarm.
DELAY_ALARM_S = 20.0

PERMISSIVE = (SignalAspect.GREEN, SignalAspect.YELLOW)


class TrainMover:
    def __init__(self, engine) -> None:
        self.e = engine

    # --- placement ------------------------------------------------------------

    def place_initial(self, t) -> None:
        """Put a train on the network facing the way its journey goes."""
        e = self.e
        topo = e.topo
        sec = e.sections_map[t.start_section]
        t.section = t.start_section
        t.destination = t.destination
        t.via_station = t.initial_next_stop
        t.next_stop = t.initial_next_stop
        t.home_station = (
            sec.station
            if sec.station and sec.station != t.destination
            else topo.nearest_station(t.start_section, exclude=[t.destination]) or t.destination
        )
        to_node = self._facing_node(t)
        t.to_node = to_node
        t.from_node = topo.other_node(t.start_section, to_node)
        t.offset_m = float(t.start_offset_m)
        t.trail = []
        t.path = []
        t.route_id = None
        t.speed_kmh = 0.0
        t.delay_s = 0.0
        t.stops_made = 0
        t.comms_ok = True
        t.emergency = False
        t.stop_commanded = False
        t.held = False
        t.hold_reason = ""
        t.stop_at = None
        t.direction = self._direction_of(t.from_node, t.to_node)
        t.status = t.initial_status
        t.paused = t.initial_status == TrainStatus.STOPPED
        t.dwell_remaining = (
            DWELL_TICKS_STOP if t.initial_status == TrainStatus.DWELLING else 0
        )
        self.recompute_occupancy(t)

    def _facing_node(self, t) -> str:
        """The end of the start section that leads toward the destination."""
        topo = self.e.topo
        sec = self.e.sections_map[t.start_section]
        best: Optional[Tuple[int, str]] = None
        for node in (sec.from_node, sec.to_node):
            for onward in topo.onward_sections(t.start_section, node):
                d = topo.hops_to_station(onward, t.destination)
                if d is None:
                    continue
                if best is None or (d, node) < best:
                    best = (d, node)
        if best is not None:
            return best[1]
        return sec.to_node

    def _direction_of(self, from_node: str, to_node: str) -> str:
        a = self.e.topo.nodes[from_node].at
        b = self.e.topo.nodes[to_node].at
        return Direction.EAST if b[0] >= a[0] else Direction.WEST

    # --- occupancy ------------------------------------------------------------

    def recompute_occupancy(self, t) -> None:
        """The span the train physically covers: its current section plus as much of
        the sections behind it as its remaining length reaches back into."""
        e = self.e
        occ = [t.section]
        remaining = t.length_m - t.offset_m
        for sid in reversed(t.trail):
            if remaining <= 0:
                break
            if sid not in occ:
                occ.append(sid)
            remaining -= e.sections_map[sid].length_m
        t.occupied = occ

    # --- the per-tick step ----------------------------------------------------

    def tick(self) -> None:
        for tid in sorted(self.e.trains_map):
            self.advance(self.e.trains_map[tid])

    def advance(self, t) -> None:
        e = self.e
        sec = e.sections_map[t.section]

        # I8: a train that cannot be communicated with is not a train that can be
        # relied on to obey a signal. It is reported COMMUNICATION_LOST and treated
        # as stationary wherever it was last seen; nothing may be routed over it.
        if not t.comms_ok:
            t.speed_kmh = 0.0
            t.status = TrainStatus.COMMUNICATION_LOST
            t.held = True
            t.hold_reason = "communication lost with the train"
            t.delay_s = round(t.delay_s + DT_S, 1)
            self.recompute_occupancy(t)
            return

        if t.emergency:
            t.speed_kmh = 0.0
            t.status = TrainStatus.EMERGENCY_STOP
            t.held = True
            t.hold_reason = "emergency stop applied"
            t.delay_s = round(t.delay_s + DT_S, 1)
            self.recompute_occupancy(t)
            return

        if t.dwell_remaining > 0:
            t.dwell_remaining -= 1
            t.speed_kmh = 0.0
            t.status = TrainStatus.DWELLING
            t.held = False
            t.hold_reason = ""
            self.recompute_occupancy(t)
            return

        nxt = self.next_section(t)
        blocked = ""
        aspect: Optional[str] = None
        if t.paused:
            blocked = "held by operator (PAUSE)"
        elif t.stop_commanded:
            blocked = "stop commanded by operator"
        elif t.stop_at is not None:
            # The train is pulling into a platform in THIS section. It is going to
            # stop here whatever is beyond, so a lack of onward authority is not what
            # is holding it, and reporting it as such would invent a delay.
            pass
        elif nxt is None:
            blocked = f"no movement authority beyond {t.section}: no route set"
        else:
            ok, reason, aspect = self.may_enter(t, nxt)
            if not ok:
                blocked = reason

        desired = 0.0 if blocked else self.desired_speed(t, aspect)
        dist_end = max(0.0, sec.length_m - t.offset_m)
        # A train stopped by the SIGNALLING still draws up to the signal: that is what
        # a driver does on an approach-controlled aspect, and it is why the next
        # section's track circuit matters so much. A train stopped by an OPERATOR
        # (PAUSE) or by a commanded stop does not creep anywhere — it stands where it
        # is, because the instruction was to stop, not to proceed at caution.
        commanded_hold = t.paused or t.stop_commanded
        if blocked:
            desired = (
                float(min(t.max_speed_kmh, APPROACH_KMH))
                if dist_end > APPROACH_ZONE_M and not commanded_hold
                else 0.0
            )
        if t.stop_at is not None:
            to_stop = t.stop_at - t.offset_m
            if to_stop <= 0:
                desired = 0.0
            elif to_stop < PLATFORM_ZONE_M:
                desired = min(desired, float(PLATFORM_CRAWL_KMH))

        if desired > t.speed_kmh:
            t.speed_kmh = min(desired, t.speed_kmh + ACCEL_KMH)
        elif desired < t.speed_kmh:
            t.speed_kmh = max(desired, t.speed_kmh - DECEL_KMH)
        t.speed_kmh = round(max(0.0, t.speed_kmh), 1)

        step = t.speed_kmh * M_PER_TICK_PER_KMH
        new_off = t.offset_m + step

        if t.stop_at is not None and new_off >= t.stop_at:
            t.offset_m = round(float(t.stop_at), 3)
            t.speed_kmh = 0.0
            self.recompute_occupancy(t)
            self.begin_dwell(t)
            return

        if new_off >= sec.length_m:
            if blocked or nxt is None:
                t.offset_m = float(sec.length_m)
                t.speed_kmh = 0.0
            else:
                self.cross(t, nxt, new_off - sec.length_m)
        else:
            t.offset_m = round(new_off, 3)

        t.held = bool(blocked)
        t.hold_reason = blocked
        # Delay is time the SERVICE lost. A train standing still because an operator
        # told it to is not late, it is stopped, so a commanded hold accrues nothing.
        if blocked and not t.paused and not t.stop_commanded:
            t.delay_s = round(t.delay_s + DT_S, 1)
            if t.delay_s >= DELAY_ALARM_S:
                e.alarms_mgr.raise_alarm(
                    "TRAIN_DELAY", t.id,
                    f"{t.id} ({t.number}) delayed {t.delay_s:.0f}s: {blocked}",
                    severity="LOW",
                )
        self.set_status(t, blocked)
        self.recompute_occupancy(t)

    def set_status(self, t, blocked: str) -> None:
        if t.speed_kmh > 0:
            if t.stop_at is not None and (t.stop_at - t.offset_m) < 200:
                t.status = TrainStatus.APPROACHING
            elif t.delay_s >= DELAY_ALARM_S:
                t.status = TrainStatus.DELAYED
            else:
                t.status = TrainStatus.RUNNING
        else:
            t.status = (
                TrainStatus.DELAYED
                if (blocked and t.delay_s >= DELAY_ALARM_S)
                else TrainStatus.STOPPED
            )

    def desired_speed(self, t, aspect: Optional[str]) -> float:
        top = float(t.max_speed_kmh)
        if aspect == SignalAspect.YELLOW:
            return max(20.0, top * CAUTION_NUM / CAUTION_DEN)
        return top

    # --- authority ------------------------------------------------------------

    def next_section(self, t) -> Optional[str]:
        e = self.e
        if t.path:
            return t.path[0]
        onward = e.topo.onward_sections(t.section, t.to_node)
        if len(onward) == 1 and self.extension_safe(onward[0], t.to_node):
            return onward[0]
        return None

    def extension_safe(self, nxt: str, entry_node: str) -> bool:
        """May a train run into `nxt` on plain-line authority alone? Only if it can
        also get OUT of it without a decision being made for it. Running into a
        junction throat with no route set strands the train on the approach side of a
        point it is not allowed to move — correct, but useless — so the train waits
        one section earlier, where a route can still be requested for it."""
        e = self.e
        far = e.topo.other_node(nxt, entry_node)
        if len(e.topo.onward_sections(nxt, far)) <= 1:
            return True
        return e._has_forward_route(nxt, far)

    def may_enter(self, t, nxt: str) -> Tuple[bool, str, Optional[str]]:
        e = self.e
        sec = e.sections_map[nxt]
        tick = e.clock.tick

        c7 = il.check_i7_state_known(e.sections_map, [nxt], tick)
        if not c7.ok:
            return False, f"I7: {c7.reasons[0]}", None
        c1 = il.check_i1_exclusive_occupancy(e.sections_map, e.trains_map, nxt, t.id)
        if not c1.ok:
            return False, f"I1: {c1.reasons[0]}", None
        if sec.state in (SectionState.BLOCKED, SectionState.FAULT):
            return False, f"I3: section {nxt} is {sec.state}", None
        if sec.reserved_by and sec.reserved_by != t.route_id:
            return False, f"I2: section {nxt} is reserved by route {sec.reserved_by}", None

        pid = e.topo.point_at_node(t.to_node)
        if pid:
            pt = e.points_map[pid]
            if not pt.detected or pt.position in (
                PointPosition.TRANSITIONING, PointPosition.UNKNOWN
            ):
                return False, f"I7: point {pid} is {pt.position} and not detected", None
            through = {pt.common, pt.leg_for(str(pt.position))}
            if {t.section, nxt} != through:
                return False, (
                    f"I5: point {pid} is set {pt.position}, which does not connect "
                    f"{t.section} to {nxt}"
                ), None

        gid = e.signal_at_boundary(t.section, nxt)
        if gid:
            g = e.signals_map[gid]
            if g.aspect not in PERMISSIVE:
                return False, f"I4: signal {gid} shows {g.aspect}", None
            return True, "", str(g.aspect)
        # Plain line with no protecting signal: authority comes from the detection
        # and the reservation, both already checked above.
        return True, "", SignalAspect.GREEN

    # --- transitions ----------------------------------------------------------

    def cross(self, t, nxt: str, carry: float) -> None:
        e = self.e
        node = t.to_node
        t.trail.append(t.section)
        t.trail = t.trail[-16:]
        t.section = nxt
        t.from_node = node
        t.to_node = e.topo.other_node(nxt, node)
        t.direction = self._direction_of(t.from_node, t.to_node)
        t.offset_m = round(min(carry, float(e.sections_map[nxt].length_m)), 3)
        if t.path and t.path[0] == nxt:
            t.path.pop(0)
        sec = e.sections_map[nxt]
        if sec.platform and sec.station == t.next_stop:
            t.stop_at = min(float(sec.length_m), max(sec.length_m * 0.5, float(t.length_m)))
        else:
            t.stop_at = None
        self.recompute_occupancy(t)
        e.event_log.emit(
            "SECTION_ENTERED", nxt,
            f"{t.id} entered {nxt} at {t.speed_kmh:.0f} km/h",
            train_id=t.id, route=t.route_id or "", speed_kmh=t.speed_kmh,
        )
        e.record_train_history(t, "ENTERED_SECTION")

    def begin_dwell(self, t) -> None:
        e = self.e
        sec = e.sections_map[t.section]
        terminus = sec.station == t.destination
        t.dwell_remaining = (
            TERMINUS_DWELL_BY_TYPE.get(t.type, DWELL_TICKS_TERMINUS)
            if terminus else DWELL_TICKS_STOP
        )
        t.status = TrainStatus.DWELLING
        t.stop_at = None
        t.stops_made += 1
        t.held = False
        t.hold_reason = ""
        e.event_log.emit(
            "TRAIN_ARRIVED", t.section,
            f"{t.id} ({t.number}) arrived at {sec.station} platform {sec.platform}"
            + (f", delay {t.delay_s:.0f}s" if t.delay_s else ""),
            train_id=t.id, station=sec.station or "", delay_s=t.delay_s,
        )
        e.record_train_history(t, "ARRIVED")
        self.arrive(t)

    def arrive(self, t) -> None:
        """Advance the two-leg itinerary. Called on arrival so the onward route can be
        set during the dwell, exactly as a signaller would."""
        e = self.e
        station = e.sections_map[t.section].station
        if station != t.next_stop:
            return
        if t.next_stop != t.destination:
            t.next_stop = t.destination
            return
        t.destination, t.home_station = t.home_station, t.destination
        if t.via_station not in (t.destination, station):
            t.next_stop = t.via_station
        else:
            t.next_stop = t.destination
        self.reverse(t)
        e.event_log.emit(
            "TRAIN_TURNED", t.section,
            f"{t.id} reversed at {station}; now for {t.destination} via {t.next_stop}",
            train_id=t.id, destination=t.destination,
        )

    def reverse(self, t) -> None:
        """Turn the train around in its section: the old tail becomes the new head, so
        the new offset is measured from the far end of the old span."""
        e = self.e
        sec = e.sections_map[t.section]
        tail = max(0.0, t.offset_m - t.length_m)
        t.from_node, t.to_node = t.to_node, t.from_node
        t.offset_m = round(max(0.0, min(float(sec.length_m), sec.length_m - tail)), 3)
        t.trail = []
        t.path = []
        t.speed_kmh = 0.0
        t.direction = self._direction_of(t.from_node, t.to_node)
        self.recompute_occupancy(t)
