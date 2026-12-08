# infra/railway/sim/tests/test_topology.py (owner: WS1) — the frozen topology contract.
#
# WHY the conflicting-pair COUNT is asserted and not just the rule:
# The interlocking's whole I2 answer is derived from network.json. If an edit to the
# topology quietly removed a shared section, every one of these tests would still
# pass while the interlocking silently started allowing a conflicting movement. The
# number 31 is a fingerprint of the current layout: change the layout and this test
# fails, which is the point — someone then has to say why the new number is right.
import unittest

from tests.base import TOPOLOGY, raw_topology, topology
from railsim.topology import Topology, TopologyError


class TestReferentialIntegrity(unittest.TestCase):
    def setUp(self):
        self.t = topology()

    def test_loads_without_errors(self):
        self.assertEqual(self.t.errors, [])
        self.assertEqual(len(self.t.sections), 16)
        self.assertEqual(len(self.t.routes), 16)
        self.assertEqual(len(self.t.signals), 13)
        self.assertEqual(len(self.t.points), 4)
        self.assertEqual(len(self.t.trains), 6)
        self.assertEqual(len(self.t.zones), 4)
        self.assertEqual(len(self.t.stations), 3)

    def test_every_section_belongs_to_exactly_one_zone(self):
        owners = {sid: [] for sid in self.t.sections}
        for z in self.t.zones.values():
            for sid in z.sections:
                owners[sid].append(z.id)
        for sid, zs in owners.items():
            self.assertEqual(len(zs), 1, f"{sid} is claimed by {zs}")
            self.assertEqual(self.t.sections[sid].zone, zs[0])

    def test_every_asset_reference_resolves(self):
        for s in self.t.sections.values():
            self.assertIn(s.from_node, self.t.nodes)
            self.assertIn(s.to_node, self.t.nodes)
        for rt in self.t.routes.values():
            self.assertIn(rt.origin, self.t.sections)
            self.assertIn(rt.destination, self.t.sections)
            for sid in rt.sections:
                self.assertIn(sid, self.t.sections)
            for pid in rt.points:
                self.assertIn(pid, self.t.points)
            for gid in rt.signals:
                self.assertIn(gid, self.t.signals)
        for g in self.t.signals.values():
            self.assertIn(g.guards_section, self.t.sections)
            self.assertIn(g.from_section, self.t.sections)
        for p in self.t.points.values():
            for sid in [p.common, p.normal_to, p.reverse_to] + list(p.protects):
                self.assertIn(sid, self.t.sections)
        for st in self.t.stations.values():
            for pf in st.platforms:
                self.assertIn(pf.section, self.t.sections)
        for tr in self.t.trains.values():
            self.assertIn(tr.start_section, self.t.sections)
            self.assertIn(tr.destination, self.t.stations)

    def test_a_dangling_reference_is_rejected_loudly(self):
        raw = raw_topology()
        raw["routes"][0]["sections"].append("T_DOES_NOT_EXIST")
        raw["zones"][0]["sections"].remove("T_CEN_W")
        with self.assertRaises(TopologyError) as ctx:
            Topology(raw)
        msg = str(ctx.exception)
        self.assertIn("T_DOES_NOT_EXIST", msg)
        self.assertIn("T_CEN_W", msg)

    def test_platform_sections_point_back_at_their_platform(self):
        for st in self.t.stations.values():
            for pf in st.platforms:
                self.assertEqual(self.t.sections[pf.section].platform, pf.id)


class TestGraph(unittest.TestCase):
    def setUp(self):
        self.t = topology()

    def test_point_legs_are_not_adjacent_to_each_other(self):
        # A train cannot run from Junction platform 1 to platform 2: the switch
        # connects the throat to ONE leg at a time.
        self.assertNotIn("T_IJN_P2", self.t.adjacency["T_IJN_P1"])
        self.assertIn("T_IJN_E", self.t.adjacency["T_IJN_P1"])
        self.assertIn("T_IJN_E", self.t.adjacency["T_IJN_P2"])
        self.assertNotIn("T_CEN_P2", self.t.adjacency["T_CEN_P1"])
        self.assertNotIn("T_IJN_SID", self.t.adjacency["T_IJN_N"])

    def test_plain_line_is_adjacent(self):
        self.assertEqual(self.t.adjacency["T_VIA"], ["T_CEN_W", "T_CST_1"])
        self.assertEqual(self.t.onward_sections("T_CST_1", "N_CST_M"), ["T_CST_2"])

    def test_hops_are_symmetric_and_finite(self):
        for a in self.t.sections:
            for b in self.t.sections:
                self.assertEqual(self.t.hops(a, b), self.t.hops(b, a), f"{a}->{b}")
                self.assertIsNotNone(self.t.hops(a, b))

    def test_geometry_interpolation_stays_on_the_section(self):
        xy = self.t.point_on_section("T_VIA", 0.0, "N_VIA_W")
        self.assertEqual(xy, [420.0, 240.0])
        xy = self.t.point_on_section("T_VIA", 1.0, "N_VIA_W")
        self.assertEqual(xy, [640.0, 240.0])
        xy = self.t.point_on_section("T_VIA", 0.0, "N_VIA_E")
        self.assertEqual(xy, [640.0, 240.0])


class TestRouteConflicts(unittest.TestCase):
    def setUp(self):
        self.t = topology()

    def test_31_conflicting_pairs_out_of_120(self):
        self.assertEqual(self.t.route_pair_count(), 120)
        self.assertEqual(len(self.t.conflicting_pairs()), 31)

    def test_conflict_is_shared_section_or_opposing_point(self):
        r = self.t.routes
        # shared exclusive section AND opposing point
        self.assertTrue(self.t.routes_conflict(r["R_CP1_E"], r["R_CST_CP2"]))
        self.assertEqual(
            self.t.shared_exclusive_sections(r["R_CP1_E"], r["R_CST_CP2"]),
            ["T_CEN_W", "T_VIA"],
        )
        self.assertEqual(self.t.opposing_points(r["R_CP1_E"], r["R_CST_CP2"]), ["PT_C1"])
        # two routes out of the same platform share their whole path: a conflict by
        # section as well as by point
        self.assertEqual(
            self.t.shared_exclusive_sections(r["R_CP1_E"], r["R_CP2_E"]),
            ["T_CEN_W", "T_CST_1", "T_VIA"],
        )
        self.assertTrue(self.t.routes_conflict(r["R_CP1_E"], r["R_CP2_E"]))
        # opposing point only, NO shared section: the Junction siding against the
        # northern line. Nothing overlaps, but PT_I2 cannot be NORMAL and REVERSE at
        # once, so locking both would be locking a contradiction.
        self.assertEqual(
            self.t.shared_exclusive_sections(r["R_IJP1_NOR"], r["R_IJP1_SID"]), []
        )
        self.assertEqual(
            self.t.opposing_points(r["R_IJP1_NOR"], r["R_IJP1_SID"]), ["PT_I2"]
        )
        self.assertTrue(self.t.routes_conflict(r["R_IJP1_NOR"], r["R_IJP1_SID"]))
        # same point, same position, no shared section: not a conflict
        self.assertFalse(self.t.routes_conflict(r["R_CST_IJP1"], r["R_IJP1_NOR"]))

    def test_conflicts_are_symmetric(self):
        for rid in self.t.routes:
            for other in self.t.conflicts_of(rid):
                self.assertIn(rid, self.t.conflicts_of(other))
                self.assertNotEqual(rid, other)


if __name__ == "__main__":
    unittest.main()
