# infra/railway/sim/tests/test_engine_api.py (owner: WS1) — the pinned public surface.
#
# WHY a test that only checks method names exists:
# WS2 (the API service) and WS3 (the OCC) are written against this interface without
# seeing the engine. A rename here is not a refactor, it is a broken build in two
# other workstreams, so the agreed names are asserted as data. The rest of the module
# checks the shapes those callers depend on: the state payload of contract section 6,
# the verdict object of section 5, the event/alarm/safety readers with their filters,
# and the subscribe/unsubscribe queues the SSE stream is built on.
import queue
import unittest

from tests.base import EngineCase, engine
from railsim import ENGINE_VERSION, Engine
from railsim.interlocking import ALL_INVARIANTS

PINNED = [
    "tick", "state", "topology_raw", "request_route", "cancel_route", "set_signal",
    "set_point", "train_command", "ack_alarm", "sim_control", "load_scenario",
    "scenarios", "alarms", "events", "safety_log", "trains", "sections", "signals",
    "points", "routes", "zones", "stations", "train_history", "signal_history",
    "subscribe", "unsubscribe",
]


class TestPinnedInterface(EngineCase):
    def test_every_pinned_method_exists_and_is_callable(self):
        for name in PINNED:
            self.assertTrue(hasattr(self.eng, name), f"missing {name}")
            self.assertTrue(callable(getattr(self.eng, name)), name)

    def test_the_engine_is_constructed_from_a_topology_path_alone(self):
        from tests.base import TOPOLOGY
        eng = Engine(TOPOLOGY)
        self.assertEqual(eng.clock.tick, 0)
        self.assertTrue(eng.auto_dispatch, "the service default is the signaller on")
        self.assertTrue(ENGINE_VERSION)

    def test_the_readers_all_return_lists_of_dicts_with_ids(self):
        for name in ("trains", "sections", "signals", "points", "routes", "zones",
                     "stations"):
            rows = getattr(self.eng, name)()
            self.assertIsInstance(rows, list, name)
            self.assertTrue(rows, name)
            for row in rows:
                self.assertIn("id", row, name)

    def test_topology_raw_is_the_file_as_written(self):
        from tests.base import raw_topology
        self.assertEqual(self.eng.topology_raw(), raw_topology())


class TestStatePayload(EngineCase):
    def test_the_state_payload_matches_the_contract(self):
        st = self.eng.state()
        self.assertEqual(
            sorted(st),
            sorted([
                "tick", "sim_time", "mode", "paused", "speed", "scenario", "trains",
                "sections", "signals", "points", "routes", "zones", "kpis",
                "alarms_recent", "events_recent",
            ]),
        )

    def test_the_kpis_are_all_present_and_consistent(self):
        k = self.eng.state()["kpis"]
        self.assertEqual(
            sorted(k),
            sorted([
                "trains_total", "trains_moving", "trains_stopped", "sections_occupied",
                "sections_clear", "sections_faulted", "routes_active", "routes_reserved",
                "signals_total", "signals_faulted", "points_total", "points_faulted",
                "alarms_active",
            ]),
        )
        self.assertEqual(k["trains_total"], len(self.eng.trains()))
        self.assertEqual(k["trains_moving"] + k["trains_stopped"], k["trains_total"])
        self.assertEqual(k["signals_total"], len(self.eng.signals()))
        self.assertEqual(k["points_total"], len(self.eng.points()))

    def test_tick_returns_the_state_it_published(self):
        st = self.eng.tick()
        self.assertEqual(st["tick"], 1)
        self.assertEqual(st, self.eng.state())

    def test_enums_serialise_as_their_contract_strings(self):
        st = self.eng.state()
        self.assertIn(st["mode"], ("NORMAL", "DEGRADED", "MAINTENANCE",
                                   "SIMULATION_PAUSED", "EMERGENCY_SIMULATION"))
        for s in st["sections"]:
            self.assertIn(s["state"], ("CLEAR", "OCCUPIED", "RESERVED", "BLOCKED",
                                       "FAULT", "UNKNOWN"))
        for g in st["signals"]:
            self.assertIn(g["aspect"], ("RED", "YELLOW", "GREEN", "DARK", "FAULT"))
        for p in st["points"]:
            self.assertIn(p["position"], ("NORMAL", "REVERSE", "TRANSITIONING",
                                          "UNKNOWN"))
            self.assertIn(p["lock"], ("UNLOCKED", "LOCKED_BY_ROUTE",
                                      "LOCKED_MAINTENANCE"))
        for t in st["trains"]:
            self.assertIn(t["status"], ("STOPPED", "RUNNING", "APPROACHING",
                                        "DWELLING", "DELAYED", "EMERGENCY_STOP",
                                        "COMMUNICATION_LOST"))
            self.assertIn(t["direction"], ("EAST", "WEST"))


