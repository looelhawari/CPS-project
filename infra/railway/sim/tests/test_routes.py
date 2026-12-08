# infra/railway/sim/tests/test_routes.py (owner: WS1) — route reservation, locking, release.
#
# WHY these tests sit apart from test_interlocking.py:
# The invariant tests ask "would the interlocking allow this?". These ask "did the
# route machinery then DO the right thing?" — points claimed, sections reserved, the
# route walked from PENDING to LOCKED to ACTIVE to RELEASED, locks given back. A route
# that is refused correctly but locks a point anyway is still a broken railway.
import unittest

from tests.base import EngineCase
from railsim.model import PointLock, PointPosition, RouteState, SectionState


class TestRouteCandidates(EngineCase):
    def test_candidates_are_found_by_origin_and_destination(self):
        self.assertEqual(self.eng.routemgr.candidates("T_CEN_P1", "T_CST_1"), ["R_CP1_E"])
        self.assertEqual(self.eng.routemgr.candidates("T_NOPE", "T_CST_1"), [])

    def test_preview_explains_each_candidate_without_changing_anything(self):
        before = self.eng.state()
        rows = self.eng.routes_available("T_CEN_P1", "T_CST_1")
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["route"]["id"], "R_CP1_E")
        self.assertVerdictShape(rows[0]["verdict"])
        self.assertEqual(rows[0]["verdict"]["decision"], "APPROVED")
        self.assertEqual(rows[0]["conflicts"], self.eng.topo.conflicts_of("R_CP1_E"))
        self.assertEqual(self.eng.state(), before, "a preview must not move the railway")
        self.assertEqual(self.eng.safety_log(limit=50), [], "a preview is not a decision")

    def test_points_to_move_lists_only_the_points_not_already_right(self):
        self.assertEqual(self.eng.routemgr.points_to_move(self.eng.routes_map["R_CP1_E"]), [])
        self.assertEqual(
            self.eng.routemgr.points_to_move(self.eng.routes_map["R_CP2_E"]), ["PT_C1"]
        )


