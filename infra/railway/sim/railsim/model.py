# infra/railway/sim/railsim/model.py (owner: WS1) — canonical enums and entity dataclasses.
#
# WHY this file holds data and nothing else:
# The contract (RAILWAY_CONTRACT.md section 4) freezes the enum *strings* that the API,
# the OCC pages, the interlocking service and the tests all compare against. If those
# strings were spelled out at each use site they would drift apart silently, so they
# live here once and every other module imports them. enum.StrEnum is used rather than
# bare Enum because json.dumps() must emit "OCCUPIED", not "SectionState.OCCUPIED":
# the whole /api/v1/state payload is built straight out of these dataclasses.
#
# WHY static and dynamic fields share one dataclass:
# A Section is one thing to the signaller — its length is as much a part of it as its
# current occupancy. Splitting it into Section/SectionState objects would double the
# lookup tables and invite the two halves to disagree about which sections exist. The
# convention instead: fields above the `# --- live ---` marker are loaded from
# network.json and never written again; fields below it are owned by the engine tick.
# A RESET therefore just reloads the topology and throws the old objects away.
#
# WHY there is no behaviour here:
# Invariant logic lives in interlocking.py so each rule I1-I9 is one importable,
# individually testable function. A dataclass method would hide a safety decision
# inside an attribute access, where no test can name it.
from __future__ import annotations

import enum
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

# --- simulated time -----------------------------------------------------------
# TICK_MS is frozen by the contract (section 3): one tick is exactly 500 ms of
# SIMULATED time. Nothing in the engine reads the wall clock, so N ticks always
# produce the same state. SIM_EPOCH is an arbitrary fixed instant; it only has to
# be constant, because every timestamp in every payload is derived from it.
TICK_MS = 500
SIM_EPOCH_ISO = "2026-12-08T06:00:00Z"

# A section whose track-circuit report has not been refreshed for this many ticks
# is stale, and stale is UNKNOWN, never CLEAR (invariant I7).
STALE_TICKS = 6

# Train physical lengths per rolling-stock type, in metres. These matter: I6 says a
# route releases only once the train has FULLY cleared a section, which is only a
# real test if trains are longer than the short junction throats (160 m).
TRAIN_LENGTH_M: Dict[str, int] = {
    "INTERCITY": 200,
    "REGIONAL": 120,
    "FREIGHT": 240,
    "MAINTENANCE": 60,
}

# Dwell times, in ticks. Fixed, not sampled — see the determinism rule.
DWELL_TICKS_STOP = 16
DWELL_TICKS_TERMINUS = 24
# Freight stands at its terminus for much longer than a passenger service: it is
# waiting for a path, not for passengers. That is prototypical, and on a layout this
# small it is also what keeps the single-line corridor free often enough for the two
# InterCity services to get through at all.
TERMINUS_DWELL_BY_TYPE: Dict[str, int] = {"FREIGHT": 150, "MAINTENANCE": 150}

# Speed ramp per tick, km/h. Integral steps keep the arithmetic exact.
ACCEL_KMH = 10
DECEL_KMH = 20

# A YELLOW aspect means "be prepared to stop at the next signal": the train runs at
# this fraction of its maximum. Expressed as a ratio of integers on purpose.
CAUTION_NUM, CAUTION_DEN = 1, 3


class SectionState(enum.StrEnum):
    CLEAR = "CLEAR"
    OCCUPIED = "OCCUPIED"
    RESERVED = "RESERVED"
    BLOCKED = "BLOCKED"
    FAULT = "FAULT"
    UNKNOWN = "UNKNOWN"


class SignalAspect(enum.StrEnum):
    RED = "RED"
    YELLOW = "YELLOW"
    GREEN = "GREEN"
    DARK = "DARK"
    FAULT = "FAULT"


class SignalOpState(enum.StrEnum):
    NORMAL = "NORMAL"
    DEGRADED = "DEGRADED"
    FAILED = "FAILED"
    COMMS_LOST = "COMMS_LOST"


class PointPosition(enum.StrEnum):
    NORMAL = "NORMAL"
    REVERSE = "REVERSE"
    TRANSITIONING = "TRANSITIONING"
    UNKNOWN = "UNKNOWN"


class PointLock(enum.StrEnum):
    UNLOCKED = "UNLOCKED"
    LOCKED_BY_ROUTE = "LOCKED_BY_ROUTE"
    LOCKED_MAINTENANCE = "LOCKED_MAINTENANCE"


class TrainStatus(enum.StrEnum):
    STOPPED = "STOPPED"
    RUNNING = "RUNNING"
    APPROACHING = "APPROACHING"
    DWELLING = "DWELLING"
    DELAYED = "DELAYED"
    EMERGENCY_STOP = "EMERGENCY_STOP"
    COMMUNICATION_LOST = "COMMUNICATION_LOST"


class RouteState(enum.StrEnum):
    REQUESTED = "REQUESTED"
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"
    PENDING = "PENDING"
    LOCKED = "LOCKED"
    ACTIVE = "ACTIVE"
    RELEASED = "RELEASED"