class TestVerdicts(EngineCase):
    def test_every_mutating_method_returns_a_verdict(self):
        calls = [
            self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"),
            self.eng.set_signal("SG_CEN_1", "RED", actor="operator"),
            self.eng.set_point("PT_N1", "REVERSE", actor="operator"),
            self.eng.train_command("TR1001", "PAUSE", actor="operator"),
            self.eng.sim_control("PAUSE"),
            self.eng.load_scenario("SC01"),
            self.eng.inject("SECTION_BLOCK", "T_VIA"),
            self.eng.cancel_route("R_NOPE", actor="operator"),
            self.eng.ack_alarm("AL-9999", "operator"),
        ]
        for v in calls:
            self.assertVerdictShape(v)

    def test_request_ids_are_sequential_and_unique(self):
        ids = [
            self.eng.set_signal("SG_CEN_1", "RED", actor="operator")["request_id"]
            for _ in range(5)
        ]
        self.assertEqual(len(set(ids)), 5)
        self.assertEqual(ids, sorted(ids))

    def test_an_acknowledged_alarm_is_not_cleared(self):
        self.ticks(120)
        live = self.eng.alarms(status="ACTIVE")
        self.assertTrue(live)
        v = self.eng.ack_alarm(live[0]["id"], "operator")
        self.assertApproved(v)
        self.assertIn("does not clear", " ".join(v["reasons"]))
        acked = [a for a in self.eng.alarms(status="ACKNOWLEDGED")]
        self.assertEqual(acked[0]["id"], live[0]["id"])
        self.assertEqual(acked[0]["acked_by"], "operator")


class TestReaders(EngineCase):
    def test_alarms_can_be_filtered(self):
        self.eng.inject("SECTION_FAULT", "T_VIA")
        self.ticks(1)
        self.assertTrue(self.eng.alarms(category="TRACK_OCCUPANCY_FAULT"))
        self.assertTrue(self.eng.alarms(severity="HIGH"))
        self.assertTrue(self.eng.alarms(status="ACTIVE"))
        self.assertEqual(self.eng.alarms(category="SIGNAL_FAILURE"), [])

    def test_events_can_be_filtered_and_limited(self):
        self.ticks(20)
        self.assertTrue(self.eng.events(type="SIM_INIT"))
        self.assertTrue(self.eng.events(asset="simulation"))
        self.assertEqual(self.eng.events(type="NOT_A_TYPE"), [])
        self.assertLessEqual(len(self.eng.events(limit=3)), 3)
        later = self.eng.events(since=self.eng.clock.iso_at(10))
        self.assertTrue(all(e["ts"] >= self.eng.clock.iso_at(10) for e in later))

    def test_every_event_carries_the_fields_the_siem_needs(self):
        self.ticks(5)
        for e in self.eng.events(limit=50):
            self.assertEqual(
                sorted(e),
                ["asset", "data", "id", "message", "severity", "tick", "ts", "type"],
            )

    def test_the_safety_log_names_the_invariant_for_every_decision(self):
        self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator")
        self.eng.request_route("T_CST_1", "T_CEN_P2", actor="operator")
        recs = self.eng.safety_log(limit=50)
        self.assertTrue(recs)
        for r in recs:
            self.assertEqual(
                sorted(r),
                ["actor", "asset", "checked", "decision", "detail", "invariant",
                 "kind", "reasons", "request_id", "tick", "ts"],
            )
            for inv in r["checked"]:
                self.assertIn(inv, ALL_INVARIANTS)
            if r["decision"] == "REJECTED":
                self.assertIn(r["invariant"], ALL_INVARIANTS)

    def test_the_safety_log_respects_its_limit(self):
        for _ in range(12):
            self.eng.set_signal("SG_CEN_1", "RED", actor="operator")
        self.assertEqual(len(self.eng.safety_log(limit=5)), 5)

    def test_histories_are_bounded_and_ordered(self):
        self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator")
        self.ticks(200)
        hist = self.eng.train_history("TR1001")
        self.assertTrue(hist)
        self.assertEqual([h["tick"] for h in hist], sorted(h["tick"] for h in hist))
        self.assertEqual(self.eng.train_history("TR9999"), [])
        sig = self.eng.signal_history("SG_CEN_1")
        self.assertTrue(sig)
        self.assertIn("aspect", sig[0])
        self.assertEqual(self.eng.signal_history("SG_NOPE"), [])

    def test_the_invariant_table_is_the_nine(self):
        rows = self.eng.invariants()
        self.assertEqual(len(rows), 9)
        self.assertEqual([r["id"] for r in rows], list(ALL_INVARIANTS))


