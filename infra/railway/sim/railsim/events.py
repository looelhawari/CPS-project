# infra/railway/sim/railsim/events.py (owner: WS1) — simulated clock, event ring buffer, safety log.
#
# WHY the clock lives here and not in the engine:
# Everything that gets a timestamp gets it from one place. The contract (section 3)
# forbids reading the wall clock for control decisions and requires ISO-8601 UTC
# ending in Z derived from the SIMULATED clock, so the clock is an object that only
# advances when tick() says so. Two engines ticked the same number of times then
# produce byte-identical payloads — that is the determinism test, and it only holds
# because time.time() appears nowhere below.
#
# WHY a bounded ring buffer plus an append-only JSONL file:
# Contract section 3 again — no database. The in-memory deque is what the OCC and
# the API page through, and it is bounded so a long-running container cannot grow
# without limit. The JSONL file is how records leave for the SIEM, which (per the
# Phase 0 guarantees) reads logs by read-only volume and never over the network.
# A failed write must never break the interlocking, so it is swallowed and counted.
#
# WHY the safety log is separate from the operational event log:
# They answer different questions. "What happened on the railway?" is operational.
# "Which invariant decided this, and when?" is a safety audit trail, and mixing the
# two makes the audit trail unreadable exactly when it matters (contract section 6,
# GET /api/v1/safety-log).
from __future__ import annotations

import json
from collections import deque
from datetime import datetime, timedelta, timezone
from typing import Any, Deque, Dict, List, Optional

from .model import TICK_MS, SIM_EPOCH_ISO, Event


class SimClock:
    """Simulated time. Advances in whole ticks of TICK_MS, never from the host clock."""

    def __init__(self, epoch_iso: str = SIM_EPOCH_ISO) -> None:
        self.epoch = datetime.strptime(epoch_iso, "%Y-%m-%dT%H:%M:%SZ").replace(
            tzinfo=timezone.utc
        )
        self.tick = 0

    def advance(self) -> int:
        self.tick += 1
        return self.tick

    def reset(self) -> None:
        self.tick = 0

    @property
    def sim_ms(self) -> int:
        return self.tick * TICK_MS

    def iso(self) -> str:
        t = self.epoch + timedelta(milliseconds=self.sim_ms)
        return t.strftime("%Y-%m-%dT%H:%M:%SZ")

    def iso_at(self, tick: int) -> str:
        t = self.epoch + timedelta(milliseconds=tick * TICK_MS)
        return t.strftime("%Y-%m-%dT%H:%M:%SZ")


class EventLog:
    """Unified operational event log: bounded ring buffer + optional JSONL sink."""

    def __init__(self, clock: SimClock, maxlen: int = 2000, jsonl_path: Optional[str] = None):
        self.clock = clock
        self.buf: Deque[Event] = deque(maxlen=maxlen)
        self.jsonl_path = jsonl_path
        self.seq = 0
        self.write_failures = 0

    def emit(
        self,
        type: str,
        asset: str,
        message: str,
        severity: str = "INFORMATIONAL",
        **data: Any,
    ) -> Event:
        self.seq += 1
        ev = Event(
            id="ev-%06d" % self.seq,
            ts=self.clock.iso(),
            tick=self.clock.tick,
            type=type,
            asset=asset,
            severity=severity,
            message=message,
            data=dict(sorted(data.items())),
        )
        self.buf.append(ev)
        self._sink({"kind": "event", **as_dict(ev)})
        return ev

    def _sink(self, record: Dict[str, Any]) -> None:
        if not self.jsonl_path:
            return
        try:
            with open(self.jsonl_path, "a", encoding="utf-8") as fh:
                fh.write(json.dumps(record, sort_keys=True) + "\n")
        except OSError:
            # A SIEM sink that cannot be written must not stop a railway. Counted so
            # the condition is visible in /healthz rather than silently ignored.
            self.write_failures += 1

    def recent(self, limit: int = 20) -> List[Dict[str, Any]]:
        items = list(self.buf)[-limit:] if limit > 0 else []
        return [as_dict(e) for e in items]

    def query(
        self,
        type: Optional[str] = None,
        asset: Optional[str] = None,
        since: Optional[str] = None,
        limit: int = 200,
    ) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        for e in self.buf:
            if type and e.type != type:
                continue
            if asset and e.asset != asset:
                continue
            if since and e.ts < since:
                continue
            out.append(as_dict(e))
        if limit and limit > 0:
            out = out[-limit:]
        return out


class SafetyLog:
    """Every interlocking decision, with the invariant that produced it."""

    def __init__(self, clock: SimClock, maxlen: int = 1000, jsonl_path: Optional[str] = None):
        self.clock = clock
        self.buf: Deque[Dict[str, Any]] = deque(maxlen=maxlen)
        self.jsonl_path = jsonl_path
        self.write_failures = 0

    def record(
        self, verdict: Dict[str, Any], kind: str, asset: str, actor: str, detail: Optional[Dict] = None
    ) -> Dict[str, Any]:
        rec = {
            "request_id": verdict.get("request_id"),
            "ts": verdict.get("ts"),
            "tick": self.clock.tick,
            "kind": kind,
            "asset": asset,
            "actor": actor,
            "decision": verdict.get("decision"),
            "invariant": verdict.get("invariant"),
            "checked": list(verdict.get("checked", [])),
            "reasons": list(verdict.get("reasons", [])),
            "detail": dict(sorted((detail or {}).items())),
        }
        self.buf.append(rec)
        if self.jsonl_path:
            try:
                # "kind" is the stream discriminator the SIEM splits on, and a
                # safety record has a "kind" of its own (route.request,
                # point.position, ...). Merging them blindly let the record's own
                # kind overwrite the discriminator, so every decision reached the
                # SIEM looking like an unknown stream. It is carried as
                # decision_kind instead.
                line = {k: v for k, v in rec.items() if k != "kind"}
                with open(self.jsonl_path, "a", encoding="utf-8") as fh:
                    fh.write(json.dumps(
                        {"kind": "safety", "decision_kind": rec["kind"], **line},
                        sort_keys=True) + "\n")
            except OSError:
                self.write_failures += 1
        return rec

    def query(self, limit: int = 200) -> List[Dict[str, Any]]:
        items = list(self.buf)
        if limit and limit > 0:
            items = items[-limit:]
        return [dict(r) for r in items]


def as_dict(ev: Event) -> Dict[str, Any]:
    return {
        "id": ev.id,
        "ts": ev.ts,
        "tick": ev.tick,
        "type": ev.type,
        "asset": ev.asset,
        "severity": ev.severity,
        "message": ev.message,
        "data": dict(ev.data),
    }
