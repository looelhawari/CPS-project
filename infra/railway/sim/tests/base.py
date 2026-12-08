# infra/railway/sim/tests/base.py (owner: WS1) — shared fixtures for the engine tests.
#
# WHY auto_dispatch is OFF by default here:
# The engine ships with its own signaller so the OCC has a live railway to show. A
# test that asserts "this route is refused by I2" must be the only thing touching the
# railway, or the dispatcher will have set a different route underneath it and the
# test will be measuring the wrong tick. Determinism is tested separately, WITH the
# dispatcher on, because that is the configuration the service runs in.
import json
import os
import sys
import unittest
from pathlib import Path

SIM_DIR = Path(__file__).resolve().parents[1]
if str(SIM_DIR) not in sys.path:
    sys.path.insert(0, str(SIM_DIR))

TOPOLOGY = str(SIM_DIR.parent / "topology" / "network.json")

from railsim.engine import Engine  # noqa: E402  (after the sys.path fix)
from railsim.topology import load_topology  # noqa: E402


def engine(auto_dispatch: bool = False, **kw) -> Engine:
    return Engine(TOPOLOGY, auto_dispatch=auto_dispatch, **kw)


def topology():
    return load_topology(TOPOLOGY)


def raw_topology() -> dict:
    with open(TOPOLOGY, "r", encoding="utf-8") as fh:
        return json.load(fh)


def by_id(items, key="id"):
    return {i[key]: i for i in items}


class EngineCase(unittest.TestCase):
    """Base case with a stopped railway and the usual assertions."""

    auto_dispatch = False

    def setUp(self):
        self.eng = engine(auto_dispatch=self.auto_dispatch)

    def ticks(self, n):
        for _ in range(n):
            self.eng.tick()

    def assertVerdictShape(self, v):
        self.assertEqual(
            sorted(v), ["checked", "decision", "invariant", "reasons", "request_id", "ts"],
            "a verdict must match contract section 5 exactly",
        )
        self.assertIn(v["decision"],
                      ("APPROVED", "REJECTED", "PENDING", "LOCKED", "RELEASED"))
        self.assertIsInstance(v["reasons"], list)
        self.assertTrue(v["reasons"], "a verdict must always carry a reason")
        self.assertIsInstance(v["checked"], list)
        self.assertRegex(v["ts"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
        self.assertRegex(v["request_id"], r"^rq-")

    def assertRejected(self, v, invariant):
        self.assertVerdictShape(v)
        self.assertEqual(v["decision"], "REJECTED", v["reasons"])
        self.assertEqual(v["invariant"], invariant, v["reasons"])
        self.assertIn(invariant, v["checked"])

    def assertApproved(self, v):
        self.assertVerdictShape(v)
        self.assertEqual(v["decision"], "APPROVED", v["reasons"])
        self.assertIsNone(v["invariant"])

    def assertAudited(self, invariant, kind=None):
        """Every decision must reach the safety log — I9 requires it for refusals."""
        recs = [r for r in self.eng.safety_log(limit=500) if r["invariant"] == invariant]
        if kind:
            recs = [r for r in recs if r["kind"] == kind]
        self.assertTrue(recs, f"no safety-log entry for {invariant} ({kind})")
        return recs[-1]