class TestSubscriptions(EngineCase):
    def test_a_subscriber_receives_state_frames(self):
        q = self.eng.subscribe()
        self.assertIsInstance(q, queue.Queue)
        self.eng.tick()
        kind, payload = q.get_nowait()
        self.assertEqual(kind, "state")
        self.assertEqual(payload["tick"], 1)

    def test_a_subscriber_receives_safety_records_and_alarms(self):
        q = self.eng.subscribe()
        self.eng.inject("SECTION_FAULT", "T_VIA")
        kinds = set()
        while not q.empty():
            kind, _ = q.get_nowait()
            kinds.add(kind)
        self.assertIn("safety", kinds)
        self.assertIn("alarm", kinds)

    def test_unsubscribe_stops_the_stream(self):
        q = self.eng.subscribe()
        self.eng.unsubscribe(q)
        while not q.empty():
            q.get_nowait()
        self.eng.tick()
        self.assertTrue(q.empty())

    def test_a_full_queue_never_stalls_the_interlocking(self):
        q = self.eng.subscribe()
        for _ in range(200):  # far more than the queue holds
            self.eng.tick()
        self.assertEqual(self.eng.clock.tick, 200)
        self.assertTrue(q.full())
        self.eng.unsubscribe(q)

    def test_unsubscribing_something_that_was_never_subscribed_is_harmless(self):
        self.eng.unsubscribe(queue.Queue())


class TestSimControl(EngineCase):
    def test_start_pause_resume_and_speed(self):
        self.assertApproved(self.eng.sim_control("START"))
        self.assertFalse(self.eng.paused)
        self.assertApproved(self.eng.sim_control("PAUSE"))
        self.assertTrue(self.eng.paused)
        self.assertEqual(str(self.eng.mode), "SIMULATION_PAUSED")
        self.assertApproved(self.eng.sim_control("RESUME"))
        self.assertFalse(self.eng.paused)
        self.assertApproved(self.eng.sim_control("SPEED", speed=2.5))
        self.assertEqual(self.eng.speed, 2.5)

    def test_a_viewer_may_not_control_the_simulation(self):
        self.assertRejected(self.eng.sim_control("PAUSE", actor="viewer"), "I9")
        self.assertRejected(self.eng.sim_control("RESET", actor="operator"), "I9")

    def test_the_simulation_block_reports_what_the_occ_shows(self):
        s = self.eng.simulation()
        self.assertEqual(
            sorted(s),
            sorted(["auto_dispatch", "event_write_failures", "mode", "paused",
                    "scenario", "speed", "tick", "tick_ms", "sim_time"]),
        )


class TestJsonlSink(unittest.TestCase):
    def test_events_and_decisions_reach_the_append_only_file(self):
        import json
        import tempfile
        from pathlib import Path
        from tests.base import TOPOLOGY
        with tempfile.TemporaryDirectory() as d:
            path = str(Path(d) / "railway.jsonl")
            eng = Engine(TOPOLOGY, jsonl_path=path, auto_dispatch=False)
            eng.request_route("T_CEN_P1", "T_CST_1", actor="operator")
            eng.set_signal("SG_CEN_1", "PURPLE", actor="operator")
            for _ in range(5):
                eng.tick()
            lines = Path(path).read_text(encoding="utf-8").strip().splitlines()
            self.assertTrue(lines)
            kinds = set()
            for ln in lines:
                rec = json.loads(ln)
                kinds.add(rec["kind"])
                self.assertIn("ts", rec)
                if rec["kind"] == "safety":
                    # the record's own kind must survive beside the stream name
                    self.assertTrue(rec["decision_kind"])
            self.assertEqual(kinds, {"event", "safety"})
            self.assertEqual(eng.simulation()["event_write_failures"], 0)

    def test_an_unwritable_sink_is_counted_not_fatal(self):
        from tests.base import TOPOLOGY
        eng = Engine(TOPOLOGY, jsonl_path="/no/such/directory/railway.jsonl",
                     auto_dispatch=True)
        for _ in range(10):
            eng.tick()
        self.assertEqual(eng.clock.tick, 10)
        self.assertGreater(eng.simulation()["event_write_failures"], 0)


if __name__ == "__main__":
    unittest.main()