class TestRouteLocking(EngineCase):
    def test_a_route_whose_points_already_sit_right_locks_at_once(self):
        v = self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator")
        self.assertApproved(v)
        rt = self.eng.routes_map["R_CP1_E"]
        self.assertEqual(rt.state, RouteState.LOCKED)
        self.assertEqual(rt.train_id, "TR1001")
        self.assertEqual(self.eng.points_map["PT_C1"].lock, PointLock.LOCKED_BY_ROUTE)
        for sid in rt.sections:
            self.assertEqual(self.eng.sections_map[sid].reserved_by, rt.id)

    def test_a_route_that_needs_a_point_waits_pending_until_detection(self):
        self.assertApproved(self.eng.request_route("T_CEN_P2", "T_CST_1", actor="operator"))
        rt = self.eng.routes_map["R_CP2_E"]
        self.assertEqual(rt.state, RouteState.PENDING)
        pt = self.eng.points_map["PT_C1"]
        self.assertEqual(pt.claim_position, PointPosition.REVERSE)
        self.assertEqual(pt.locked_by, "R_CP2_E")
        self.ticks(1)
        self.assertEqual(pt.position, PointPosition.TRANSITIONING)
        self.assertEqual(rt.state, RouteState.PENDING)
        self.ticks(pt.transition_ticks + 1)
        self.assertEqual(rt.state, RouteState.LOCKED)
        self.assertEqual(pt.position, PointPosition.REVERSE)
        self.assertTrue(pt.detected)
        self.assertEqual(pt.lock, PointLock.LOCKED_BY_ROUTE)

    def test_reserved_sections_read_as_reserved_not_clear(self):
        self.assertApproved(self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"))
        self.ticks(1)
        self.assertEqual(self.eng.sections_map["T_VIA"].state, SectionState.RESERVED)

    def test_the_route_becomes_active_when_the_train_enters_it(self):
        self.assertApproved(self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"))
        rt = self.eng.routes_map["R_CP1_E"]
        for _ in range(200):
            self.eng.tick()
            if rt.state == RouteState.ACTIVE:
                break
        self.assertEqual(rt.state, RouteState.ACTIVE)
        self.assertIn("T_CEN_W", self.eng.trains_map["TR1001"].occupied)

    def test_a_route_already_held_cannot_be_requested_again(self):
        self.assertApproved(self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"))
        v = self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator")
        self.assertVerdictShape(v)
        self.assertEqual(v["decision"], "LOCKED", v["reasons"])
        self.assertEqual(self.eng.routes_map["R_CP1_E"].train_id, "TR1001")


class TestPointFailureDuringLocking(EngineCase):
    """A point that never reports detection must never produce a locked route."""

    def test_the_route_is_abandoned_and_the_failure_alarmed(self):
        self.eng.inject("POINT_FAILURE", "PT_N1")
        self.assertApproved(self.eng.request_route("T_NOR_2", "T_NTM_P2", actor="operator"))
        rt = self.eng.routes_map["R_NOR_NTP2"]
        self.assertEqual(rt.state, RouteState.PENDING)
        for _ in range(30):
            self.eng.tick()
            if rt.state == RouteState.RELEASED:
                break
        self.assertEqual(rt.state, RouteState.RELEASED, "a route must not wait for ever")
        self.assertNotEqual(self.eng.points_map["PT_N1"].lock, PointLock.LOCKED_BY_ROUTE)
        cats = [a["category"] for a in self.eng.alarms(status="ACTIVE")]
        self.assertIn("SWITCH_FAILURE", cats)
        rec = self.assertAudited("I7")
        self.assertEqual(rec["decision"], "REJECTED")
        for sid in rt.sections:
            self.assertIsNone(self.eng.sections_map[sid].reserved_by)


class TestProgressiveRelease(EngineCase):
    def test_each_section_releases_once_the_tail_is_clear_of_it(self):
        self.assertApproved(self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"))
        rt = self.eng.routes_map["R_CP1_E"]
        t = self.eng.trains_map["TR1001"]
        timeline = []
        for _ in range(400):
            self.eng.tick()
            for sid in rt.released_sections:
                if sid not in [r[1] for r in timeline]:
                    timeline.append((self.eng.clock.tick, sid))
                    self.assertNotIn(sid, t.occupied)
                    self.assertIsNone(self.eng.sections_map[sid].reserved_by)
            if rt.state == RouteState.RELEASED:
                break
        self.assertEqual([r[1] for r in timeline][:2], ["T_CEN_W", "T_VIA"])
        self.assertLess(timeline[0][0], timeline[1][0], "release order follows the train")

    def test_the_release_of_each_section_is_audited_under_i6(self):
        self.assertApproved(self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"))
        for _ in range(400):
            self.eng.tick()
            if self.eng.routes_map["R_CP1_E"].released_sections:
                break
        recs = [r for r in self.eng.safety_log(limit=500)
                if r["kind"] == "route.release_section"]
        self.assertTrue(recs)
        self.assertEqual(recs[0]["invariant"], "I6")
        self.assertEqual(recs[0]["decision"], "RELEASED")

    def test_a_point_is_unlocked_once_the_route_has_let_go_of_it(self):
        self.assertApproved(self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"))
        self.assertEqual(self.eng.points_map["PT_C1"].lock, PointLock.LOCKED_BY_ROUTE)
        for _ in range(400):
            self.eng.tick()
            if "T_CEN_W" in self.eng.routes_map["R_CP1_E"].released_sections:
                break
        pt = self.eng.points_map["PT_C1"]
        self.assertEqual(pt.lock, PointLock.UNLOCKED)
        self.assertIsNone(pt.locked_by)
        self.assertIsNone(pt.claim_position)

    def test_the_whole_route_releases_when_the_train_has_arrived(self):
        self.assertApproved(self.eng.request_route("T_CEN_P1", "T_CST_1", actor="operator"))
        rt = self.eng.routes_map["R_CP1_E"]
        for _ in range(400):
            self.eng.tick()
            if rt.state == RouteState.RELEASED:
                break
        self.assertEqual(rt.state, RouteState.RELEASED)
        self.assertIsNone(rt.train_id)
        self.assertIsNone(self.eng.trains_map["TR1001"].route_id)
        for sid in rt.sections:
            self.assertIsNone(self.eng.sections_map[sid].reserved_by)


if __name__ == "__main__":
    unittest.main()
