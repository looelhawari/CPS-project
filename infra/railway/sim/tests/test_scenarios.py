# infra/railway/sim/tests/test_scenarios.py (owner: WS1) — the ten demonstrations.
#
# WHY each scenario is asserted and not just run:
# A scenario is a teaching artefact: it claims "this fault produces that safety
# response". If the claim and the engine ever drift apart the scenario teaches
# something false, which is worse than teaching nothing. So every scenario declares
# its expected safety response in metadata, and the test below checks the engine
# actually produces it: the operating mode, the alarm category, and where applicable
# the invariant ID that refused the movement.
#
# NOTE on dispatch: these run with automatic dispatch off (base.py), which is the
# configuration the scenario steps were written against. SC05 says so in its own
# initial_conditions, because with the signaller running a train may hold the point
# first and the refusal then comes from I2 instead.
import unittest

from tests.base import EngineCase, engine

# scenario id -> (operating mode, alarm category that must be live,
#                 invariant that must appear in the safety log or None)
EXPECTED = {
    "SC01": ("NORMAL", None, None),
    "SC02": ("NORMAL", "TRAIN_DELAY", None),
    "SC03": ("DEGRADED", "TRACK_OCCUPANCY_FAULT", "I3"),
    "SC04": ("DEGRADED", "COMMUNICATION_LOSS", "I4"),
    "SC05": ("DEGRADED", "SWITCH_FAILURE", "I7"),
    "SC06": ("DEGRADED", "COMMUNICATION_LOSS", "I7"),
    "SC07": ("NORMAL", "ROUTE_CONFLICT", "I2"),
    "SC08": ("NORMAL", "INTERLOCKING_REJECTION", "I9"),
    "SC09": ("DEGRADED", "SENSOR_FAILURE", "I7"),
    "SC10": ("EMERGENCY_SIMULATION", "SIMULATOR_FAULT", None),
}


class TestScenarioCatalogue(EngineCase):
    def test_all_ten_scenarios_are_offered(self):
        ids = [s["id"] for s in self.eng.scenarios()]
        self.assertEqual(ids, sorted(EXPECTED))
        self.assertEqual(len(ids), 10)

    def test_every_scenario_declares_what_it_demonstrates(self):
        for s in self.eng.scenarios():
            with self.subTest(scenario=s["id"]):
                self.assertTrue(s["name"])
                self.assertTrue(s["description"])
                self.assertTrue(s["initial_conditions"], "no initial conditions")
                self.assertTrue(s["expected_behaviour"], "no expected behaviour")
                self.assertTrue(s["expected_safety_response"], "no safety response")
                for field in ("initial_conditions", "expected_behaviour",
                              "expected_safety_response", "invariants"):
                    self.assertIsInstance(s[field], list)

    def test_the_invariants_a_scenario_names_are_real(self):
        from railsim.interlocking import ALL_INVARIANTS
        for s in self.eng.scenarios():
            for inv in s["invariants"]:
                self.assertIn(inv, ALL_INVARIANTS, s["id"])

    def test_an_unknown_scenario_is_refused(self):
        self.assertRejected(self.eng.load_scenario("SC99"), "I9")

    def test_an_operator_may_not_load_a_scenario(self):
        self.assertRejected(self.eng.load_scenario("SC01", actor="operator"), "I9")

    def test_loading_a_scenario_resets_the_railway(self):
        self.ticks(50)
        self.assertApproved(self.eng.load_scenario("SC01"))
        self.assertEqual(self.eng.clock.tick, 0)
        self.assertEqual(self.eng.scenario, "SC01")
        self.assertEqual(self.eng.alarms(status="ACTIVE"), [])