class AlarmSeverity(enum.StrEnum):
    CRITICAL = "CRITICAL"
    HIGH = "HIGH"
    MEDIUM = "MEDIUM"
    LOW = "LOW"
    INFORMATIONAL = "INFORMATIONAL"


class AlarmStatus(enum.StrEnum):
    ACTIVE = "ACTIVE"
    ACKNOWLEDGED = "ACKNOWLEDGED"
    CLEARED = "CLEARED"


class AlarmCategory(enum.StrEnum):
    SIGNAL_FAILURE = "SIGNAL_FAILURE"
    TRACK_OCCUPANCY_FAULT = "TRACK_OCCUPANCY_FAULT"
    SWITCH_FAILURE = "SWITCH_FAILURE"
    COMMUNICATION_LOSS = "COMMUNICATION_LOSS"
    ROUTE_CONFLICT = "ROUTE_CONFLICT"
    SENSOR_FAILURE = "SENSOR_FAILURE"
    INTERLOCKING_REJECTION = "INTERLOCKING_REJECTION"
    TRAIN_DELAY = "TRAIN_DELAY"
    SIMULATOR_FAULT = "SIMULATOR_FAULT"


class OperatingMode(enum.StrEnum):
    NORMAL = "NORMAL"
    DEGRADED = "DEGRADED"
    MAINTENANCE = "MAINTENANCE"
    SIMULATION_PAUSED = "SIMULATION_PAUSED"
    EMERGENCY_SIMULATION = "EMERGENCY_SIMULATION"


class Direction(enum.StrEnum):
    EAST = "EAST"
    WEST = "WEST"


class Decision(enum.StrEnum):
    """The `decision` field of a Verdict (contract section 5)."""

    APPROVED = "APPROVED"
    REJECTED = "REJECTED"
    PENDING = "PENDING"
    LOCKED = "LOCKED"
    RELEASED = "RELEASED"


class TrainCommand(enum.StrEnum):
    PAUSE = "PAUSE"
    RESUME = "RESUME"
    STOP = "STOP"
    EMERGENCY_STOP = "EMERGENCY_STOP"
    COMMS_LOSS = "COMMS_LOSS"
    COMMS_RESTORE = "COMMS_RESTORE"


class SimAction(enum.StrEnum):
    START = "START"
    PAUSE = "PAUSE"
    RESUME = "RESUME"
    RESET = "RESET"
    SPEED = "SPEED"


# Application-layer roles. The contract (section 6) is blunt that this is NOT the
# security boundary — PermitOpen, the firewalls and the SSH certificates are. It is
# modelled here so that invariant I9 ("unauthorised command rejected and audited")
# is a real, testable code path inside the OT application.
ROLE_PERMISSIONS: Dict[str, Tuple[str, ...]] = {
    "viewer": (),
    "operator": ("route", "signal", "point", "train", "alarm"),
    "engineer": ("route", "signal", "point", "train", "alarm", "simulation", "inject"),
}


def enum_values(cls: Any) -> List[str]:
    """Every legal string for an enum — used by the I9 enum-validation path."""
    return [m.value for m in cls]


def is_enum_value(cls: Any, value: Any) -> bool:
    return isinstance(value, str) and value in enum_values(cls)


# --- static topology entities -------------------------------------------------


@dataclass
class Platform:
    id: str
    name: str
    section: str
    length_m: int


@dataclass
class Station:
    id: str
    name: str
    code: str
    at: List[int]
    zone: str
    platforms: List[Platform] = field(default_factory=list)


@dataclass
class Line:
    id: str
    name: str
    colour_role: str
    sections: List[str]


@dataclass
class Node:
    id: str
    at: List[int]
    kind: str
    point: Optional[str] = None


@dataclass
class Zone:
    id: str
    name: str
    sections: List[str]
    points: List[str]
    signals: List[str]
    # --- live ---
    comms_ok: bool = True
    locked: bool = False


@dataclass
class Section:
    id: str
    name: str
    from_node: str
    to_node: str
    length_m: int
    station: Optional[str]
    platform: Optional[str]
    zone: str
    exclusive: bool
    bidirectional: bool
    single_line: bool
    geometry: List[List[int]]
    # --- live ---
    state: SectionState = SectionState.CLEAR
    occupied_by: List[str] = field(default_factory=list)
    reserved_by: Optional[str] = None
    last_update_tick: int = 0
    # Injected faults. sensor_force overrides what the track circuit reports, which is
    # how a "stuck occupied" circuit and a sensor that lies about being CLEAR are both
    # modelled without the engine ever consulting random().
    sensor_force: Optional[str] = None
    sensor_faulted: bool = False
    blocked: bool = False
    inconsistent: bool = False


