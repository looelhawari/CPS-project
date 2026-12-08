"""Safety Guard unit tests.

`app.safety` imports nothing outside the standard library, so these run without
Docker, without Postgres and without the backend's dependencies:

    cd powershield/platform/backend && python -m unittest discover -s tests -v

These tests are the executable form of the system's safety argument. If one of
them fails, the architectural promise in the Phase 1 proposal no longer holds.
"""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import safety  # noqa: E402
from app.safety import SafetyViolation, TargetFacts, classify, require_clearance  # noqa: E402

IT_HOST = TargetFacts(known=True, asset_id="corp-ws1", zone="A", safety_class="it", ip="10.10.1.20")
DMZ_HOST = TargetFacts(
    known=True, asset_id="jumphost", zone="B", safety_class="security", ip="10.10.2.10"
)
RELAY = TargetFacts(
    known=True, asset_id="IED_F1_PROT", zone="E", safety_class="protection", ip="10.10.5.11"
)
BREAKER = TargetFacts(known=True, asset_id="CB_F1", zone="E", safety_class="process")


class TestForbidden(unittest.TestCase):
    """No path, for anyone, ever, to operating the power system."""

    def test_every_forbidden_action_is_denied(self):
        for action in sorted(safety.FORBIDDEN_ACTIONS):
            with self.subTest(action=action):
                v = classify(action, {}, IT_HOST)
                self.assertEqual(v.verdict, "deny", action)
                self.assertEqual(v.tier, 0)

    def test_forbidden_cannot_be_unlocked_by_approval(self):
        v = classify("open_breaker", {"asset_id": "CB_F1"}, BREAKER)
        self.assertEqual(v.verdict, "deny")
        with self.assertRaises(SafetyViolation):
            require_clearance(v, approved=True)

    def test_breaker_operation_denied_even_with_innocuous_target(self):
        v = classify("trip_breaker", {}, TargetFacts())
        self.assertEqual(v.verdict, "deny")

    def test_case_and_whitespace_do_not_evade(self):
        for variant in ("  OPEN_BREAKER ", "Open_Breaker", "OPERATE_BREAKER"):
            with self.subTest(variant=variant):
                self.assertEqual(classify(variant, {}, IT_HOST).verdict, "deny")


class TestDenyByDefault(unittest.TestCase):
    def test_unknown_action_is_denied(self):
        v = classify("rm_minus_rf_the_substation", {}, IT_HOST)
        self.assertEqual(v.verdict, "deny")
        self.assertIn("not in the policy table", " ".join(v.reasons))

    def test_empty_action_is_denied(self):
        self.assertEqual(classify("", {}, IT_HOST).verdict, "deny")
        self.assertEqual(classify(None, {}, IT_HOST).verdict, "deny")  # type: ignore[arg-type]


class TestTiers(unittest.TestCase):
    def test_tier1_on_it_target_is_automatic(self):
        v = classify("terminate_session", {"asset_id": "corp-ws1"}, IT_HOST)
        self.assertEqual(v.verdict, "allow")
        self.assertEqual(v.tier, 1)

    def test_tier2_on_it_target_is_automatic(self):
        v = classify("block_source_ip", {"asset_id": "corp-ws1", "ip": "10.10.1.20"}, IT_HOST)
        self.assertEqual(v.verdict, "allow")
        self.assertEqual(v.tier, 2)

    def test_tier3_action_always_needs_approval(self):
        v = classify("isolate_zone", {"asset_id": "jumphost"}, DMZ_HOST)
        self.assertEqual(v.verdict, "require_approval")
        self.assertEqual(v.tier, 3)


class TestTargetEscalation(unittest.TestCase):
    """An attacker who can forge a request still cannot reach the process."""

    def test_tier1_escalates_on_protection_asset(self):
        v = classify("terminate_session", {"asset_id": "IED_F1_PROT"}, RELAY)
        self.assertEqual(v.verdict, "require_approval")
        self.assertEqual(v.tier, 3)
        self.assertIn("safety_class=protection", " ".join(v.reasons))

    def test_tier2_escalates_on_process_network_ip(self):
        v = classify("block_source_ip", {"ip": "10.10.5.77"}, TargetFacts(known=True))
        self.assertEqual(v.tier, 3)
        self.assertEqual(v.verdict, "require_approval")

    def test_escalates_on_ot_network_ip(self):
        v = classify("quarantine_host", {"ip": "10.10.3.10"}, TargetFacts(known=True))
        self.assertEqual(v.tier, 3)

    def test_escalates_on_iec61850_handle(self):
        v = classify(
            "increase_logging",
            {"asset_id": "corp-ws1", "logical_node": "CSWI1", "data_object": "Pos"},
            IT_HOST,
        )
        self.assertEqual(v.tier, 3)
        self.assertIn("IEC 61850", " ".join(v.reasons))

    def test_escalates_on_breaker_naming_convention(self):
        v = classify("increase_logging", {"asset_id": "CB_F2"}, TargetFacts(known=True))
        self.assertEqual(v.tier, 3)

    def test_escalates_on_sensitive_protocol(self):
        v = classify("block_source_ip", {"ip": "10.10.1.5", "protocol": "GOOSE"}, IT_HOST)
        self.assertEqual(v.tier, 3)

    def test_escalates_on_modbus_legacy_ied(self):
        v = classify("block_source_ip", {"ip": "10.10.1.5", "protocol": "modbus"}, IT_HOST)
        self.assertEqual(v.tier, 3)


