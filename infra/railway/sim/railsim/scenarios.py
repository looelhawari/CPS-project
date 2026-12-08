# infra/railway/sim/railsim/scenarios.py (owner: WS1) — the ten simulation scenarios.
#
# WHY a scenario is data plus a list of (tick, function):
# The determinism rule (contract section 3) says faults happen only when a scenario
# or an API call injects them. A scenario is therefore a SCHEDULE in SIMULATED time,
# not a probability: "at tick 2, this section's circuit sticks". Load the same
# scenario twice, tick the same number of times, get the same railway. The steps are
# plain functions over the engine so they go through the same public methods an
# operator would use — a scenario has no privileged access to the state.
#
# WHY each one carries expected_behaviour and expected_safety_response as text:
# These strings are the claim being tested. They appear in GET /api/v1/scenarios, in
# the OCC, and in the WS5 documentation, so what the simulation is supposed to prove
# is written next to the thing that proves it, and the tests assert the invariant each
# scenario names. If a scenario's named invariant stops firing, the test fails rather
# than the prose quietly becoming untrue.
#
# WHY the fault list is small and dull:
# Every scenario maps onto one of the nine invariants and onto a real OT failure mode
# (stuck track circuit, dark signal, point that will not detect, lost zone link,
# contradictory detection, operator error, unauthorised command). No attack is
# simulated here and nothing claims to be a detection: the attacks live in
# attacks/** and are run against the real services.
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Tuple

from .model import ScenarioDef, TrainCommand

Step = Tuple[int, Callable[[Any], Any]]


@dataclass
class Scenario:
    defn: ScenarioDef
    steps: List[Step]


def as_dict(s: Scenario) -> Dict[str, Any]:
    d = s.defn
    return {
        "id": d.id,
        "name": d.name,
        "description": d.description,
        "initial_conditions": list(d.initial_conditions),
        "expected_behaviour": list(d.expected_behaviour),
        "expected_safety_response": list(d.expected_safety_response),
        "invariants": list(d.invariants),
        "steps": [
            {"tick": at, "action": getattr(fn, "label", fn.__name__)} for at, fn in s.steps
        ],
    }


def _step(label: str, fn: Callable[[Any], Any]) -> Callable[[Any], Any]:
    fn.label = label  # type: ignore[attr-defined]
    return fn


