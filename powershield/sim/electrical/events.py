"""
PowerShield OT -- electrical simulation: fire-and-forget event emitter.

Reports normalised platform events. By default it APPENDS NDJSON to a shared
volume that the monitoring zone mounts read-only, so there is no TCP path from
the process zone into monitoring (set PS_EVENT_TRANSPORT=http for a direct POST,
bench testing only). Design rules:

* The simulation loop must NEVER block on, or be killed by, the backend.
  Callers only touch :meth:`EventEmitter.emit`, which appends to a bounded
  in-memory queue and returns immediately.
* A single daemon worker thread does the HTTP POST with a short timeout and
  swallows every exception.
* If the queue is full (backend down / slow for a long time) the oldest events
  are dropped and a counter is incremented. Dropping telemetry is always
  preferable to stalling the process simulation.

This module makes no security decisions. It only reports what happened.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import urllib.error
import urllib.request
from collections import deque
from datetime import datetime, timezone
from typing import Any, Dict, Optional

LOG = logging.getLogger("ps.electrical.events")

SOURCE_TYPE = "electrical"

# Severity convention: 0..100 where HIGHER IS WORSE.
#
# This matches the platform's event schema (`severity: int = Field(ge=0, le=100)`),
# the detection engine's thresholds and the console's status mapping (>=85
# critical, >=70 serious, >=40 elevated). It is NOT syslog-like — an earlier
# revision of this module used an inverted, syslog-style scale where a warning
# (20) sorted as *less* severe than routine info (30), which would have made
# every severity filter and every console tile in the platform read backwards.
#
# Process telemetry is intentionally low on this scale. A breaker changing state
# is normal operation, not an alert; whether it is suspicious is a judgement the
# detection engine makes by joining it to the protection context. This module
# makes no security decisions, so it must not pre-judge severity upward.
SEV_INFO = 5        # routine telemetry: a converged load flow, a reset
SEV_NOTICE = 30     # noteworthy process event: breaker state change, fault clear
SEV_WARNING = 60    # the simulation itself is unhappy: non-convergence, fault start


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def iso(ts: Optional[datetime] = None) -> str:
    """ISO 8601 UTC timestamp with a trailing ``Z`` and millisecond precision."""
    ts = ts or utc_now()
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    return ts.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace(
        "+00:00", "Z"
    )


def make_event(
    action: str,
    asset_id: str,
    detail: Dict[str, Any],
    *,
    source_id: str,
    category: str = "process",
    outcome: str = "success",
    severity: int = SEV_INFO,
    ts: Optional[datetime] = None,
) -> Dict[str, Any]:
    """Build one event in the frozen PowerShield envelope shape."""
    return {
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


class EventEmitter:
    """Bounded-queue, single-worker, best-effort event POSTer."""

    def __init__(
        self,
        url: str,
        *,
        enabled: bool = True,
        timeout_s: float = 1.0,
        max_queue: int = 2000,
        batch_max: int = 50,
        transport: str = "file",
        sink_path: str = "/var/log/powershield/electrical.ndjson",
    ) -> None:
        self.url = url
        self.enabled = enabled
        self.timeout_s = timeout_s
        self.batch_max = batch_max
        # "file" (default: no network path to the monitoring zone) or "http"
        # (direct POST — bench testing only). See _append().
        self.transport = transport if transport in ("file", "http") else "file"
        self.sink_path = sink_path
        self._q: "deque[Dict[str, Any]]" = deque(maxlen=max_queue)
        self._cv = threading.Condition()
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        # Observability counters (reported by /healthz-adjacent diagnostics).
        self.sent = 0
        self.failed = 0
        self.dropped = 0
        self.last_error: Optional[str] = None

    # -- public API ------------------------------------------------------
    def start(self) -> None:
        if not self.enabled:
            LOG.info("event emission disabled (PS_EVENTS_ENABLED=0)")
            return
        self._thread = threading.Thread(
            target=self._run, name="ps-event-emitter", daemon=True
        )
        self._thread.start()
        LOG.info(
            "event emitter started, transport=%s target=%s",
            self.transport,
            self.sink_path if self.transport == "file" else self.url,
        )

    def stop(self) -> None:
        self._stop.set()
        with self._cv:
            self._cv.notify_all()

    def emit(self, event: Dict[str, Any]) -> None:
        """Queue one event. Never raises, never blocks."""
        if not self.enabled:
            return
        try:
            with self._cv:
                if len(self._q) == self._q.maxlen:
                    self.dropped += 1
                self._q.append(event)
                self._cv.notify()
        except Exception:  # pragma: no cover - defensive
            LOG.debug("event enqueue failed", exc_info=True)

    def stats(self) -> Dict[str, Any]:
        return {
            "enabled": self.enabled,
            "url": self.url,
            "queued": len(self._q),
            "sent": self.sent,
            "failed": self.failed,
            "dropped": self.dropped,
            "last_error": self.last_error,
        }

    # -- worker ----------------------------------------------------------
    def _run(self) -> None:
        while not self._stop.is_set():
            batch = []
            with self._cv:
                if not self._q:
                    self._cv.wait(timeout=1.0)
                while self._q and len(batch) < self.batch_max:
                    batch.append(self._q.popleft())
            if not batch:
                continue
            if self.transport == "file":
                self._append(batch)
            else:
                self._post({"events": batch})

    def _append(self, batch: "list[Dict[str, Any]]") -> None:
        """Append NDJSON to the shared volume. The DEFAULT transport.

        The monitoring zone mounts this file read-only and tails it, so there is
        no TCP path at all between the process zone and the monitoring zone.
        A compromised SIEM, backend or collector has no socket here to answer
        on, and nothing in the monitoring zone can write to the OT event stream.
        This mirrors the pattern the existing gateway already uses for firewall
        and jump-host logs, and it is the reason `file` rather than `http` is
        the default for a deployed simulation.
        """
        try:
            directory = os.path.dirname(self.sink_path)
            if directory:
                os.makedirs(directory, exist_ok=True)
            with open(self.sink_path, "a", encoding="utf-8") as fh:
                for event in batch:
                    fh.write(json.dumps(event, default=str) + "\n")
                fh.flush()
            self.sent += len(batch)
            self.last_error = None
        except OSError as exc:
            self.failed += len(batch)
            self.last_error = f"{type(exc).__name__}: {exc}"
            LOG.debug("event sink append failed (ignored): %s", self.last_error)
        except Exception as exc:  # pragma: no cover - never kill the worker
            self.failed += len(batch)
            self.last_error = f"{type(exc).__name__}: {exc}"
            LOG.debug("event sink append failed (ignored)", exc_info=True)

    def _post(self, payload: Dict[str, Any]) -> None:
        body = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            self.url,
            data=body,
            method="POST",
            headers={
                "Content-Type": "application/json",
                "User-Agent": "powershield-electrical-sim",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_s) as resp:
                resp.read(1024)
            self.sent += len(payload["events"])
            self.last_error = None
        except (urllib.error.URLError, urllib.error.HTTPError, OSError,
                ValueError) as exc:
            self.failed += len(payload["events"])
            self.last_error = f"{type(exc).__name__}: {exc}"
            LOG.debug("event POST failed (ignored): %s", self.last_error)
        except Exception as exc:  # pragma: no cover - never kill the worker
            self.failed += len(payload["events"])
            self.last_error = f"{type(exc).__name__}: {exc}"
            LOG.debug("event POST failed (ignored)", exc_info=True)


def emitter_from_env() -> EventEmitter:
    url = os.environ.get(
        "PS_BACKEND_URL", "http://ps-backend:9000/api/v1/events"
    )
    enabled = os.environ.get("PS_EVENTS_ENABLED", "1").strip().lower() not in (
        "0", "false", "no", "off", ""
    )
    try:
        timeout_s = float(os.environ.get("PS_EVENT_TIMEOUT_S", "1.0"))
    except ValueError:
        timeout_s = 1.0
    transport = os.environ.get("PS_EVENT_TRANSPORT", "file").strip().lower()
    sink_path = os.environ.get(
        "PS_EVENT_SINK", "/var/log/powershield/electrical.ndjson"
    )
    return EventEmitter(
        url,
        enabled=enabled,
        timeout_s=timeout_s,
        transport=transport,
        sink_path=sink_path,
    )
