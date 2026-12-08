"""Deterministic protection elements — IEC 60255 / ANSI device numbers.

ARCHITECTURAL CONSTRAINT (from the directive's hard constraints, and the reason
this file exists as its own module):

    Electrical protection logic is NEVER replaced by, or made dependent on,
    cybersecurity logic. This module imports nothing from the security platform,
    accepts no commands from it, and would behave identically if the entire
    defense plane were deleted.

Everything here is a pure function of (measurements, settings, elapsed time).
There is no I/O, no clock call, no randomness and no global mutable state beyond
each element's own latched/integrating state. That makes the protection
behaviour fully reproducible and unit-testable, which is what lets us claim
independence rather than merely assert it.

Implemented elements
--------------------
* **50**  instantaneous / definite-time overcurrent
* **51**  inverse-time overcurrent (IDMT), IEC 60255-151 curve family
* **27**  undervoltage
* **59**  overvoltage

Honest scope
------------
These are *simulated* protection elements for a quasi-static model. They are not
protection-grade: there is no CT/VT transient model, no harmonic restraint, no
directional or differential element, and the tick resolution (default 500 ms) is
orders of magnitude coarser than a real relay's sub-cycle operation. Trip times
below roughly one tick cannot be resolved. This is stated in the reports and must
never be described as protection-grade or standards-validated.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum

# ---------------------------------------------------------------------------
# IEC 60255-151 inverse-time curve constants:  t = TMS * k / ((I/Is)^alpha - 1)
# ---------------------------------------------------------------------------
IDMT_CURVES: dict[str, tuple[float, float]] = {
    # name:            (k,     alpha)
    "IEC-SI": (0.14, 0.02),   # standard inverse
    "IEC-VI": (13.5, 1.0),    # very inverse
    "IEC-EI": (80.0, 2.0),    # extremely inverse
    "IEC-LTI": (120.0, 1.0),  # long-time inverse
}


class ElementState(str, Enum):
    IDLE = "idle"
    PICKUP = "pickup"
    TRIPPED = "tripped"


@dataclass
class ElementStatus:
    """Snapshot of one element. Pure data — safe to serialise."""

    name: str
    device: str            # "50" | "51" | "27" | "59"
    state: ElementState
    measured: float | None
    threshold: float
    # 0.0 .. 1.0 — how far through its operating characteristic the element is.
    progress: float
    # Predicted remaining time to trip at the present measurement, if picked up.
    time_to_trip_s: float | None
    reason: str = ""


# ---------------------------------------------------------------------------
# Base
# ---------------------------------------------------------------------------
@dataclass
class _Element:
    name: str
    enabled: bool = True
    # Latched: a protection trip stays asserted until deliberately reset, which
    # is a local engineering action, never an automatic or remote one.
    latched: bool = False
    state: ElementState = ElementState.IDLE
    _integral: float = 0.0
    _elapsed: float = 0.0
    _measured: float | None = None
    _reason: str = ""

    def reset(self) -> None:
        self.latched = False
        self.state = ElementState.IDLE
        self._integral = 0.0
        self._elapsed = 0.0
        self._reason = ""

    @property
    def tripped(self) -> bool:
        return self.latched


# ---------------------------------------------------------------------------
# ANSI 50 — definite-time / instantaneous overcurrent
# ---------------------------------------------------------------------------
@dataclass
class Overcurrent50(_Element):
    pickup_ka: float = 1.0
    delay_s: float = 0.0
    device: str = "50"

    def update(self, i_ka: float | None, dt: float) -> bool:
        """Advance by `dt` seconds. Returns True on the tick it trips."""
        self._measured = i_ka
        if not self.enabled or i_ka is None:
            self.state = ElementState.IDLE
            self._elapsed = 0.0
            return False
        if self.latched:
            self.state = ElementState.TRIPPED
            return False

        if i_ka >= self.pickup_ka:
            self._elapsed += dt
            self.state = ElementState.PICKUP
            if self._elapsed >= self.delay_s:
                self.latched = True
                self.state = ElementState.TRIPPED
                self._reason = (
                    f"50 instantaneous overcurrent: {i_ka:.3f} kA >= "
                    f"{self.pickup_ka:.3f} kA for {self._elapsed:.2f} s"
                )
                return True
        else:
            self._elapsed = 0.0
            self.state = ElementState.IDLE
        return False

    def status(self) -> ElementStatus:
        progress = 0.0
        ttt: float | None = None
        if self.state is ElementState.PICKUP and self.delay_s > 0:
            progress = min(1.0, self._elapsed / self.delay_s)
            ttt = max(0.0, self.delay_s - self._elapsed)
        elif self.state is ElementState.PICKUP:
            progress = 1.0
            ttt = 0.0
        elif self.latched:
            progress = 1.0
        return ElementStatus(
            self.name, self.device, self.state, self._measured, self.pickup_ka, progress, ttt,
            self._reason,
        )


# ---------------------------------------------------------------------------
# ANSI 51 — inverse-time overcurrent (IDMT)
# ---------------------------------------------------------------------------
@dataclass
class Overcurrent51(_Element):
    pickup_ka: float = 0.4
    tms: float = 0.2
    curve: str = "IEC-SI"
    # Below this multiple of pickup the integrated disc travel resets.
    reset_ratio: float = 0.95
    # Disc reset time when current falls away (electromechanical emulation).
    reset_s: float = 2.0
    device: str = "51"

    def operate_time(self, i_ka: float) -> float | None:
        """IEC 60255-151 operating time at a steady current, or None below pickup."""
        if i_ka <= self.pickup_ka:
            return None
        k, alpha = IDMT_CURVES.get(self.curve, IDMT_CURVES["IEC-SI"])
        m = i_ka / self.pickup_ka
        denom = (m**alpha) - 1.0
        if denom <= 1e-9:
            return None
        return self.tms * k / denom

    def update(self, i_ka: float | None, dt: float) -> bool:
        """Disc-integration model: accumulate dt / t_op(I).

        Integrating rather than latching a single computed delay is what makes
        the element behave correctly when the fault current varies during the
        fault, which it does in this model as breakers elsewhere operate.
        """
        self._measured = i_ka
        if not self.enabled or i_ka is None:
            self.state = ElementState.IDLE
            return False
        if self.latched:
            self.state = ElementState.TRIPPED
            return False

        t_op = self.operate_time(i_ka)
        if t_op is not None:
            self._integral += dt / t_op
            self.state = ElementState.PICKUP
            if self._integral >= 1.0:
                self.latched = True
                self.state = ElementState.TRIPPED
                self._reason = (
                    f"51 inverse-time overcurrent ({self.curve}, TMS={self.tms}): "
                    f"{i_ka:.3f} kA at {i_ka / self.pickup_ka:.2f}x pickup, "
                    f"characteristic time {t_op:.2f} s"
                )
                return True
        else:
            if i_ka < self.pickup_ka * self.reset_ratio and self._integral > 0.0:
                self._integral = max(0.0, self._integral - dt / max(self.reset_s, 1e-6))
            self.state = ElementState.PICKUP if self._integral > 0.0 else ElementState.IDLE
        return False

    def status(self) -> ElementStatus:
        ttt: float | None = None
        if self._measured is not None and not self.latched:
            t_op = self.operate_time(self._measured)
            if t_op is not None:
                ttt = max(0.0, (1.0 - self._integral) * t_op)
        return ElementStatus(
            self.name, self.device, self.state, self._measured, self.pickup_ka,
            min(1.0, self._integral), ttt, self._reason,
        )


# ---------------------------------------------------------------------------
# ANSI 27 / 59 — under / over voltage, definite time
# ---------------------------------------------------------------------------
@dataclass
class Voltage2759(_Element):
    threshold_pu: float = 0.8
    delay_s: float = 2.0
    over: bool = False  # False => 27 undervoltage, True => 59 overvoltage
    device: str = "27"

    def __post_init__(self) -> None:
        self.device = "59" if self.over else "27"

    def update(self, v_pu: float | None, dt: float) -> bool:
        self._measured = v_pu
        if not self.enabled or v_pu is None:
            self.state = ElementState.IDLE
            self._elapsed = 0.0
            return False
        if self.latched:
            self.state = ElementState.TRIPPED
            return False

        violated = v_pu > self.threshold_pu if self.over else v_pu < self.threshold_pu
        if violated:
            self._elapsed += dt
            self.state = ElementState.PICKUP
            if self._elapsed >= self.delay_s:
                self.latched = True
                self.state = ElementState.TRIPPED
                sign = ">" if self.over else "<"
                self._reason = (
                    f"{self.device} voltage: {v_pu:.3f} pu {sign} "
                    f"{self.threshold_pu:.3f} pu for {self._elapsed:.2f} s"
                )
                return True
        else:
            self._elapsed = 0.0
            self.state = ElementState.IDLE
        return False

    def status(self) -> ElementStatus:
        progress = min(1.0, self._elapsed / self.delay_s) if self.delay_s > 0 else 0.0
        ttt = max(0.0, self.delay_s - self._elapsed) if self.state is ElementState.PICKUP else None
        return ElementStatus(
            self.name, self.device, self.state, self._measured, self.threshold_pu,
            1.0 if self.latched else progress, ttt, self._reason,
        )


# ---------------------------------------------------------------------------
# A relay: a set of elements watching one breaker
# ---------------------------------------------------------------------------
@dataclass
class Relay:
    """One protection IED guarding one breaker.

    `in_service` models a relay being taken out of service by local engineering
    action. It is deliberately NOT remotely settable: `disable_protection` is in
    the Safety Guard's FORBIDDEN_ACTIONS, and this module exposes no path for it.
    """

    relay_id: str
    breaker: str
    feeder: str | None = None
    bus: str | None = None
    in_service: bool = True
    oc_inst: Overcurrent50 | None = None
    oc_idmt: Overcurrent51 | None = None
    uv: Voltage2759 | None = None
    ov: Voltage2759 | None = None

    @property
    def elements(self) -> list[_Element]:
        return [e for e in (self.oc_inst, self.oc_idmt, self.uv, self.ov) if e is not None]

    def update(self, i_ka: float | None, v_pu: float | None, dt: float) -> list[str]:
        """Advance all elements. Returns the reasons of elements that tripped now."""
        if not self.in_service:
            return []
        trips: list[str] = []
        for el, meas in (
            (self.oc_inst, i_ka),
            (self.oc_idmt, i_ka),
            (self.uv, v_pu),
            (self.ov, v_pu),
        ):
            if el is None:
                continue
            if el.update(meas, dt):  # type: ignore[arg-type]
                trips.append(el.status().reason)
        return trips

    @property
    def tripped(self) -> bool:
        return any(e.tripped for e in self.elements)

    def reset(self) -> None:
        for e in self.elements:
            e.reset()

    def status(self) -> dict:
        return {
            "relay_id": self.relay_id,
            "breaker": self.breaker,
            "feeder": self.feeder,
            "bus": self.bus,
            "in_service": self.in_service,
            "tripped": self.tripped,
            "elements": [
                {
                    "name": s.name,
                    "device": s.device,
                    "state": s.state.value,
                    "measured": s.measured,
                    "threshold": s.threshold,
                    "progress": round(s.progress, 4),
                    "time_to_trip_s": (None if s.time_to_trip_s is None else round(s.time_to_trip_s, 3)),
                    "reason": s.reason,
                }
                for s in (e.status() for e in self.elements)  # type: ignore[attr-defined]
            ],
        }


@dataclass
class ProtectionScheme:
    """The substation's relays, graded for coordination.

    Grading intent: a feeder fault is cleared by that feeder's relay. The
    transformer/incomer relay is slower (higher TMS, higher pickup) so it only
    operates if the feeder relay fails — classic backup grading. The numbers
    below are plausible engineering defaults for the 110/20 kV model, not
    settings from a real coordination study, and are labelled as such.
    """

    relays: dict[str, Relay] = field(default_factory=dict)

    def add(self, relay: Relay) -> None:
        self.relays[relay.relay_id] = relay

    def reset(self) -> None:
        for r in self.relays.values():
            r.reset()

    def status(self) -> dict:
        return {rid: r.status() for rid, r in self.relays.items()}


def build_default_scheme(feeders: dict[str, dict] | None = None) -> ProtectionScheme:
    """Build feeder relays plus a graded incomer relay.

    `feeders` maps feeder name -> {"breaker": str, "bus": str}. When omitted, a
    scheme matching the default 4-feeder substation model is produced.
    """
    if feeders is None:
        feeders = {
            f"F{i}": {"breaker": f"CB_F{i}", "bus": "BB_20"} for i in range(1, 5)
        }

    scheme = ProtectionScheme()
    for name, meta in feeders.items():
        scheme.add(
            Relay(
                relay_id=f"IED_{name}_PROT",
                breaker=meta["breaker"],
                feeder=name,
                bus=meta.get("bus", "BB_20"),
                # Feeder: fast. 50 picks up well above any load inrush; 51 grades
                # the rest of the fault range.
                oc_inst=Overcurrent50(name=f"{name}-50", pickup_ka=2.5, delay_s=0.05),
                oc_idmt=Overcurrent51(
                    name=f"{name}-51", pickup_ka=0.45, tms=0.10, curve="IEC-SI"
                ),
                uv=Voltage2759(name=f"{name}-27", threshold_pu=0.80, delay_s=3.0, over=False),
                ov=Voltage2759(name=f"{name}-59", threshold_pu=1.15, delay_s=2.0, over=True),
            )
        )

    # Transformer incomer: backup, deliberately slower and less sensitive so a
    # feeder fault is cleared by the feeder relay first.
    scheme.add(
        Relay(
            relay_id="IED_T1_PROT",
            breaker="CB_T1",
            feeder=None,
            bus="BB_20",
            oc_inst=Overcurrent50(name="T1-50", pickup_ka=6.0, delay_s=0.20),
            oc_idmt=Overcurrent51(name="T1-51", pickup_ka=0.90, tms=0.40, curve="IEC-SI"),
            uv=Voltage2759(name="T1-27", threshold_pu=0.70, delay_s=5.0, over=False),
            ov=Voltage2759(name="T1-59", threshold_pu=1.20, delay_s=3.0, over=True),
        )
    )
    return scheme
