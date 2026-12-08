# infra/railway/sim/tests/test_interlocking.py (owner: WS1) — one test class per invariant.
#
# WHY the invariants are tested twice, from two directions:
# Each invariant is a pure function (railsim.interlocking.check_i*), so it can be
# handed a state and asked its opinion with nothing else running. That proves the RULE.
# But a rule nobody consults is worthless, so each class also drives the invariant
# through the public API and asserts that the verdict names the right invariant ID and
# that the refusal reached the safety log. That proves the rule is WIRED IN.
#
# WHY the engine is ticked so explicitly:
# These tests run with automatic dispatch OFF (see base.py). Nothing moves unless the
# test asks for it, so every assertion is about a known tick, not a race.
import unittest

from tests.base import EngineCase, engine
from railsim import interlocking as il
from railsim.model import PointLock, PointPosition, SectionState, SignalAspect, TrainStatus


class TestI1ExclusiveOccupancy(EngineCase):
    """I1: at most one train may occupy a section at a time."""

    def test_second_train_is_refused_the_occupied_section(self):
        sections, trains = self.eng.sections_map, self.eng.trains_map
        # TR3001 starts standing in T_CST_2.
        self.assertEqual(sections["T_CST_2"].occupied_by, ["TR3001"])
        chk = il.check_i1_exclusive_occupancy(sections, trains, "T_CST_2", "TR1001")
        self.assertFalse(chk.ok)
        self.assertEqual(chk.invariant, "I1")
        self.assertIn("TR3001", chk.reasons[0])

    def test_the_occupying_train_is_not_refused_its_own_section(self):
        chk = il.check_i1_exclusive_occupancy(
            self.eng.sections_map, self.eng.trains_map, "T_CST_2", "TR3001"
        )
        self.assertTrue(chk.ok, chk.reasons)

    def test_a_clear_section_is_available(self):
        chk = il.check_i1_exclusive_occupancy(
            self.eng.sections_map, self.eng.trains_map, "T_VIA", "TR1001"
        )
        self.assertTrue(chk.ok, chk.reasons)

    def test_two_trains_never_share_a_section_while_the_railway_runs(self):
        eng = engine(auto_dispatch=True)
        for _ in range(600):
            eng.tick()
            self.assertEqual(
                il.i1_violations(eng.sections_map, eng.trains_map), [],
                f"I1 violated at tick {eng.clock.tick}",
            )
        # And the physical model agrees: no section lists two trains.
        for s in eng.sections():
            self.assertLessEqual(len(s["occupied_by"]), 1, s)