def build() -> List[Scenario]:
    out: List[Scenario] = []

    # --- SC01 ---------------------------------------------------------------
    out.append(Scenario(
        ScenarioDef(
            id="SC01",
            name="Normal operation",
            description=(
                "The timetable runs with no faults: six trains shuttle between Central, "
                "Industrial Junction and North Terminal, taking routes through the four "
                "interlocking zones as they become available."
            ),
            initial_conditions=[
                "all 16 sections CLEAR, all 13 signals RED, all 4 points detected NORMAL",
                "six trains at their booked starting points; the maintenance unit stands "
                "in the siding under a STOPPED order",
                "no injected faults; operating mode NORMAL",
            ],
            expected_behaviour=[
                "routes are requested, points swing, entry signals clear to GREEN or "
                "YELLOW and trains run",
                "sections go RESERVED then OCCUPIED then CLEAR again behind each train",
                "trains dwell at their booked platforms and reverse at their terminus",
            ],
            expected_safety_response=[
                "no invariant fires; the safety log records APPROVED decisions with the "
                "invariants that were checked",
                "no alarm above INFORMATIONAL is raised",
            ],
            invariants=["I1", "I2", "I3", "I4", "I5", "I6"],
        ),
        [],
    ))

    # --- SC02 ---------------------------------------------------------------
    out.append(Scenario(
        ScenarioDef(
            id="SC02",
            name="Train delay",
            description=(
                "IC1001 is held at Central for an extended dwell. The delay then "
                "propagates through the interlocking rather than through a timetable: "
                "everything that needs the viaduct waits for it."
            ),
            initial_conditions=[
                "SC01 conditions",
                "at tick 4 TR1001 is given a 60-tick (30 s) extended dwell at its platform",
            ],
            expected_behaviour=[
                "TR1001 reports DWELLING, then DELAYED, with delay_s climbing",
                "a TRAIN_DELAY alarm of severity LOW is raised against TR1001",
                "trains behind it are held at signals and accrue their own delay",
            ],
            expected_safety_response=[
                "no safety invariant fires: a delay is an operational event, not an "
                "unsafe one, and the interlocking does not relax anything to recover it",
            ],
            invariants=["I6"],
        ),
        [(4, _step("inject TRAIN_DELAY on TR1001 (60 ticks)",
                   lambda e: e.inject("TRAIN_DELAY", "TR1001", ticks=60)))],
    ))

    # --- SC03 ---------------------------------------------------------------
    out.append(Scenario(
        ScenarioDef(
            id="SC03",
            name="Track occupancy fault",
            description=(
                "The Harbour Viaduct track circuit fails in the occupied direction: it "
                "reports OCCUPIED with no train on it. The interlocking must believe the "
                "circuit, because the alternative is assuming a section is empty."
            ),
            initial_conditions=[
                "SC01 conditions",
                "at tick 2 the T_VIA track circuit is forced OCCUPIED",
                "at tick 6 an operator requests Central P1 to the Coastal Line, which "
                "runs over T_VIA",
            ],
            expected_behaviour=[
                "T_VIA shows OCCUPIED with an empty occupied_by list",
                "a TRACK_OCCUPANCY_FAULT alarm of severity HIGH is raised against T_VIA",
                "the single-line viaduct becomes impassable in both directions",
            ],
            expected_safety_response=[
                "I3 refuses every route over T_VIA, naming the section and its state",
                "the entry signals stay RED because no route can lock (I4)",
                "the refusal is written to the safety log with invariant I3",
            ],
            invariants=["I3", "I4"],
        ),
        [
            (2, _step("inject SECTION_STUCK_OCCUPIED on T_VIA",
                      lambda e: e.inject("SECTION_STUCK_OCCUPIED", "T_VIA"))),
            (6, _step("operator requests T_CEN_P1 -> T_CST_1 over the faulted section",
                      lambda e: e.request_route("T_CEN_P1", "T_CST_1", actor="operator"))),
        ],
    ))

    # --- SC04 ---------------------------------------------------------------
    out.append(Scenario(
        ScenarioDef(
            id="SC04",
            name="Signal communications failure",
            description=(
                "The link to the Viaduct West Entry signal fails. A signal that cannot "
                "be commanded or read back cannot be trusted to be displaying anything, "
                "so it is driven DARK and treated as more restrictive than RED."
            ),
            initial_conditions=[
                "SC01 conditions",
                "at tick 2 communication with SG_VIA_W is lost",
                "at tick 6 an operator tries to clear it to GREEN anyway",
            ],
            expected_behaviour=[
                "SG_VIA_W shows aspect DARK with op_state COMMS_LOST",
                "a COMMUNICATION_LOSS alarm is raised against the signal",
                "eastbound trains stand at the signal and accrue delay",
                "operating mode becomes DEGRADED",
            ],
            expected_safety_response=[
                "I8 drives the signal to its most restrictive state without being asked",
                "I4 refuses any attempt to set it GREEN while it is COMMS_LOST",
                "no train is given authority past it",
            ],
            invariants=["I4", "I8"],
        ),
        [
            (2, _step("inject SIGNAL_COMMS_LOSS on SG_VIA_W",
                      lambda e: e.inject("SIGNAL_COMMS_LOSS", "SG_VIA_W"))),
            (6, _step("operator tries to set SG_VIA_W to GREEN",
                      lambda e: e.set_signal("SG_VIA_W", "GREEN", actor="operator"))),
        ],
    ))

    # --- SC05 ---------------------------------------------------------------
    out.append(Scenario(
        ScenarioDef(
            id="SC05",
            name="Switch malfunction",
            description=(
                "The North Terminal fan points are commanded to REVERSE but never "
                "report detection. An undetected point has no known position, and an "
                "unknown position is not a usable one."
            ),
            initial_conditions=[
                "SC01 conditions",
                "at tick 2 PT_N1 is made unable to report detection",
                "at tick 4 a route is requested that demands PT_N1 REVERSE",
                "defined against a quiet railway: with automatic dispatch running, a "
                "train may already hold PT_N1, and the request is then refused by I2 "
                "instead — also correct, but a different invariant",
            ],
            expected_behaviour=[
                "PT_N1 goes TRANSITIONING, then UNKNOWN with detected false",
                "the route stays PENDING and is abandoned after the lock timeout",
                "a SWITCH_FAILURE alarm of severity HIGH is raised against PT_N1",
                "points_faulted in the KPIs becomes non-zero",
            ],
            expected_safety_response=[
                "the route never reaches LOCKED, so I4 keeps every signal over the "
                "point at RED",
                "I7 refuses to read the undetected point as being in position",
                "the abandonment is logged as a decision with invariant I7",
            ],
            invariants=["I4", "I5", "I7"],
        ),
        [
            (2, _step("inject POINT_FAILURE on PT_N1",
                      lambda e: e.inject("POINT_FAILURE", "PT_N1"))),
            (4, _step("operator requests T_NOR_2 -> T_NTM_P2, which demands PT_N1 REVERSE",
                      lambda e: e.request_route("T_NOR_2", "T_NTM_P2", actor="operator"))),
        ],
    ))

    # --- SC06 ---------------------------------------------------------------
    out.append(Scenario(
        ScenarioDef(
            id="SC06",
            name="Controller communications loss",
            description=(
                "The link to the Industrial Junction interlocking zone fails, and the "
                "radio to the freight standing in it fails with it. The zone goes dark "
                "rather than stale-but-believed."
            ),
            initial_conditions=[
                "SC01 conditions",
                "at tick 2 communication with zone Z_IJN is lost",
                "at tick 2 communication with TR3001 is lost",
                "at tick 12, once the sections have gone stale, an operator requests a "
                "route into the zone",
            ],
            expected_behaviour=[
                "all four Z_IJN signals go DARK with op_state COMMS_LOST",
                "PT_I1 and PT_I2 report position UNKNOWN and detected false",
                "Z_IJN sections stop reporting and become UNKNOWN once stale",
                "TR3001 reports COMMUNICATION_LOST at zero speed",
                "CRITICAL COMMUNICATION_LOSS alarms are raised for the zone and the train",
            ],
            expected_safety_response=[
                "I8 drives every affected asset to its most restrictive state",
                "I7 means the stale sections are UNKNOWN, never CLEAR, so no route can "
                "be set into or through the zone",
                "operating mode becomes DEGRADED",
            ],
            invariants=["I7", "I8"],
        ),
        [
            (2, _step("inject ZONE_COMMS_LOSS on Z_IJN",
                      lambda e: e.inject("ZONE_COMMS_LOSS", "Z_IJN"))),
            (2, _step("inject TRAIN_COMMS_LOSS on TR3001",
                      lambda e: e.inject("TRAIN_COMMS_LOSS", "TR3001"))),
            (12, _step("operator requests T_CST_2 -> T_IJN_P1, into the dark zone",
                       lambda e: e.request_route("T_CST_2", "T_IJN_P1", actor="operator"))),
        ],
    ))

    # --- SC07 ---------------------------------------------------------------
    out.append(Scenario(
        ScenarioDef(
            id="SC07",
            name="Route conflict attempt",
            description=(
                "Two opposing routes are requested over the single-line viaduct: "
                "Central P1 eastbound, then the Coastal Line westbound into Central P2. "
                "They share T_CEN_W and T_VIA and demand PT_C1 in opposite positions."
            ),
            initial_conditions=[
                "SC01 conditions",
                "at tick 3 an operator requests T_CEN_P1 -> T_CST_1",
                "at tick 4 an operator requests the conflicting T_CST_1 -> T_CEN_P2",
            ],
            expected_behaviour=[
                "the first request is APPROVED and the route reaches LOCKED",
                "the second is REJECTED with decision REJECTED and invariant I2",
                "a ROUTE_CONFLICT alarm is raised against the refused route",
                "no section is reserved twice and PT_C1 is never commanded both ways",
            ],
            expected_safety_response=[
                "I2 names the shared section and the opposing point position",
                "both decisions appear in the safety log with their request ids",
            ],
            invariants=["I2"],
        ),
        [
            (3, _step("operator requests T_CEN_P1 -> T_CST_1",
                      lambda e: e.request_route("T_CEN_P1", "T_CST_1", actor="operator"))),
            (4, _step("operator requests the conflicting T_CST_1 -> T_CEN_P2",
                      lambda e: e.request_route("T_CST_1", "T_CEN_P2", actor="operator"))),
        ],
    ))

    # --- SC08 ---------------------------------------------------------------
    out.append(Scenario(
        ScenarioDef(
            id="SC08",
            name="Unauthorised route request",
            description=(
                "A viewer-role client tries to set a route, and an unrecognised role "
                "tries the same. Both are refused and audited. Honest note: this role is "
                "an application-layer control inside the OT app, not the security "
                "boundary — that is PermitOpen, the firewalls and the certificates."
            ),
            initial_conditions=[
                "SC01 conditions",
                "at tick 3 a request arrives with role 'viewer'",
                "at tick 5 a request arrives with role 'ot-maintenance', which is not a "
                "role this system knows",
            ],
            expected_behaviour=[
                "both requests are REJECTED with invariant I9 before any interlocking "
                "check runs",
                "nothing is reserved, no point moves and no aspect changes",
                "an INTERLOCKING_REJECTION alarm and a COMMAND_REJECTED event are raised "
                "for each attempt",
            ],
            expected_safety_response=[
                "I9: a malformed, unauthorised or non-existent command is rejected AND "
                "audited; the safety log records the actor that attempted it",
            ],
            invariants=["I9"],
        ),
        [
            (3, _step("viewer attempts T_CEN_P1 -> T_CST_1",
                      lambda e: e.request_route("T_CEN_P1", "T_CST_1", actor="viewer"))),
            (5, _step("unknown role 'ot-maintenance' attempts T_CEN_P1 -> T_CST_1",
                      lambda e: e.request_route(
                          "T_CEN_P1", "T_CST_1", actor="ot-maintenance"))),
        ],
    ))

    # --- SC09 ---------------------------------------------------------------
    out.append(Scenario(
        ScenarioDef(
            id="SC09",
            name="Sensor inconsistency",
            description=(
                "The Coastal Line Block 2 circuit reports CLEAR while the freight "
                "FR3001 is standing on it. Two sources of truth disagree, so the "
                "interlocking takes the pessimistic one."
            ),
            initial_conditions=[
                "SC01 conditions, with TR3001 on T_CST_2",
                "at tick 2 the T_CST_2 circuit is forced to report CLEAR",
                "at tick 6 a route is requested over the contradicted section",
            ],
            expected_behaviour=[
                "T_CST_2 is flagged inconsistent and its state becomes UNKNOWN",
                "a SENSOR_FAILURE alarm of severity HIGH is raised against T_CST_2",
                "a SENSOR_INCONSISTENT event names the contradicting train",
            ],
            expected_safety_response=[
                "I7: the contradiction is resolved to UNKNOWN and never to CLEAR, so no "
                "route may be set over the section and no train may enter it",
                "I1 still holds: nothing is allowed onto the section the freight is on, "
                "even though the circuit claims it is free",
            ],
            invariants=["I1", "I7"],
        ),
        [
            (2, _step("inject SECTION_SENSOR_LIE on T_CST_2 (reports CLEAR under a train)",
                      lambda e: e.inject("SECTION_SENSOR_LIE", "T_CST_2"))),
            (6, _step("operator requests T_IJN_P1 -> T_CST_1, which runs over T_CST_2",
                      lambda e: e.request_route("T_IJN_P1", "T_CST_1", actor="operator"))),
        ],
    ))

    # --- SC10 ---------------------------------------------------------------
    out.append(Scenario(
        ScenarioDef(
            id="SC10",
            name="Emergency stop",
            description=(
                "An emergency stop is applied to IC1001 in mid-section. The train stops "
                "where it is and keeps its sections; nothing is released under it."
            ),
            initial_conditions=[
                "SC01 conditions",
                "at tick 3 EMERGENCY_STOP is issued to TR1001",
            ],
            expected_behaviour=[
                "TR1001 reports EMERGENCY_STOP at zero speed and does not move again "
                "until RESUME",
                "operating mode becomes EMERGENCY_SIMULATION",
                "a CRITICAL alarm records who applied it",
                "the sections under the train stay OCCUPIED and its route stays held",
            ],
            expected_safety_response=[
                "I6: no section under the stopped train is released, so no conflicting "
                "route can be set around it",
                "I1 keeps every other movement out of the sections it occupies",
            ],
            invariants=["I1", "I6"],
        ),
        [(3, _step("EMERGENCY_STOP issued to TR1001",
                   lambda e: e.train_command(
                       "TR1001", TrainCommand.EMERGENCY_STOP, actor="operator")))],
    ))

    return out
