# infra/railway/sim/tests/test_determinism.py (owner: WS1) — the same inputs twice.
#
# WHY this is a safety test and not a nicety:
# The point of the whole exercise is that an attack or a fault can be shown to have
# caused an effect. If the railway wandered on its own, no demonstration would prove
# anything: "the train stopped" could always be luck. So the engine is a pure function
# of (topology, ticks, injected commands). These tests pin that down three ways:
# nothing in the package consults randomness or the wall clock, two engines ticked the
# same number of times serialise byte-identically, and RESET really is a fresh engine.
import ast
import json
import re
import unittest
from pathlib import Path

from tests.base import SIM_DIR, EngineCase, engine
from railsim.model import TICK_MS


def dump(eng):
    """Byte-exact serialisation of everything the API publishes."""
    return json.dumps(
        {
            "state": eng.state(),
            "stations": eng.stations(),
            "safety": eng.safety_log(limit=1000),
            "events": eng.events(limit=1000),
            "alarms": eng.alarms(),
            "invariants": eng.invariants(),
            "simulation": eng.simulation(),
        },
        sort_keys=True, default=str,
    )


class TestSourceIsDeterministic(unittest.TestCase):
    """The simulation may not have a source of entropy at all.

    The checks run over ast.unparse() of each module rather than its raw text, so a
    comment that merely MENTIONS time.time() or uuid4 (several of them explain why
    those are forbidden) cannot fail the test, and a real call cannot hide in one.
    """

    def source_files(self):
        return sorted((SIM_DIR / "railsim").glob("*.py"))

    def code_of(self, path):
        return ast.unparse(ast.parse(path.read_text(encoding="utf-8")))

    def test_the_package_is_more_than_one_file(self):
        self.assertGreaterEqual(len(self.source_files()), 10)

    def test_nothing_imports_random_or_generates_an_id_from_entropy(self):
        for f in self.source_files():
            code = self.code_of(f)
            for forbidden in ("import random", "random.", "os.urandom", "uuid",
                              "secrets."):
                self.assertNotIn(forbidden, code, f"{f.name} uses {forbidden}")
            # hash() of a str is salted per process, so it may not decide anything.
            self.assertNotRegex(code, r"\bhash\(", f.name)

    def test_nothing_reads_the_host_clock_for_a_control_decision(self):
        for f in self.source_files():
            code = self.code_of(f)
            for forbidden in ("time.time(", "time.monotonic(", "datetime.now(",
                              "datetime.utcnow(", "perf_counter(", "date.today("):
                self.assertNotIn(forbidden, code, f"{f.name} reads the host clock")

    def test_only_the_standard_library_is_imported(self):
        allowed = {
            "__future__", "json", "enum", "queue", "re", "ast", "collections",
            "dataclasses", "datetime", "typing", "pathlib", "os", "copy", "math",
            "itertools", "functools", "bisect", "heapq", "unittest",
        }
        for f in self.source_files():
            tree = ast.parse(f.read_text(encoding="utf-8"))
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    for a in node.names:
                        self.assertIn(a.name.split(".")[0], allowed, f.name)
                elif isinstance(node, ast.ImportFrom):
                    if node.level:  # from .model import ... — our own package
                        continue
                    self.assertIn((node.module or "").split(".")[0], allowed, f.name)


