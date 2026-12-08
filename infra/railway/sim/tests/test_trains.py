# infra/railway/sim/tests/test_trains.py (owner: WS1) — movement, occupancy, dwell, delay.
#
# WHY movement is tested at all in a safety simulation:
# Every invariant above depends on the train model telling the truth. I1 is only
# meaningful if a train really occupies a section; I6 is only meaningful if a train has
# a LENGTH, so that "the train has cleared the section" is a physical statement rather
# than a bookkeeping one. These tests pin the physics the interlocking is reasoning
# about: position along the section in metres, a body that spans section boundaries,
# occupancy that appears and disappears with the geometry, and dwell/delay bookkeeping.
import unittest

from tests.base import EngineCase, engine
from railsim.model import TRAIN_LENGTH_M, TrainStatus
from railsim.trains import APPROACH_ZONE_M


class TestInitialPlacement(EngineCase):
    def test_every_train_is_placed_and_occupies_its_section(self):
        for t in self.eng.trains():
            self.assertIn(t["section"], self.eng.sections_map)
            self.assertIn(t["section"], t["occupied"])
            sec = self.eng.sections_map[t["section"]]
            self.assertIn(t["id"], sec.occupied_by)

    def test_train_length_follows_its_type(self):
        for t in self.eng.trains():
            self.assertEqual(t["length_m"], TRAIN_LENGTH_M[t["type"]])

    def test_a_train_reports_a_position_on_the_drawn_geometry(self):
        """The OCC draws the train at this point; it is interpolated along the
        section's polyline, so it must be a two-number point inside the viewBox."""
        vb = self.eng.topology_raw()["meta"]["viewbox"]
        for t in self.eng.trains():
            self.assertEqual(len(t["at"]), 2, t["at"])
            x, y = t["at"]
            self.assertGreaterEqual(x, 0.0)
            self.assertLessEqual(x, vb[2])
            self.assertGreaterEqual(y, 0.0)
            self.assertLessEqual(y, vb[3])

    def test_progress_is_a_fraction_of_the_section_length(self):
        for t in self.eng.trains():
            self.assertGreaterEqual(t["progress"], 0.0)
            self.assertLessEqual(t["progress"], 1.0)
            sec = self.eng.sections_map[t["section"]]
            self.assertLessEqual(t["offset_m"], sec.length_m + 0.01)