class TestI2RouteConflict(EngineCase):
    """I2: two conflicting routes may not be locked at the same time."""

    def test_conflicting_route_is_refused_with_the_reason_named(self):
        first = self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator")
        self.assertApproved(first)
        self.assertIn("I2", first["checked"])
        second = self.eng.request_route("T_CST_1", "T_CEN_P2", actor="operator")
        self.assertRejected(second, "I2")
        self.assertIn("T_CEN_W", " ".join(second["reasons"]))
        self.assertAudited("I2", kind="route.request")

    def test_the_refusal_raises_a_route_conflict_alarm(self):
        self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator")
        self.eng.request_route("T_CST_1", "T_CEN_P2", actor="operator")
        cats = [a["category"] for a in self.eng.alarms(status="ACTIVE")]
        self.assertIn("ROUTE_CONFLICT", cats)

    def test_a_non_conflicting_route_is_still_allowed(self):
        self.assertApproved(self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"))
        # The North Terminal fan shares nothing with the Central-Viaduct corridor.
        self.assertApproved(self.eng.request_route("T_NOR_2", "T_NTM_P2", actor="operator"))

    def test_no_two_conflicting_routes_are_ever_held_together(self):
        eng = engine(auto_dispatch=True)
        for _ in range(600):
            eng.tick()
            self.assertEqual(
                il.i2_violations(eng.topo, eng.routes_map), [],
                f"I2 violated at tick {eng.clock.tick}",
            )

    def test_the_conflict_matrix_is_the_pinned_31_of_120(self):
        topo = self.eng.topo
        self.assertEqual(topo.route_pair_count(), 120)
        self.assertEqual(len(topo.conflicting_pairs()), 31)


class TestI3SectionsAvailable(EngineCase):
    """I3: a route may not be set over an occupied or unavailable section."""

    def test_route_over_an_occupied_section_is_refused(self):
        v = self.eng.request_route("T_IJN_P1", "T_CST_1", actor="operator")
        self.assertRejected(v, "I3")
        self.assertIn("T_CST_2", " ".join(v["reasons"]))
        self.assertIn("OCCUPIED", " ".join(v["reasons"]))
        self.assertAudited("I3", kind="route.request")

    def test_route_over_a_blocked_section_is_refused(self):
        self.eng.inject("SECTION_BLOCK", "T_VIA")
        self.ticks(1)
        v = self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator")
        self.assertRejected(v, "I3")
        self.assertIn("BLOCKED", " ".join(v["reasons"]))

    def test_route_over_a_faulted_section_is_refused(self):
        self.eng.inject("SECTION_FAULT", "T_VIA")
        self.ticks(1)
        v = self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator")
        self.assertRejected(v, "I3")
        self.assertIn("FAULT", " ".join(v["reasons"]))

    def test_a_stuck_occupied_circuit_is_believed(self):
        """The fail-safe direction: the interlocking trusts the circuit, not the model."""
        self.eng.inject("SECTION_STUCK_OCCUPIED", "T_VIA")
        self.ticks(1)
        self.assertEqual(self.eng.sections_map["T_VIA"].state, SectionState.OCCUPIED)
        self.assertRejected(
            self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"), "I3"
        )

    def test_the_check_function_passes_over_a_clear_route(self):
        rt = self.eng.routes_map["R_CP1_E"]
        chk = il.check_i3_sections_available(self.eng.sections_map, rt)
        self.assertTrue(chk.ok, chk.reasons)


class TestI4SignalAspect(EngineCase):
    """I4: a signal may not show a permissive aspect without a locked route and
    detected points."""

    def test_green_is_refused_without_a_locked_route(self):
        v = self.eng.set_signal("SG_CEN_1", "GREEN", actor="operator")
        self.assertRejected(v, "I4")
        self.assertIn("no LOCKED route", " ".join(v["reasons"]))
        self.assertAudited("I4", kind="signal.aspect")

    def test_green_is_refused_while_the_points_are_still_swinging(self):
        self.assertApproved(self.eng.request_route("T_CEN_P2", "T_CST_1", actor="operator"))
        self.ticks(1)
        pt = self.eng.points_map["PT_C1"]
        self.assertEqual(pt.position, PointPosition.TRANSITIONING)
        self.assertFalse(pt.detected)
        v = self.eng.set_signal("SG_CEN_2", "GREEN", actor="operator")
        self.assertRejected(v, "I4")

    def test_a_permissive_aspect_appears_once_the_route_is_locked_and_detected(self):
        self.assertApproved(self.eng.request_route("T_CEN_P2", "T_CST_1", actor="operator"))
        self.ticks(6)
        pt = self.eng.points_map["PT_C1"]
        self.assertEqual(pt.position, PointPosition.REVERSE)
        self.assertTrue(pt.detected)
        self.assertEqual(pt.lock, PointLock.LOCKED_BY_ROUTE)
        self.assertEqual(self.eng.routes_map["R_CP2_E"].state, "LOCKED")
        self.assertIn(
            self.eng.signals_map["SG_CEN_2"].aspect,
            (SignalAspect.GREEN, SignalAspect.YELLOW),
        )

    def test_red_is_always_allowed(self):
        self.assertApproved(self.eng.set_signal("SG_CEN_1", "RED", actor="operator"))

    def test_a_signal_that_lost_comms_cannot_be_cleared(self):
        self.eng.inject("SIGNAL_COMMS_LOSS", "SG_VIA_W")
        self.ticks(1)
        v = self.eng.set_signal("SG_VIA_W", "GREEN", actor="operator")
        self.assertRejected(v, "I4")
        self.assertIn("COMMS_LOST", " ".join(v["reasons"]))

    def test_no_signal_ever_shows_a_permissive_aspect_it_should_not(self):
        eng = engine(auto_dispatch=True)
        for _ in range(600):
            eng.tick()
            self.assertEqual(
                il.i4_violations(
                    eng.topo, eng.sections_map, eng.points_map, eng.routes_map,
                    eng.signals_map,
                ),
                [], f"I4 violated at tick {eng.clock.tick}",
            )


class TestI5PointMove(EngineCase):
    """I5: a point may not move while locked by a route or while its section is
    occupied."""

    def test_a_claimed_point_refuses_the_opposite_position(self):
        self.assertApproved(self.eng.request_route("T_CEN_P2", "T_CST_1", actor="operator"))
        v = self.eng.set_point("PT_C1", "NORMAL", actor="operator")
        self.assertRejected(v, "I5")
        self.assertIn("R_CP2_E", " ".join(v["reasons"]))
        self.assertAudited("I5", kind="point.position")

    def test_a_locked_point_refuses_to_move_at_all(self):
        self.assertApproved(self.eng.request_route("T_CEN_P2", "T_CST_1", actor="operator"))
        self.ticks(6)
        pt = self.eng.points_map["PT_C1"]
        self.assertEqual(pt.lock, PointLock.LOCKED_BY_ROUTE)
        chk = il.check_i5_point_move(
            self.eng.sections_map, self.eng.trains_map, pt, "NORMAL"
        )
        self.assertFalse(chk.ok)
        self.assertEqual(chk.invariant, "I5")

    def test_a_point_refuses_to_move_under_a_train(self):
        """The switch rails of PT_C1 are in T_CEN_W; put a train on them."""
        sec = self.eng.sections_map["T_CEN_W"]
        sec.occupied_by = ["TR1001"]
        sec.state = SectionState.OCCUPIED
        chk = il.check_i5_point_move(
            self.eng.sections_map, self.eng.trains_map, self.eng.points_map["PT_C1"],
            "REVERSE",
        )
        self.assertFalse(chk.ok)
        self.assertEqual(chk.invariant, "I5")
        self.assertIn("TR1001", chk.reasons[0])

    def test_the_api_refuses_a_point_whose_section_reports_occupied(self):
        self.eng.inject("SECTION_STUCK_OCCUPIED", "T_CEN_W")
        self.ticks(1)
        v = self.eng.set_point("PT_C1", "REVERSE", actor="operator")
        self.assertRejected(v, "I5")
        self.assertIn("T_CEN_W", " ".join(v["reasons"]))

    def test_a_maintenance_locked_point_refuses_to_move(self):
        self.eng.inject("POINT_MAINTENANCE_LOCK", "PT_I2")
        self.ticks(1)
        v = self.eng.set_point("PT_I2", "REVERSE", actor="operator")
        self.assertRejected(v, "I5")
        self.assertIn("LOCKED_MAINTENANCE", " ".join(v["reasons"]))

    def test_a_free_point_moves_through_transitioning(self):
        pt = self.eng.points_map["PT_N1"]
        self.assertApproved(self.eng.set_point("PT_N1", "REVERSE", actor="operator"))
        self.ticks(1)
        self.assertEqual(pt.position, PointPosition.TRANSITIONING)
        self.assertFalse(pt.detected)
        self.ticks(pt.transition_ticks)
        self.assertEqual(pt.position, PointPosition.REVERSE)
        self.assertTrue(pt.detected)

    def test_a_point_is_never_transitioning_while_locked_by_a_route(self):
        eng = engine(auto_dispatch=True)
        for _ in range(600):
            eng.tick()
            self.assertEqual(il.i5_violations(eng.points_map), [])


class TestI6ProgressiveRelease(EngineCase):
    """I6: a route releases section by section behind the train, never ahead of it."""

    def test_nothing_releases_while_the_train_sits_at_the_entry(self):
        self.assertApproved(self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"))
        rt = self.eng.routes_map["R_CP1_E"]
        t = self.eng.trains_map["TR1001"]
        self.assertEqual(il.releasable_sections(rt, t), [])

    def test_sections_release_in_route_order_strictly_behind_the_tail(self):
        self.assertApproved(self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"))
        rt = self.eng.routes_map["R_CP1_E"]
        t = self.eng.trains_map["TR1001"]
        seen = []
        for _ in range(400):
            self.eng.tick()
            for sid in rt.released_sections:
                if sid not in seen:
                    seen.append(sid)
                    # The moment a section is released the train must be off it.
                    self.assertNotIn(sid, t.occupied, f"{sid} released under the train")
            if rt.state == "RELEASED":
                break
        self.assertEqual(seen[:2], ["T_CEN_W", "T_VIA"], seen)

    def test_cancelling_a_route_with_a_train_inside_it_is_refused(self):
        self.assertApproved(self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"))
        t = self.eng.trains_map["TR1001"]
        for _ in range(400):
            self.eng.tick()
            if "T_VIA" in t.occupied:
                break
        self.assertIn("T_VIA", t.occupied)
        v = self.eng.cancel_route("R_CP1_E", actor="operator")
        self.assertRejected(v, "I6")
        self.assertIn("TR1001", " ".join(v["reasons"]))
        self.assertAudited("I6", kind="route.cancel")

    def test_cancelling_a_route_no_train_has_entered_is_allowed(self):
        self.assertApproved(self.eng.request_route("T_NOR_2", "T_NTM_P2", actor="operator"))
        self.ticks(6)
        v = self.eng.cancel_route("R_NOR_NTP2", actor="operator")
        self.assertVerdictShape(v)
        self.assertEqual(v["decision"], "RELEASED", v["reasons"])
        self.assertEqual(self.eng.routes_map["R_NOR_NTP2"].state, "RELEASED")
        self.assertEqual(self.eng.points_map["PT_N1"].lock, PointLock.UNLOCKED)

    def test_a_section_is_never_released_under_its_train(self):
        eng = engine(auto_dispatch=True)
        for _ in range(600):
            eng.tick()
            self.assertEqual(il.i6_violations(eng.routes_map, eng.trains_map), [])


class TestI7UnknownIsNotClear(EngineCase):
    """I7: UNKNOWN state is never treated as CLEAR."""

    def test_a_route_over_an_unknown_section_is_refused(self):
        self.eng.inject("SECTION_UNKNOWN", "T_VIA")
        self.ticks(1)
        v = self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator")
        self.assertRejected(v, "I7")
        self.assertIn("UNKNOWN is never read as CLEAR", " ".join(v["reasons"]))
        self.assertAudited("I7", kind="route.request")

    def test_i7_is_checked_before_i3(self):
        """An UNKNOWN section must not be reported as merely 'not occupied'."""
        self.eng.inject("SECTION_UNKNOWN", "T_VIA")
        self.ticks(1)
        v = self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator")
        self.assertEqual(v["checked"], ["I7"], "I7 must short-circuit the request")

    def test_a_contradicted_circuit_becomes_unknown_not_clear(self):
        self.eng.inject("SECTION_SENSOR_LIE", "T_CST_2")
        self.ticks(2)
        sec = self.eng.sections_map["T_CST_2"]
        self.assertTrue(sec.inconsistent)
        self.assertEqual(sec.state, SectionState.UNKNOWN)
        self.assertNotEqual(sec.state, SectionState.CLEAR)
        chk = il.check_i7_state_known(self.eng.sections_map, ["T_CST_2"], self.eng.clock.tick)
        self.assertFalse(chk.ok)
        self.assertIn("inconsistent", chk.reasons[0])

    def test_a_stale_section_is_unknown(self):
        self.eng.inject("ZONE_COMMS_LOSS", "Z_VIA")
        self.ticks(8)
        sec = self.eng.sections_map["T_VIA"]
        self.assertTrue(il.is_stale(sec, self.eng.clock.tick))
        self.assertEqual(sec.state, SectionState.UNKNOWN)
        self.assertFalse(il.section_known(sec, self.eng.clock.tick))

    def test_an_undetected_point_has_no_usable_position(self):
        self.eng.inject("POINT_FAILURE", "PT_N1")
        self.eng.set_point("PT_N1", "REVERSE", actor="operator")
        self.ticks(self.eng.points_map["PT_N1"].transition_ticks + 2)
        pt = self.eng.points_map["PT_N1"]
        self.assertFalse(pt.detected)
        self.assertEqual(pt.position, PointPosition.UNKNOWN)
        chk = il.check_i7_point_known(self.eng.points_map, ["PT_N1"])
        self.assertFalse(chk.ok)
        self.assertEqual(chk.invariant, "I7")

    def test_nothing_is_ever_reported_clear_while_unknown(self):
        eng = engine(auto_dispatch=True)
        for _ in range(600):
            eng.tick()
            self.assertEqual(
                il.i7_violations(eng.sections_map, eng.points_map, eng.clock.tick), []
            )


class TestI8CommsLoss(EngineCase):
    """I8: loss of communication drives assets to their most restrictive state."""

    def test_a_train_that_loses_comms_stops_and_is_flagged(self):
        v = self.eng.train_command("TR3001", "COMMS_LOSS", actor="operator")
        self.assertApproved(v)
        self.assertIn("I8", v["checked"])
        self.ticks(2)
        t = self.eng.trains_map["TR3001"]
        self.assertFalse(t.comms_ok)
        self.assertEqual(t.status, TrainStatus.COMMUNICATION_LOST)
        self.assertEqual(t.speed_kmh, 0.0)
        cats = [a["category"] for a in self.eng.alarms(status="ACTIVE")]
        self.assertIn("COMMUNICATION_LOSS", cats)

    def test_comms_restore_lets_the_train_run_again(self):
        self.eng.train_command("TR3001", "COMMS_LOSS", actor="operator")
        self.ticks(2)
        self.assertApproved(self.eng.train_command("TR3001", "COMMS_RESTORE", actor="operator"))
        self.ticks(2)
        t = self.eng.trains_map["TR3001"]
        self.assertTrue(t.comms_ok)
        self.assertNotEqual(t.status, TrainStatus.COMMUNICATION_LOST)

    def test_a_signal_that_loses_comms_goes_dark(self):
        self.eng.inject("SIGNAL_COMMS_LOSS", "SG_VIA_W")
        self.ticks(1)
        g = self.eng.signals_map["SG_VIA_W"]
        self.assertEqual(g.aspect, SignalAspect.DARK)
        self.assertEqual(str(g.op_state), "COMMS_LOST")
        self.assertEqual(il.restrictive_aspect(g), SignalAspect.DARK)

    def test_a_whole_zone_losing_comms_darkens_its_signals(self):
        self.eng.inject("ZONE_COMMS_LOSS", "Z_VIA")
        self.ticks(8)
        for gid in self.eng.topo.zones["Z_VIA"].signals:
            self.assertEqual(self.eng.signals_map[gid].aspect, SignalAspect.DARK, gid)

    def test_the_check_catches_a_permissive_aspect_on_a_dark_signal(self):
        g = self.eng.signals_map["SG_VIA_W"]
        g.comms_ok = False
        g.aspect = SignalAspect.GREEN
        chk = il.check_i8_comms(self.eng.signals_map, self.eng.trains_map, self.eng.topo.zones)
        self.assertFalse(chk.ok)
        self.assertEqual(chk.invariant, "I8")

    def test_i8_holds_through_a_comms_failure_and_recovery(self):
        eng = engine(auto_dispatch=True)
        eng.inject("ZONE_COMMS_LOSS", "Z_IJN")
        for _ in range(120):
            eng.tick()
            self.assertEqual(
                il.i8_violations(eng.signals_map, eng.trains_map, eng.topo.zones), []
            )
        eng.inject("ZONE_COMMS_RESTORE", "Z_IJN")
        for _ in range(120):
            eng.tick()
            self.assertEqual(
                il.i8_violations(eng.signals_map, eng.trains_map, eng.topo.zones), []
            )


class TestI9CommandValidation(EngineCase):
    """I9: every command is authorised, well-formed and audited."""

    def test_a_viewer_may_not_set_a_route(self):
        v = self.eng.request_route("T_CEN_P1", "T_CST_1", actor="viewer")
        self.assertRejected(v, "I9")
        self.assertIn("not permitted", " ".join(v["reasons"]))

    def test_an_unknown_role_is_refused(self):
        v = self.eng.set_signal("SG_CEN_1", "RED", actor="intruder")
        self.assertRejected(v, "I9")
        self.assertIn("unknown actor role", " ".join(v["reasons"]))

    def test_an_operator_may_not_inject_faults(self):
        v = self.eng.inject("SECTION_FAULT", "T_VIA", actor="operator")
        self.assertRejected(v, "I9")

    def test_unknown_assets_are_refused(self):
        self.assertRejected(self.eng.set_signal("SG_NOPE", "RED", actor="operator"), "I9")
        self.assertRejected(self.eng.set_point("PT_NOPE", "NORMAL", actor="operator"), "I9")
        self.assertRejected(
            self.eng.train_command("TR9999", "STOP", actor="operator"), "I9"
        )
        self.assertRejected(self.eng.cancel_route("R_NOPE", actor="operator"), "I9")
        self.assertRejected(self.eng.ack_alarm("AL-9999", "operator"), "I9")

    def test_malformed_values_are_refused(self):
        self.assertRejected(
            self.eng.set_signal("SG_CEN_1", "PURPLE", actor="operator"), "I9"
        )
        self.assertRejected(
            self.eng.set_point("PT_C1", "SIDEWAYS", actor="operator"), "I9"
        )
        self.assertRejected(
            self.eng.train_command("TR1001", "TELEPORT", actor="operator"), "I9"
        )
        self.assertRejected(self.eng.sim_control("WARP", actor="engineer"), "I9")
        self.assertRejected(
            self.eng.sim_control("SPEED", speed=99, actor="engineer"), "I9"
        )

    def test_a_point_may_not_be_commanded_to_transitioning_or_unknown(self):
        self.assertRejected(
            self.eng.set_point("PT_C1", "TRANSITIONING", actor="operator"), "I9"
        )
        self.assertRejected(self.eng.set_point("PT_C1", "UNKNOWN", actor="operator"), "I9")

    def test_an_impossible_route_is_refused_not_invented(self):
        v = self.eng.request_route("T_CEN_P1", "T_NTM_P2", actor="operator")
        self.assertRejected(v, "I9")
        self.assertIn("no route", " ".join(v["reasons"]).lower())

    def test_every_rejection_is_audited_and_alarmed(self):
        before = len(self.eng.safety_log(limit=500))
        rejects = [
            self.eng.request_route("T_CEN_P1", "T_CST_1", actor="viewer"),
            self.eng.set_signal("SG_CEN_1", "PURPLE", actor="operator"),
            self.eng.set_point("PT_NOPE", "NORMAL", actor="operator"),
            self.eng.train_command("TR1001", "TELEPORT", actor="operator"),
            self.eng.sim_control("WARP", actor="engineer"),
        ]
        for v in rejects:
            self.assertRejected(v, "I9")
        log = self.eng.safety_log(limit=500)
        self.assertEqual(len(log) - before, len(rejects))
        ids = {r["request_id"] for r in log}
        for v in rejects:
            self.assertIn(v["request_id"], ids)
        evs = self.eng.events(type="COMMAND_REJECTED", limit=500)
        self.assertGreaterEqual(len(evs), len(rejects))

    def test_the_check_function_is_usable_on_its_own(self):
        ok = il.check_i9_command("signal", "operator", "SG_CEN_1", {"SG_CEN_1": 1})
        self.assertTrue(ok.ok, ok.reasons)
        bad = il.check_i9_command("signal", "viewer", "SG_CEN_1", {"SG_CEN_1": 1})
        self.assertFalse(bad.ok)
        self.assertEqual(bad.invariant, "I9")
        missing = il.check_i9_command("signal", "operator", "", {"SG_CEN_1": 1})
        self.assertFalse(missing.ok)
        self.assertIn("missing asset id", missing.reasons[0])


class TestInvariantTable(EngineCase):
    """The live I1-I9 table the read-only interlocking service publishes."""

    def test_every_invariant_is_listed_with_its_id_and_text(self):
        rows = self.eng.invariants()
        self.assertEqual([r["id"] for r in rows], list(il.ALL_INVARIANTS))
        for r in rows:
            self.assertTrue(r["text"])
            self.assertIn("status", r)

    def test_nothing_is_violated_in_normal_operation(self):
        eng = engine(auto_dispatch=True)
        for _ in range(400):
            eng.tick()
        bad = [r for r in eng.invariants() if r["status"] == "VIOLATED"]
        self.assertEqual(bad, [], bad)


if __name__ == "__main__":
    unittest.main()