class TestTwoEnginesAgree(unittest.TestCase):
    def test_two_hundred_ticks_are_byte_identical(self):
        a, b = engine(auto_dispatch=True), engine(auto_dispatch=True)
        for _ in range(200):
            a.tick()
            b.tick()
        self.assertEqual(a.clock.tick, 200)
        self.assertEqual(dump(a), dump(b))

    def test_the_same_commands_in_the_same_order_give_the_same_railway(self):
        def run(eng):
            eng.request_route("T_CEN_P1", "T_CST_1", actor="operator")
            for i in range(120):
                eng.tick()
                if i == 10:
                    eng.inject("SECTION_UNKNOWN", "T_IJN_E")
                if i == 40:
                    eng.train_command("TR1002", "COMMS_LOSS", actor="operator")
                if i == 60:
                    eng.set_signal("SG_CEN_1", "RED", actor="operator")
                if i == 80:
                    eng.request_route("T_CST_1", "T_CEN_P2", actor="operator")
            return eng

        self.assertEqual(dump(run(engine())), dump(run(engine())))

    def test_interleaving_the_two_engines_changes_nothing(self):
        """Engine A ticked to 100 then 100 more == engine B ticked 200 in one go."""
        a, b = engine(auto_dispatch=True), engine(auto_dispatch=True)
        for _ in range(100):
            a.tick()
        for _ in range(100):
            a.tick()
        for _ in range(200):
            b.tick()
        self.assertEqual(dump(a), dump(b))


class TestSimulatedTime(EngineCase):
    def test_timestamps_come_from_the_simulated_clock(self):
        self.assertEqual(self.eng.state()["sim_time"], "2026-12-08T06:00:00Z")
        self.ticks(120)  # 120 x 500 ms = 60 s
        self.assertEqual(self.eng.state()["sim_time"], "2026-12-08T06:01:00Z")
        self.assertEqual(TICK_MS, 500)

    def test_every_timestamp_is_iso_8601_utc(self):
        self.ticks(30)
        self.eng.set_signal("SG_CEN_1", "RED", actor="operator")
        stamps = (
            [e["ts"] for e in self.eng.events(limit=500)]
            + [r["ts"] for r in self.eng.safety_log(limit=500)]
            + [a["raised_ts"] for a in self.eng.alarms()]
        )
        self.assertTrue(stamps)
        for ts in stamps:
            self.assertRegex(ts, r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")

    def test_a_paused_simulation_advances_no_simulated_time(self):
        self.ticks(10)
        self.assertApproved(self.eng.sim_control("PAUSE"))
        frozen = dump(self.eng)
        self.ticks(50)
        self.assertEqual(self.eng.clock.tick, 10)
        self.assertEqual(dump(self.eng), frozen)
        self.assertApproved(self.eng.sim_control("RESUME"))
        self.ticks(1)
        self.assertEqual(self.eng.clock.tick, 11)

    def test_replay_speed_does_not_touch_the_simulated_tick(self):
        self.assertApproved(self.eng.sim_control("SPEED", speed=4.0))
        self.ticks(10)
        self.assertEqual(self.eng.clock.tick, 10)
        self.assertEqual(self.eng.simulation()["tick_ms"], TICK_MS)
        self.assertEqual(self.eng.simulation()["speed"], 4.0)


class TestResetIsAFreshEngine(unittest.TestCase):
    def test_reset_returns_the_railway_to_tick_zero(self):
        eng = engine(auto_dispatch=True)
        fresh = dump(eng)
        for _ in range(150):
            eng.tick()
        eng.inject("SECTION_FAULT", "T_VIA")
        eng.train_command("TR1001", "EMERGENCY_STOP", actor="operator")
        v = eng.sim_control("RESET")
        self.assertEqual(v["decision"], "APPROVED", v["reasons"])
        after = json.loads(dump(eng))
        before = json.loads(fresh)
        # The audit trail legitimately differs: the reset itself is a recorded
        # decision, and so were the commands before it. Everything the railway is
        # must match a brand-new engine.
        for key in ("stations", "alarms", "invariants"):
            self.assertEqual(after[key], before[key], key)
        # events_recent/alarms_recent carry the log, which legitimately remembers the
        # reset. Everything else in the state payload is the railway itself.
        for key in sorted(after["state"]):
            if key in ("events_recent", "alarms_recent"):
                continue
            self.assertEqual(after["state"][key], before["state"][key], key)

    def test_reset_keeps_subscribers_attached(self):
        eng = engine()
        q = eng.subscribe()
        eng.sim_control("RESET")
        eng.tick()
        self.assertFalse(q.empty())
        eng.unsubscribe(q)


if __name__ == "__main__":
    unittest.main()