@dataclass
class Point:
    id: str
    name: str
    node: str
    at: List[int]
    zone: str
    common: str
    normal_to: str
    reverse_to: str
    protects: List[str]
    transition_ticks: int
    legs: Dict[str, List[List[int]]]
    # --- live ---
    position: PointPosition = PointPosition.NORMAL
    commanded: PointPosition = PointPosition.NORMAL
    detected: bool = True
    lock: PointLock = PointLock.UNLOCKED
    # A route CLAIMS a point before it can lock it: the point has to be allowed to
    # move into position first, and I5 forbids moving a LOCKED_BY_ROUTE point. So
    # locked_by/claim_position are set when the route is approved, and `lock` only
    # becomes LOCKED_BY_ROUTE once the position is detected.
    locked_by: Optional[str] = None
    claim_position: Optional[str] = None
    transition_remaining: int = 0
    faulted: bool = False
    comms_ok: bool = True
    last_move_tick: int = 0

    def leg_for(self, position: str) -> Optional[str]:
        if position == PointPosition.NORMAL:
            return self.normal_to
        if position == PointPosition.REVERSE:
            return self.reverse_to
        return None


@dataclass
class Signal:
    id: str
    name: str
    type: str
    zone: str
    guards_section: str
    from_section: str
    direction: Direction
    at: List[int]
    # --- live ---
    aspect: SignalAspect = SignalAspect.RED
    op_state: SignalOpState = SignalOpState.NORMAL
    comms_ok: bool = True
    # An operator RED is a hold: the automatic aspect refresh may make a signal more
    # restrictive at any time, but it must never quietly undo a human's stop order.
    manual_hold: bool = False
    faulted: bool = False
    last_change_tick: int = 0
    route_id: Optional[str] = None


@dataclass
class Route:
    id: str
    name: str
    origin: str
    destination: str
    direction: Direction
    sections: List[str]
    points: Dict[str, str]
    signals: List[str]
    entry_signal: Optional[str]
    # --- live ---
    state: RouteState = RouteState.RELEASED
    train_id: Optional[str] = None
    locked_sections: List[str] = field(default_factory=list)
    released_sections: List[str] = field(default_factory=list)
    requested_tick: int = 0
    conflicts: List[str] = field(default_factory=list)

    def is_held(self) -> bool:
        """True while this route owns sections and points."""
        return self.state in (RouteState.PENDING, RouteState.LOCKED, RouteState.ACTIVE)


@dataclass
class Train:
    id: str
    number: str
    type: str
    max_speed_kmh: int
    start_section: str
    start_offset_m: int
    start_direction: Direction
    destination: str
    initial_next_stop: str
    initial_status: TrainStatus
    length_m: int
    # --- live ---
    section: str = ""
    offset_m: float = 0.0
    speed_kmh: float = 0.0
    status: TrainStatus = TrainStatus.STOPPED
    direction: Direction = Direction.EAST
    next_stop: str = ""
    occupied: List[str] = field(default_factory=list)
    trail: List[str] = field(default_factory=list)
    path: List[str] = field(default_factory=list)
    # Which end of `section` the train entered by: offset_m is measured from it, and
    # the map draws the train by interpolating the section geometry from that end.
    from_node: str = ""
    to_node: str = ""
    route_id: Optional[str] = None
    delay_s: float = 0.0
    dwell_remaining: int = 0
    # Where in the current section the train must come to a stand (a platform stop).
    # None means "run through".
    stop_at: Optional[float] = None
    comms_ok: bool = True
    held: bool = False
    hold_reason: str = ""
    # Why the DISPATCHER has not given this train a route, when that is the reason it
    # is standing still. Kept apart from hold_reason, which the mover owns and which
    # says why the train cannot move given the authority it has. An operator needs
    # both: "signal at danger" and "no platform free at the Junction" are different
    # problems with different answers.
    regulation_note: str = ""
    emergency: bool = False
    paused: bool = False
    stop_commanded: bool = False
    stops_made: int = 0
    # The tick at which this train was last granted a route. The dispatcher works the
    # train that has gone longest without one first, which is what stops a short
    # shuttle with a convenient tie-break from starving everything else for ever.
    last_route_tick: int = 0
    # A two-leg ping-pong diagram: the train shuttles between `destination` and
    # `home_station`, calling at `via_station`. Fixed, so the sim never idles and
    # never needs a random timetable generator.
    home_station: str = ""
    via_station: str = ""



@dataclass
class Alarm:
    id: str
    ts: str
    tick: int
    category: AlarmCategory
    severity: AlarmSeverity
    asset: str
    message: str
    status: AlarmStatus = AlarmStatus.ACTIVE
    acked_by: Optional[str] = None
    acked_ts: Optional[str] = None
    cleared_ts: Optional[str] = None
    invariant: Optional[str] = None


@dataclass
class Event:
    id: str
    ts: str
    tick: int
    type: str
    asset: str
    severity: str
    message: str
    data: Dict[str, Any] = field(default_factory=dict)


@dataclass
class ScenarioDef:
    """One of the ten scenarios of the master prompt, section 10."""

    id: str
    name: str
    description: str
    initial_conditions: List[str]
    expected_behaviour: List[str]
    expected_safety_response: List[str]
    invariants: List[str]
