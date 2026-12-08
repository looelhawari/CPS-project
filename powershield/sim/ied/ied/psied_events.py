#!/usr/bin/env python3
"""PowerShield OT — IED communication-event emitter (NDJSON file sink).

Self-contained so the IED container needs nothing from the other sim modules.
Writes one JSON object per line to the shared evidence volume, in the exact
envelope the collector/backend accept (see collector.ALLOWED_FIELDS). The
collector reads every ``*.ndjson`` in its ingest directory read-only; this
module appends to its own file so it never contends with the twin or protection.

SCOPE: this module emits SECURITY/COMMUNICATION OBSERVABILITY events about the
simulated IEC 61850 traffic. It makes no security decision and takes no action.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import threading
from typing import Any, Optional

SOURCE_TYPE = "ied"

# Severity convention: 0..100 where HIGHER IS WORSE. Identical to the electrical
# twin's scale so the whole platform reads one way.
SEV_INFO = 5        # routine: a heartbeat, a normal measurement refresh
SEV_NOTICE = 30     # noteworthy: an MMS association, a legitimate control operate
SEV_WARNING = 60    # the IED itself is unhappy: lost the twin, a rejected control


def iso(ts: Optional[dt.datetime] = None) -> str:
    return (ts or dt.datetime.now(dt.timezone.utc)).isoformat()


def make_event(
    action: str,
    asset_id: str,
    detail: dict[str, Any],
    *,
    source_id: str,
    category: str = "protocol",
    outcome: str = "success",
    severity: int = SEV_INFO,
    zone: Optional[str] = None,
    actor: Optional[dict[str, Any]] = None,
    target: Optional[dict[str, Any]] = None,
    process_context: Optional[dict[str, Any]] = None,
    ts: Optional[dt.datetime] = None,
) -> dict[str, Any]:
    """Build one event in the frozen PowerShield envelope shape.

    IMPORTANT: this must match the backend's EventIn contract exactly, because
    the collector whitelists field NAMES but not their types, so a wrong shape
    is only caught at the backend with a 422 (as it was, once). In particular:
      * ``category`` is the EventIn Literal set — IEC 61850 traffic is
        ``"protocol"`` (there is no "communication" category).
      * ``actor`` and ``target`` are OBJECTS, not strings. ``target`` carries the
        IEC 61850 address fields (logical_device / logical_node / data_object).
      * ``zone`` is at most 8 characters.
    """
    ev: dict[str, Any] = {
        "ts": iso(ts),
        "source_type": SOURCE_TYPE,
        "source_id": source_id,
        "category": category,
        "action": action,
        "outcome": outcome,
        "asset_id": asset_id,
        "severity": int(severity),
        "detail": detail,
    }
    if zone is not None:
        ev["zone"] = zone[:8]
    if actor is not None:
        ev["actor"] = actor
    if target is not None:
        ev["target"] = target
    if process_context is not None:
        ev["process_context"] = process_context
    return ev


class EventEmitter:
    """Appends events to an NDJSON file. Thread-safe; failures never raise."""

    def __init__(self, sink_path: str):
        self.sink_path = sink_path
        self._lock = threading.Lock()
        os.makedirs(os.path.dirname(sink_path) or ".", exist_ok=True)

    def emit(self, event: dict[str, Any]) -> None:
        line = json.dumps(event, default=str) + "\n"
        with self._lock:
            try:
                with open(self.sink_path, "a", encoding="utf-8") as fh:
                    fh.write(line)
            except OSError:
                # Evidence loss is logged by the caller's stdout, never fatal to
                # the IED: a crashed IED would look like a successful attack.
                pass


def emitter_from_env() -> EventEmitter:
    sink = os.environ.get("PS_EVENT_SINK", "/var/log/powershield/ied.ndjson")
    return EventEmitter(sink)
