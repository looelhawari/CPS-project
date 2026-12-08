# infra/railway/sim/railsim/alarms.py (owner: WS1) — operational alarm manager.
#
# WHY alarms de-duplicate on (category, asset):
# A failed track circuit is one fault, not one fault per tick. Without collapsing
# repeats, a single stuck sensor would push 120 alarms a minute into the OCC alarm
# page and bury everything else — which is how real control rooms get trained to
# ignore the alarm list. One alarm is raised, and it stays ACTIVE until the cause
# goes away.
#
# WHY acknowledging never clears:
# Contract section 6 is explicit: POST /alarms/{id}/ack "acknowledges only; never
# clears the cause". An alarm leaves ACTIVE/ACKNOWLEDGED only when the engine
# observes that the underlying condition has gone. An operator cannot make a fault
# disappear by clicking at it, and the tests rely on that.
#
# WHY ids are a counter and not a timestamp or uuid:
# Determinism. uuid4() and the wall clock are both forbidden in the core model, and
# "AL-0007" is also what an operator can read out loud over the phone.
from __future__ import annotations

from collections import deque
from typing import Any, Deque, Dict, List, Optional, Tuple

from .events import EventLog, SimClock
from .model import Alarm, AlarmCategory, AlarmSeverity, AlarmStatus

# Default severity per category, so an injected fault cannot be filed as trivial by
# accident. Overridable per call where a specific case is worse than the default.
DEFAULT_SEVERITY: Dict[str, str] = {
    AlarmCategory.SIGNAL_FAILURE: AlarmSeverity.HIGH,
    AlarmCategory.TRACK_OCCUPANCY_FAULT: AlarmSeverity.HIGH,
    AlarmCategory.SWITCH_FAILURE: AlarmSeverity.HIGH,
    AlarmCategory.COMMUNICATION_LOSS: AlarmSeverity.CRITICAL,
    AlarmCategory.ROUTE_CONFLICT: AlarmSeverity.MEDIUM,
    AlarmCategory.SENSOR_FAILURE: AlarmSeverity.HIGH,
    AlarmCategory.INTERLOCKING_REJECTION: AlarmSeverity.LOW,
    AlarmCategory.TRAIN_DELAY: AlarmSeverity.LOW,
    AlarmCategory.SIMULATOR_FAULT: AlarmSeverity.MEDIUM,
}

LIVE = (AlarmStatus.ACTIVE, AlarmStatus.ACKNOWLEDGED)


class AlarmManager:
    def __init__(self, clock: SimClock, events: EventLog, maxlen: int = 500) -> None:
        self.clock = clock
        self.events = events
        self.buf: Deque[Alarm] = deque(maxlen=maxlen)
        self.by_id: Dict[str, Alarm] = {}
        self.seq = 0
        self.publisher = None  # set by the engine so alarms reach SSE subscribers

    # --- raising / clearing ---------------------------------------------------

    def find_live(self, category: str, asset: str) -> Optional[Alarm]:
        for a in reversed(self.buf):
            if a.category == category and a.asset == asset and a.status in LIVE:
                return a
        return None

    def raise_alarm(
        self,
        category: str,
        asset: str,
        message: str,
        severity: Optional[str] = None,
        invariant: Optional[str] = None,
    ) -> Alarm:
        existing = self.find_live(category, asset)
        if existing is not None:
            return existing
        self.seq += 1
        a = Alarm(
            id="AL-%04d" % self.seq,
            ts=self.clock.iso(),
            tick=self.clock.tick,
            category=AlarmCategory(category),
            severity=AlarmSeverity(severity or DEFAULT_SEVERITY.get(category, AlarmSeverity.MEDIUM)),
            asset=asset,
            message=message,
            invariant=invariant,
        )
        self.buf.append(a)
        self.by_id[a.id] = a
        self.events.emit(
            "ALARM_RAISED", asset, message, severity=str(a.severity),
            alarm_id=a.id, category=str(a.category), invariant=invariant or "",
        )
        if self.publisher:
            self.publisher("alarm", as_dict(a))
        return a

    def clear(self, category: str, asset: str, reason: str = "condition cleared") -> Optional[Alarm]:
        a = self.find_live(category, asset)
        if a is None:
            return None
        a.status = AlarmStatus.CLEARED
        a.cleared_ts = self.clock.iso()
        self.events.emit(
            "ALARM_CLEARED", asset, f"{a.id} cleared: {reason}",
            alarm_id=a.id, category=str(a.category),
        )
        if self.publisher:
            self.publisher("alarm", as_dict(a))
        return a

    def ack(self, alarm_id: str, by: str) -> Optional[Alarm]:
        a = self.by_id.get(alarm_id)
        if a is None or a.status != AlarmStatus.ACTIVE:
            return None
        a.status = AlarmStatus.ACKNOWLEDGED
        a.acked_by = by
        a.acked_ts = self.clock.iso()
        self.events.emit(
            "ALARM_ACKED", a.asset, f"{a.id} acknowledged by {by}",
            alarm_id=a.id, by=by,
        )
        if self.publisher:
            self.publisher("alarm", as_dict(a))
        return a

    # --- reads ----------------------------------------------------------------

    def active(self) -> List[Alarm]:
        return [a for a in self.buf if a.status in LIVE]

    def active_count(self) -> int:
        return len(self.active())

    def query(
        self,
        severity: Optional[str] = None,
        category: Optional[str] = None,
        status: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        out = []
        for a in self.buf:
            if severity and a.severity != severity:
                continue
            if category and a.category != category:
                continue
            if status and a.status != status:
                continue
            out.append(as_dict(a))
        return out

    def recent(self, limit: int = 20) -> List[Dict[str, Any]]:
        items = list(self.buf)[-limit:] if limit > 0 else []
        return [as_dict(a) for a in items]


def as_dict(a: Alarm) -> Dict[str, Any]:
    return {
        "id": a.id,
        "ts": a.ts,
        "tick": a.tick,
        "category": str(a.category),
        "severity": str(a.severity),
        "asset": a.asset,
        "message": a.message,
        "status": str(a.status),
        "acked_by": a.acked_by,
        "acked_ts": a.acked_ts,
        "cleared_ts": a.cleared_ts,
        "invariant": a.invariant,
    }