class TestObservationalExemption(unittest.TestCase):
    """Automatic response must still work when the target is the process.

    Without this exemption, a process-manipulation attack could not even raise
    an operator alarm until a human approved the alarm — which defeats the
    purpose of automatic response precisely in the worst case.
    """

    OBSERVATIONAL = ("notify_operator", "snapshot_evidence", "tag_asset")

    def test_observational_actions_are_automatic_on_a_protection_asset(self):
        for action in self.OBSERVATIONAL:
            with self.subTest(action=action):
                v = classify(action, {"asset_id": "IED_F1_PROT"}, RELAY)
                self.assertEqual(v.verdict, "allow", v.reasons)
                self.assertEqual(v.tier, 1)
                self.assertIn("observational", " ".join(v.reasons))

    def test_observational_actions_are_automatic_on_a_breaker(self):
        for action in self.OBSERVATIONAL:
            with self.subTest(action=action):
                v = classify(action, {"asset_id": "CB_F1"}, BREAKER)
                self.assertEqual(v.verdict, "allow", v.reasons)

    def test_device_touching_actions_still_escalate_on_a_relay(self):
        # These load or reconfigure the device, so the exemption must not apply.
        for action in ("increase_logging", "capture_pcap"):
            with self.subTest(action=action):
                v = classify(action, {"asset_id": "IED_F1_PROT"}, RELAY)
                self.assertEqual(v.verdict, "require_approval", v.reasons)
                self.assertEqual(v.tier, 3)

    def test_exemption_never_overrides_the_forbidden_list(self):
        # Even if someone mislabels a forbidden action as observational later,
        # the forbidden check runs first.
        v = classify("operate_breaker", {"asset_id": "CB_F1"}, BREAKER)
        self.assertEqual(v.verdict, "deny")


class TestFailClosed(unittest.TestCase):
    def test_unresolved_target_escalates_above_tier1(self):
        v = classify("block_source_ip", {"ip": "192.0.2.9"}, TargetFacts(known=False))
        self.assertEqual(v.verdict, "require_approval")
        self.assertIn("could not be resolved", " ".join(v.reasons))

    def test_unparseable_ip_is_treated_as_sensitive(self):
        v = classify("block_source_ip", {"ip": "not-an-ip"}, TargetFacts(known=True))
        self.assertEqual(v.tier, 3)

    def test_malformed_target_never_raises(self):
        for bad in (None, {"ip": None}, {"asset_id": 12345}, {"protocol": object()}):
            with self.subTest(bad=bad):
                v = classify("terminate_session", bad, IT_HOST)  # type: ignore[arg-type]
                self.assertIn(v.verdict, {"allow", "require_approval", "deny"})

    def test_require_clearance_refuses_without_approval(self):
        v = classify("isolate_zone", {"asset_id": "jumphost"}, DMZ_HOST)
        with self.assertRaises(SafetyViolation):
            require_clearance(v)
        require_clearance(v, approved=True)  # must not raise


class TestPolicyIntegrity(unittest.TestCase):
    """Guards against a future edit quietly weakening the policy."""

    def test_no_action_is_both_forbidden_and_permitted(self):
        overlap = safety.FORBIDDEN_ACTIONS & set(safety.ACTION_POLICY)
        self.assertEqual(overlap, set(), f"actions in both tables: {overlap}")

    def test_no_tier1_action_touches_the_process_plane(self):
        for name, p in safety.ACTION_POLICY.items():
            if p.tier == 1:
                with self.subTest(action=name):
                    self.assertTrue(p.cyber_only, f"{name} is tier 1 but not cyber-only")
                    self.assertTrue(p.reversible, f"{name} is tier 1 but not reversible")

    def test_breaker_and_protection_keywords_are_not_in_the_policy_table(self):
        banned = ("breaker", "protection", "goose", "sampled_value", "tap", "relay_group")
        for name in safety.ACTION_POLICY:
            for word in banned:
                if word in name:
                    # Only tier 3 may even mention these, and never 'operate'.
                    self.assertEqual(
                        safety.ACTION_POLICY[name].tier,
                        3,
                        f"{name} mentions '{word}' but is not tier 3",
                    )

    def test_observational_actions_are_reversible_and_cyber_only(self):
        for name, p in safety.ACTION_POLICY.items():
            if p.observational:
                with self.subTest(action=name):
                    self.assertEqual(p.tier, 1, f"{name} is observational but not tier 1")
                    self.assertTrue(p.reversible, f"{name} is observational but not reversible")
                    self.assertTrue(p.cyber_only, f"{name} is observational but not cyber-only")

    def test_no_device_touching_action_is_marked_observational(self):
        # A deny-list of words that imply reaching the device itself.
        for name, p in safety.ACTION_POLICY.items():
            if p.observational:
                for word in ("block", "isolate", "disable", "quarantine", "logging",
                             "pcap", "force", "revoke", "terminate"):
                    with self.subTest(action=name, word=word):
                        self.assertNotIn(
                            word, name, f"{name} is marked observational but implies '{word}'"
                        )

    def test_policy_version_is_set(self):
        self.assertRegex(safety.POLICY_VERSION, r"^\d+\.\d+\.\d+$")


if __name__ == "__main__":
    unittest.main(verbosity=2)