class TestScenarioOutcomes(unittest.TestCase):
    """Run each scenario and check it produces the safety response it promises."""

    def run_scenario(self, sid, ticks=40, auto_dispatch=False):
        eng = engine(auto_dispatch=auto_dispatch)
        v = eng.load_scenario(sid)
        self.assertEqual(v["decision"], "APPROVED", v["reasons"])
        for _ in range(ticks):
            eng.tick()
        return eng

    def check(self, sid, **kw):
        mode, category, invariant = EXPECTED[sid]
        eng = self.run_scenario(sid, **kw)
        self.assertEqual(str(eng.mode), mode, f"{sid} operating mode")
        live = [a["category"] for a in eng.alarms(status="ACTIVE")]
        if category is None:
            # "Quiet" means no safety fault. A LOW TRAIN_DELAY is a service matter and
            # a railway that is running is allowed to have one; a HIGH or CRITICAL
            # alarm in a scenario that injects no fault would be a real defect.
            loud = [a for a in eng.alarms(status="ACTIVE")
                    if a["severity"] in ("CRITICAL", "HIGH", "MEDIUM")]
            self.assertEqual(loud, [], f"{sid} should raise no safety alarm")
        else:
            self.assertIn(category, live, f"{sid} alarms were {live}")
        if invariant is not None:
            fired = [r["invariant"] for r in eng.safety_log(limit=900)
                     if r["decision"] == "REJECTED"]
            self.assertIn(invariant, fired, f"{sid} refusals were {sorted(set(fired))}")
        return eng

    def test_sc01_normal_operation(self):
        # SC01 is the only scenario that needs the automatic signaller: "normal
        # operation" means trains being given routes, which is what it demonstrates.
        eng = self.check("SC01", auto_dispatch=True, ticks=200)
        self.assertEqual(
            [r for r in eng.invariants() if r["status"] == "VIOLATED"], []
        )

    def test_sc02_train_delay(self):
        eng = self.check("SC02")
        delayed = [t for t in eng.trains() if t["delay_s"] > 0]
        self.assertTrue(delayed)
        self.assertTrue(any(t["dwell_remaining"] > 0 for t in eng.trains()))

    def test_sc03_track_occupancy_fault(self):
        eng = self.check("SC03")
        faulty = [s for s in eng.sections() if s["state"] in ("OCCUPIED", "FAULT")
                  and not s["occupied_by"]]
        self.assertTrue(faulty, "the stuck circuit should report with no train on it")

    def test_sc04_signal_comms_failure(self):
        eng = self.check("SC04")
        dark = [g for g in eng.signals() if g["aspect"] == "DARK"]
        self.assertTrue(dark)
        self.assertTrue(all(g["op_state"] == "COMMS_LOST" for g in dark), dark)

    def test_sc05_switch_malfunction(self):
        eng = self.check("SC05")
        pt = [p for p in eng.points() if not p["detected"]]
        self.assertTrue(pt, "the failed point must not report detection")
        self.assertTrue(all(p["position"] == "UNKNOWN" for p in pt), pt)

    def test_sc06_controller_comms_loss(self):
        eng = self.check("SC06")
        self.assertFalse(eng.topo.zones["Z_IJN"].comms_ok)
        unknown = [s["id"] for s in eng.sections() if s["state"] == "UNKNOWN"]
        self.assertTrue(set(eng.topo.zones["Z_IJN"].sections) & set(unknown))

    def test_sc07_route_conflict_attempt(self):
        eng = self.check("SC07")
        held = [r for r in eng.routes() if r["state"] in ("PENDING", "LOCKED", "ACTIVE")]
        self.assertLessEqual(len(held), 1, "only one of the conflicting pair may hold")

    def test_sc08_unauthorised_route_request(self):
        eng = self.check("SC08")
        recs = [r for r in eng.safety_log(limit=900)
                if r["invariant"] == "I9" and r["decision"] == "REJECTED"]
        self.assertTrue(recs)
        self.assertTrue(any("permitted" in " ".join(r["reasons"]) for r in recs), recs)

    def test_sc09_sensor_inconsistency(self):
        eng = self.check("SC09")
        bad = [s for s in eng.sections() if s["state"] == "UNKNOWN"]
        self.assertTrue(bad)
        for s in bad:
            self.assertNotEqual(s["state"], "CLEAR")

    def test_sc10_emergency_stop(self):
        eng = self.check("SC10")
        self.assertTrue(any(t["status"] == "EMERGENCY_STOP" for t in eng.trains()))
        crit = [a for a in eng.alarms(status="ACTIVE") if a["severity"] == "CRITICAL"]
        self.assertTrue(crit)

    def test_no_scenario_ever_breaks_an_invariant(self):
        for sid in sorted(EXPECTED):
            eng = engine()
            eng.load_scenario(sid)
            for _ in range(200):
                eng.tick()
                bad = [r for r in eng.invariants() if r["status"] == "VIOLATED"]
                self.assertEqual(bad, [], f"{sid} violated {bad} at tick {eng.clock.tick}")


if __name__ == "__main__":
    unittest.main()