class TestMovement(EngineCase):
    def test_a_train_with_authority_accelerates_and_covers_ground(self):
        self.assertApproved(self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"))
        t = self.eng.trains_map["TR1001"]
        self.ticks(20)  # the opening dwell has to run down first
        before = t.offset_m
        self.ticks(10)
        self.assertGreater(t.speed_kmh, 0.0)
        self.assertGreater(t.offset_m, before)
        self.assertEqual(t.status, TrainStatus.RUNNING)

    def test_a_train_never_exceeds_its_line_or_its_own_limit(self):
        eng = engine(auto_dispatch=True)
        for _ in range(400):
            eng.tick()
            for t in eng.trains_map.values():
                self.assertLessEqual(t.speed_kmh, t.max_speed_kmh + 0.01, t.id)

    def test_a_train_crosses_into_the_next_section_and_occupies_both(self):
        self.assertApproved(self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"))
        t = self.eng.trains_map["TR1001"]
        spanned = False
        for _ in range(200):
            self.eng.tick()
            if t.section == "T_CEN_W":
                self.assertIn("T_CEN_P1", t.occupied)
                spanned = True
                break
        self.assertTrue(spanned, "the train never reached the next section")
        self.assertEqual(self.eng.sections_map["T_CEN_W"].occupied_by, ["TR1001"])

    def test_the_tail_eventually_clears_the_section_behind(self):
        self.assertApproved(self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"))
        t = self.eng.trains_map["TR1001"]
        for _ in range(400):
            self.eng.tick()
            if "T_CEN_P1" not in t.occupied:
                break
        self.assertNotIn("T_CEN_P1", t.occupied)
        self.assertEqual(self.eng.sections_map["T_CEN_P1"].occupied_by, [])

    def test_occupancy_transitions_are_logged_as_events(self):
        self.assertApproved(self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"))
        for _ in range(200):
            self.eng.tick()
            if self.eng.trains_map["TR1001"].section == "T_CEN_W":
                break
        entered = [e for e in self.eng.events(type="SECTION_ENTERED", limit=500)]
        self.assertTrue(entered)
        self.assertEqual(entered[-1]["asset"], "T_CEN_W")
        hist = self.eng.train_history("TR1001")
        self.assertEqual(hist[0]["event"], "INITIAL")
        self.assertIn("ENTERED_SECTION", [h["event"] for h in hist])

    def test_a_train_without_authority_draws_up_to_the_signal_and_no_further(self):
        """It may approach the signal at the end of its own section — that is what a
        driver does — but it may not pass it, so it ends the test at a stand at the
        section boundary with the next section still clear."""
        t = self.eng.trains_map["TR1001"]
        sec = self.eng.sections_map["T_CEN_P1"]
        self.ticks(200)
        self.assertEqual(t.section, "T_CEN_P1", "no authority, so no section crossed")
        self.assertEqual(t.speed_kmh, 0.0)
        self.assertGreater(t.offset_m, 0.0, "it should have drawn up to the signal")
        self.assertLessEqual(
            sec.length_m - t.offset_m, float(APPROACH_ZONE_M),
            "it must come to a stand inside the approach zone, short of the signal",
        )
        self.assertTrue(t.held)
        self.assertIn("no movement authority", t.hold_reason)
        self.assertEqual(self.eng.sections_map["T_CEN_W"].occupied_by, [])


class TestDwellAndDelay(EngineCase):
    def test_the_opening_dwell_runs_down_tick_by_tick(self):
        t = self.eng.trains_map["TR1001"]
        self.assertEqual(t.status, TrainStatus.DWELLING)
        start = t.dwell_remaining
        self.assertGreater(start, 0)
        self.ticks(3)
        self.assertEqual(t.dwell_remaining, start - 3)
        self.ticks(start)
        self.assertEqual(t.dwell_remaining, 0)

    def test_a_train_held_without_authority_accrues_delay(self):
        t = self.eng.trains_map["TR1001"]
        self.ticks(20)
        first = t.delay_s
        self.ticks(40)
        self.assertGreater(t.delay_s, first)
        self.assertEqual(t.status, TrainStatus.DELAYED)
        self.assertTrue(t.held)

    def test_enough_delay_raises_a_train_delay_alarm(self):
        self.ticks(120)
        cats = [a["category"] for a in self.eng.alarms(status="ACTIVE")]
        self.assertIn("TRAIN_DELAY", cats)

    def test_an_injected_delay_extends_the_dwell_and_books_the_lost_time(self):
        t = self.eng.trains_map["TR1001"]
        dwell, delay = t.dwell_remaining, t.delay_s
        self.eng.inject("TRAIN_DELAY", "TR1001", ticks=30)
        self.assertEqual(t.dwell_remaining, dwell + 30)
        self.assertEqual(t.delay_s, delay + 15.0)  # 30 ticks x 500 ms
        self.ticks(5)
        self.assertEqual(t.status, TrainStatus.DWELLING)
        self.assertEqual(t.speed_kmh, 0.0)
        self.ticks(dwell + 30)
        self.assertEqual(t.dwell_remaining, 0)
        cats = [a["category"] for a in self.eng.alarms(status="ACTIVE")]
        self.assertIn("TRAIN_DELAY", cats)

    def test_a_train_stops_at_its_platform_and_counts_the_stop(self):
        eng = engine(auto_dispatch=True)
        arrived = None
        for _ in range(500):
            eng.tick()
            for t in eng.trains_map.values():
                if t.stops_made > 0:
                    arrived = t
                    break
            if arrived:
                break
        self.assertIsNotNone(arrived, "no train completed a station stop in 500 ticks")
        self.assertEqual(arrived.speed_kmh, 0.0)
        self.assertEqual(arrived.status, TrainStatus.DWELLING)
        self.assertGreater(arrived.dwell_remaining, 0)
        evs = eng.events(type="TRAIN_ARRIVED", limit=500)
        self.assertTrue(evs)


class TestTrainCommands(EngineCase):
    def test_pause_and_resume(self):
        self.assertApproved(self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"))
        t = self.eng.trains_map["TR1001"]
        self.assertApproved(self.eng.train_command("TR1001", "PAUSE", actor="operator"))
        self.ticks(40)
        self.assertTrue(t.paused)
        self.assertEqual(t.speed_kmh, 0.0)
        at = (t.section, t.offset_m)
        self.assertApproved(self.eng.train_command("TR1001", "RESUME", actor="operator"))
        self.ticks(10)
        self.assertFalse(t.paused)
        self.assertNotEqual((t.section, t.offset_m), at)

    def test_stop_brings_a_running_train_to_a_stand(self):
        self.assertApproved(self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"))
        t = self.eng.trains_map["TR1001"]
        self.ticks(30)
        self.assertGreater(t.speed_kmh, 0.0)
        self.assertApproved(self.eng.train_command("TR1001", "STOP", actor="operator"))
        self.ticks(30)
        self.assertEqual(t.speed_kmh, 0.0)

    def test_emergency_stop_is_immediate_and_critical(self):
        self.assertApproved(self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"))
        self.ticks(30)
        t = self.eng.trains_map["TR1001"]
        v = self.eng.train_command("TR1001", "EMERGENCY_STOP", actor="operator")
        self.assertApproved(v)
        self.assertEqual(t.speed_kmh, 0.0)
        self.assertEqual(t.status, TrainStatus.EMERGENCY_STOP)
        at = (t.section, t.offset_m)
        self.ticks(20)
        self.assertEqual((t.section, t.offset_m), at, "an emergency stop must stay stopped")
        crit = [a for a in self.eng.alarms(status="ACTIVE") if a["severity"] == "CRITICAL"]
        self.assertTrue(crit)
        self.assertEqual(str(self.eng.mode), "EMERGENCY_SIMULATION")

    def test_resume_clears_an_emergency_stop(self):
        self.eng.train_command("TR1001", "EMERGENCY_STOP", actor="operator")
        self.ticks(2)
        self.assertApproved(self.eng.train_command("TR1001", "RESUME", actor="operator"))
        self.ticks(2)
        t = self.eng.trains_map["TR1001"]
        self.assertFalse(t.emergency)
        self.assertNotEqual(t.status, TrainStatus.EMERGENCY_STOP)

    def test_every_command_is_audited(self):
        for cmd in ("PAUSE", "RESUME", "STOP", "EMERGENCY_STOP", "COMMS_LOSS",
                    "COMMS_RESTORE"):
            self.assertApproved(self.eng.train_command("TR1001", cmd, actor="operator"))
        recs = [r for r in self.eng.safety_log(limit=500) if r["kind"] == "train.command"]
        self.assertEqual(len(recs), 6)
        self.assertEqual(
            [r["detail"]["command"] for r in recs],
            ["PAUSE", "RESUME", "STOP", "EMERGENCY_STOP", "COMMS_LOSS", "COMMS_RESTORE"],
        )


if __name__ == "__main__":
    unittest.main()
