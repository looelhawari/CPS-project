"""Protection-element unit tests.

Pure stdlib — no Docker, no pandapower, no network:

    cd powershield/sim/protection && python -m unittest discover -s tests -v

These tests pin the two properties we actually claim about the protection
module: (1) the IEC 60255-151 inverse-time characteristic is computed correctly,
and (2) the scheme is graded, so a feeder fault is cleared by the feeder relay
and not by the incomer. They also pin the independence property: the relays
operate with no reference to anything in the security platform.
"""

from __future__ import annotations

import math
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from relays import (  # noqa: E402
    IDMT_CURVES,
    ElementState,
    Overcurrent50,
    Overcurrent51,
    Voltage2759,
    build_default_scheme,
)

DT = 0.01  # fine tick for test resolution


def _iec_time(curve: str, i_ka: float, pickup: float, tms: float) -> float:
    """Reference implementation of t = TMS * k / ((I/Is)^alpha - 1)."""
    k, alpha = IDMT_CURVES[curve]
    m = i_ka / pickup
    return tms * k / ((m**alpha) - 1.0)


def _time_to_trip(element, measurement: float, dt: float = DT, limit_s: float = 120.0) -> float | None:
    """Step the element until it trips; return the elapsed simulated time."""
    t = 0.0
    while t < limit_s:
        t += dt
        if element.update(measurement, dt):
            return t
    return None


class TestIDMTCurveMath(unittest.TestCase):
    def test_operate_time_matches_iec_formula(self):
        for curve in IDMT_CURVES:
            for mult in (1.5, 2.0, 5.0, 10.0, 20.0):
                with self.subTest(curve=curve, multiple=mult):
                    el = Overcurrent51(name="t", pickup_ka=0.5, tms=0.2, curve=curve)
                    i = 0.5 * mult
                    self.assertAlmostEqual(
                        el.operate_time(i), _iec_time(curve, i, 0.5, 0.2), places=9
                    )

    def test_standard_inverse_known_value(self):
        # IEC-SI, Is = 0.45 kA, TMS = 0.10, I = 2.0 kA  ->  m = 4.4444
        el = Overcurrent51(name="t", pickup_ka=0.45, tms=0.10, curve="IEC-SI")
        m = 2.0 / 0.45
        expected = 0.10 * 0.14 / ((m**0.02) - 1.0)
        self.assertAlmostEqual(el.operate_time(2.0), expected, places=9)
        # Sanity: standard inverse at ~4.4x pickup with TMS 0.1 is a fraction of a second.
        self.assertTrue(0.2 < expected < 1.0, expected)

    def test_no_operate_below_pickup(self):
        el = Overcurrent51(name="t", pickup_ka=0.5, tms=0.2)
        self.assertIsNone(el.operate_time(0.5))
        self.assertIsNone(el.operate_time(0.1))

    def test_higher_current_trips_sooner(self):
        el = Overcurrent51(name="t", pickup_ka=0.5, tms=0.2, curve="IEC-SI")
        times = [el.operate_time(0.5 * m) for m in (1.5, 3.0, 10.0, 30.0)]
        self.assertEqual(times, sorted(times, reverse=True))

    def test_disc_integration_reaches_the_characteristic_time(self):
        el = Overcurrent51(name="t", pickup_ka=0.45, tms=0.10, curve="IEC-SI")
        expected = el.operate_time(2.0)
        actual = _time_to_trip(el, 2.0)
        self.assertIsNotNone(actual)
        # Integration converges to t_op within one tick.
        self.assertLess(abs(actual - expected), DT * 1.5, f"{actual} vs {expected}")


class TestLatchingAndReset(unittest.TestCase):
    def test_trip_is_latched_until_reset(self):
        el = Overcurrent50(name="t", pickup_ka=1.0, delay_s=0.0)
        self.assertTrue(el.update(2.0, DT))
        self.assertTrue(el.tripped)
        # Current goes away; the trip must stay asserted.
        for _ in range(100):
            el.update(0.0, DT)
        self.assertTrue(el.tripped)
        self.assertIs(el.state, ElementState.TRIPPED)
        el.reset()
        self.assertFalse(el.tripped)
        self.assertIs(el.state, ElementState.IDLE)

    def test_trip_fires_exactly_once(self):
        el = Overcurrent50(name="t", pickup_ka=1.0, delay_s=0.0)
        fires = sum(1 for _ in range(50) if el.update(2.0, DT))
        self.assertEqual(fires, 1)

    def test_disc_resets_when_current_falls_away(self):
        el = Overcurrent51(name="t", pickup_ka=0.5, tms=1.0, curve="IEC-VI", reset_s=1.0)
        for _ in range(20):
            el.update(0.75, DT)  # picked up, integrating slowly
        partial = el._integral
        self.assertGreater(partial, 0.0)
        for _ in range(300):
            el.update(0.0, DT)  # well below pickup for 3 s
        self.assertEqual(el._integral, 0.0)

    def test_definite_time_delay_is_honoured(self):
        el = Overcurrent50(name="t", pickup_ka=1.0, delay_s=0.25)
        t = _time_to_trip(el, 5.0)
        self.assertIsNotNone(t)
        self.assertLess(abs(t - 0.25), DT * 1.5)


class TestVoltageElements(unittest.TestCase):
    def test_undervoltage_trips_after_delay(self):
        el = Voltage2759(name="t", threshold_pu=0.8, delay_s=1.0, over=False)
        self.assertEqual(el.device, "27")
        t = _time_to_trip(el, 0.5)
        self.assertLess(abs(t - 1.0), DT * 1.5)

    def test_undervoltage_does_not_trip_at_nominal(self):
        el = Voltage2759(name="t", threshold_pu=0.8, delay_s=1.0, over=False)
        self.assertIsNone(_time_to_trip(el, 1.0, limit_s=10.0))

    def test_overvoltage_trips_and_is_device_59(self):
        el = Voltage2759(name="t", threshold_pu=1.15, delay_s=0.5, over=True)
        self.assertEqual(el.device, "59")
        self.assertIsNotNone(_time_to_trip(el, 1.25))
        el2 = Voltage2759(name="t", threshold_pu=1.15, delay_s=0.5, over=True)
        self.assertIsNone(_time_to_trip(el2, 1.0, limit_s=5.0))

    def test_dip_shorter_than_delay_does_not_trip(self):
        el = Voltage2759(name="t", threshold_pu=0.8, delay_s=1.0, over=False)
        for _ in range(50):  # 0.5 s dip
            self.assertFalse(el.update(0.6, DT))
        for _ in range(200):  # recovered
            self.assertFalse(el.update(1.0, DT))
        self.assertFalse(el.tripped)


class TestCoordination(unittest.TestCase):
    """The grading claim: feeder clears its own fault, incomer backs it up."""

    def test_feeder_relay_is_faster_than_incomer_for_a_feeder_fault(self):
        scheme = build_default_scheme()
        feeder = scheme.relays["IED_F1_PROT"]
        incomer = scheme.relays["IED_T1_PROT"]
        fault_ka = 1.8  # a feeder fault seen by both relays

        t_feeder = _time_to_trip(feeder.oc_idmt, fault_ka)
        t_incomer = _time_to_trip(incomer.oc_idmt, fault_ka)
        self.assertIsNotNone(t_feeder)
        self.assertIsNotNone(t_incomer)
        self.assertLess(
            t_feeder, t_incomer, f"feeder {t_feeder}s must clear before incomer {t_incomer}s"
        )
        # A usable grading margin, not a photo finish.
        self.assertGreater(t_incomer - t_feeder, 0.2)

    def test_nominal_load_does_not_trip_anything(self):
        scheme = build_default_scheme()
        for _ in range(1000):  # 10 s at nominal
            for relay in scheme.relays.values():
                relay.update(i_ka=0.13, v_pu=1.01, dt=DT)
        self.assertEqual([r for r in scheme.relays.values() if r.tripped], [])

    def test_feeder_fault_trips_the_feeder_relay(self):
        scheme = build_default_scheme()
        f1 = scheme.relays["IED_F1_PROT"]
        tripped_at = None
        for step in range(2000):
            trips = f1.update(i_ka=2.0, v_pu=0.75, dt=DT)
            if trips and tripped_at is None:
                tripped_at = (step + 1) * DT
                break
        self.assertIsNotNone(tripped_at)
        self.assertTrue(f1.tripped)
        # Overcurrent must be the operating element, not the 3 s undervoltage.
        self.assertLess(tripped_at, 1.0)

    def test_out_of_service_relay_never_trips(self):
        scheme = build_default_scheme()
        f1 = scheme.relays["IED_F1_PROT"]
        f1.in_service = False
        for _ in range(2000):
            self.assertEqual(f1.update(i_ka=10.0, v_pu=0.1, dt=DT), [])
        self.assertFalse(f1.tripped)

    def test_scheme_reset_clears_every_relay(self):
        scheme = build_default_scheme()
        for _ in range(500):
            for r in scheme.relays.values():
                r.update(i_ka=10.0, v_pu=0.2, dt=DT)
        self.assertTrue(any(r.tripped for r in scheme.relays.values()))
        scheme.reset()
        self.assertFalse(any(r.tripped for r in scheme.relays.values()))


class TestIndependence(unittest.TestCase):
    """The hard constraint, checked mechanically."""

    def test_relays_module_imports_nothing_security_related(self):
        import relays

        with open(relays.__file__, encoding="utf-8") as fh:
            src = fh.read()
        for forbidden in ("import requests", "import httpx", "from app", "import app"):
            self.assertNotIn(forbidden, src, f"relays.py must not contain '{forbidden}'")

    def test_status_is_json_serialisable(self):
        import json

        scheme = build_default_scheme()
        for r in scheme.relays.values():
            r.update(i_ka=0.5, v_pu=0.99, dt=DT)
        json.dumps(scheme.status())  # must not raise

    def test_no_nan_leaks_into_status(self):
        scheme = build_default_scheme()
        for r in scheme.relays.values():
            r.update(i_ka=None, v_pu=None, dt=DT)
        for rid, st in scheme.status().items():
            for el in st["elements"]:
                for key in ("progress", "time_to_trip_s"):
                    v = el[key]
                    if v is not None:
                        self.assertFalse(math.isnan(v), f"{rid}.{el['name']}.{key} is NaN")


if __name__ == "__main__":
    unittest.main(verbosity=2)
