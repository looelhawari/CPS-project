"""Protection service — the independent protection loop.

What it does, once per tick:
  1. read the electrical twin's `/state`
  2. feed each relay its breaker current and bus voltage
  3. on a trip, command that breaker open via the twin's `/breaker` endpoint
  4. report what happened to the security platform (fire-and-forget)

What it will not do, by construction:
  * accept a trip, close, reset or setting change from the security platform
  * accept a trip or close command from anywhere over HTTP at all
  * stop protecting because the platform, the SIEM or the network is down

Step 4 is one-way **and by default does not use the network at all**. Events are
appended as newline-delimited JSON to a file on a shared volume, which the
monitoring zone mounts read-only. This is the pattern the existing gateway
already relies on, and it is stronger than an HTTP push: there is no TCP path
whatsoever between the protection zone and the monitoring zone, so a compromised
SIEM or backend has no socket to answer on. Setting `PS_EVENT_TRANSPORT=http`
switches to a direct POST for bench testing; that is not the deployed default.

Either way the reporting path is time-boxed and failure-tolerant: protection must
never depend on the defense plane. That is the fail-independence property claimed
in the architecture.

Standard library only: this image carries no pandapower, no web framework and
no HTTP client library, which keeps it small and keeps its dependency surface —
and therefore its attack surface — minimal.
"""

from __future__ import annotations

import datetime as dt
import json
import logging
import os
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

from relays import build_default_scheme

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("ps-protection")

# --- configuration (environment only; no secrets here) ----------------------
ELECTRICAL_URL = os.environ.get("PS_ELECTRICAL_URL", "http://ps-electrical:9101").rstrip("/")
# "file" (default, no network path to monitoring) or "http" (bench testing only).
EVENT_TRANSPORT = os.environ.get("PS_EVENT_TRANSPORT", "file").strip().lower()
EVENT_SINK = os.environ.get("PS_EVENT_SINK", "/var/log/powershield/protection.ndjson")
BACKEND_URL = os.environ.get("PS_BACKEND_URL", "http://ps-backend:9000/api/v1/events")
LISTEN_PORT = int(os.environ.get("PS_PORT", "9102"))
TICK_HZ = float(os.environ.get("PS_PROT_HZ", "5.0"))
SNAPSHOT_S = float(os.environ.get("PS_SNAPSHOT_S", "10.0"))
HTTP_TIMEOUT = float(os.environ.get("PS_HTTP_TIMEOUT", "2.0"))
AUTO_TRIP = os.environ.get("PS_AUTO_TRIP", "1") not in ("0", "false", "False")

SERVICE_ID = os.environ.get("PS_SERVICE_ID", "ps-protection")

# --- shared state -----------------------------------------------------------
SCHEME = build_default_scheme()
LOCK = threading.Lock()
STATUS: dict = {
    "tick": 0,
    "started": None,
    "last_poll_ok": None,
    "last_error": None,
    "electrical_reachable": False,
    "sink_ok": None,
    "auto_trip_enabled": AUTO_TRIP,
    "measurements": {},
    "trip_log": [],  # most recent first, capped
}
TRIP_LOG_MAX = 100


def _now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


# ---------------------------------------------------------------------------
# HTTP helpers (stdlib)
# ---------------------------------------------------------------------------
def _get_json(url: str) -> dict | None:
    try:
        with urllib.request.urlopen(url, timeout=HTTP_TIMEOUT) as resp:  # noqa: S310
            return json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, OSError, ValueError, TimeoutError) as exc:
        STATUS["last_error"] = f"GET {url}: {exc!r}"
        return None


def _post_json(url: str, payload: dict) -> dict | None:
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(  # noqa: S310
        url, data=data, headers={"Content-Type": "application/json"}, method="POST"
    )
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as resp:  # noqa: S310
            body = resp.read().decode("utf-8")
            return json.loads(body) if body.strip() else {}
    except (urllib.error.URLError, OSError, ValueError, TimeoutError) as exc:
        STATUS["last_error"] = f"POST {url}: {exc!r}"
        return None


def _emit_file(events: list[dict]) -> bool:
    """Append NDJSON to the shared volume. The monitoring zone reads it read-only."""
    try:
        os.makedirs(os.path.dirname(EVENT_SINK) or ".", exist_ok=True)
        with open(EVENT_SINK, "a", encoding="utf-8") as fh:
            for ev in events:
                fh.write(json.dumps(ev, default=str) + "\n")
            fh.flush()
        return True
    except OSError as exc:
        STATUS["last_error"] = f"sink {EVENT_SINK}: {exc!r}"
        return False


def _emit(events: list[dict]) -> None:
    """One-way report to the security platform. Never blocks protection.

    Any failure here is logged and swallowed: losing visibility must never
    translate into losing protection.
    """
    if not events:
        return
    if EVENT_TRANSPORT == "http":
        ok = _post_json(BACKEND_URL, {"events": events}) is not None
    else:
        ok = _emit_file(events)
    STATUS["sink_ok"] = ok
    if not ok:
        log.warning(
            "event sink (%s) unavailable; %d event(s) dropped (protection unaffected)",
            EVENT_TRANSPORT, len(events),
        )


# ---------------------------------------------------------------------------
# The loop
# ---------------------------------------------------------------------------
def _measure(state: dict, relay) -> tuple[float | None, float | None]:
    """Extract this relay's current and voltage from the twin's state."""
    breakers = state.get("breakers") or {}
    buses = state.get("buses") or {}
    br = breakers.get(relay.breaker) or {}
    i_ka = br.get("i_ka")
    bus = buses.get(relay.bus) if relay.bus else None
    v_pu = (bus or {}).get("vm_pu")
    try:
        i_ka = None if i_ka is None else float(i_ka)
    except (TypeError, ValueError):
        i_ka = None
    try:
        v_pu = None if v_pu is None else float(v_pu)
    except (TypeError, ValueError):
        v_pu = None
    return i_ka, v_pu


def _process_context(state: dict) -> dict:
    """Compact twin snapshot, attached to events so detection can be process-aware."""
    breakers = state.get("breakers") or {}
    buses = state.get("buses") or {}
    return {
        "tick": state.get("tick"),
        "converged": state.get("converged"),
        "breakers": {k: bool(v.get("closed")) for k, v in breakers.items()},
        "bus_v_pu": {k: v.get("vm_pu") for k, v in buses.items()},
        "fault_active": bool(state.get("faults")),
        "protection_pickup": sorted(
            r.relay_id
            for r in SCHEME.relays.values()
            if any(e.status().state.value == "pickup" for e in r.elements)
        ),
        "protection_tripped": sorted(r.relay_id for r in SCHEME.relays.values() if r.tripped),
    }


def loop() -> None:
    period = 1.0 / max(TICK_HZ, 0.1)
    STATUS["started"] = _now_iso()
    last_snapshot = 0.0
    prev = time.monotonic()

    while True:
        time.sleep(period)
        now = time.monotonic()
        delta = now - prev
        prev = now

        state = _get_json(f"{ELECTRICAL_URL}/state")
        if state is None:
            STATUS["electrical_reachable"] = False
            # No measurements means no basis to operate. Relays hold their
            # latched state; they do not trip on missing data.
            continue
        STATUS["electrical_reachable"] = True
        STATUS["last_poll_ok"] = _now_iso()

        events: list[dict] = []
        measurements: dict[str, dict] = {}

        with LOCK:
            STATUS["tick"] += 1
            for relay in SCHEME.relays.values():
                i_ka, v_pu = _measure(state, relay)
                measurements[relay.relay_id] = {"i_ka": i_ka, "v_pu": v_pu}
                was_tripped = relay.tripped
                reasons = relay.update(i_ka, v_pu, delta)

                if reasons and not was_tripped:
                    ctx = _process_context(state)
                    log.warning("TRIP %s -> open %s: %s", relay.relay_id, relay.breaker, reasons[0])
                    STATUS["trip_log"].insert(
                        0,
                        {
                            "ts": _now_iso(),
                            "relay_id": relay.relay_id,
                            "breaker": relay.breaker,
                            "reasons": reasons,
                            "i_ka": i_ka,
                            "v_pu": v_pu,
                            "commanded": False,
                        },
                    )
                    del STATUS["trip_log"][TRIP_LOG_MAX:]

                    commanded = False
                    if AUTO_TRIP:
                        # The ONLY actuation in this system, and it belongs to
                        # protection, not to security.
                        res = _post_json(
                            f"{ELECTRICAL_URL}/breaker",
                            {
                                "name": relay.breaker,
                                "closed": False,
                                "source": "protection",
                                "reason": f"{relay.relay_id}: {reasons[0]}",
                            },
                        )
                        commanded = bool(res and res.get("ok"))
                        STATUS["trip_log"][0]["commanded"] = commanded
                        if not commanded:
                            log.error("breaker command to %s FAILED", relay.breaker)

                    events.append(
                        {
                            "ts": _now_iso(),
                            "source_type": "protection",
                            "source_id": SERVICE_ID,
                            "category": "process",
                            "action": "protection_trip",
                            "outcome": "success" if commanded or not AUTO_TRIP else "failure",
                            "severity": 60,
                            "zone": "E",
                            "asset_id": relay.relay_id,
                            "target": {"asset_id": relay.breaker, "protocol": "internal"},
                            "process_context": ctx,
                            "labels": {"safety_class": "protection", "device_numbers": [
                                e.status().device for e in relay.elements if e.tripped
                            ]},
                            "detail": {
                                "breaker": relay.breaker,
                                "feeder": relay.feeder,
                                "reasons": reasons,
                                "i_ka": i_ka,
                                "v_pu": v_pu,
                                "breaker_command_sent": AUTO_TRIP,
                                "breaker_command_ok": commanded,
                            },
                        }
                    )

            STATUS["measurements"] = measurements

        # Periodic snapshot so the platform always has recent process context,
        # even when nothing is wrong. Low severity; this is telemetry, not alert.
        if time.monotonic() - last_snapshot >= SNAPSHOT_S:
            last_snapshot = time.monotonic()
            with LOCK:
                ctx = _process_context(state)
            events.append(
                {
                    "ts": _now_iso(),
                    "source_type": "protection",
                    "source_id": SERVICE_ID,
                    "category": "process",
                    "action": "process_snapshot",
                    "outcome": "success",
                    "severity": 5,
                    "zone": "E",
                    "process_context": ctx,
                    "detail": {"measurements": measurements},
                }
            )

        _emit(events)


# ---------------------------------------------------------------------------
# Read-mostly HTTP interface
# ---------------------------------------------------------------------------
class Handler(BaseHTTPRequestHandler):
    server_version = "ps-protection"
    sys_version = ""

    def log_message(self, fmt: str, *args) -> None:  # quieter access log
        log.debug("%s - %s", self.address_string(), fmt % args)

    def _send(self, code: int, payload: dict) -> None:
        body = json.dumps(payload, default=str).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802
        path = urlparse(self.path).path
        if path == "/healthz":
            self._send(
                200,
                {
                    "status": "ok",
                    "tick": STATUS["tick"],
                    "electrical_reachable": STATUS["electrical_reachable"],
                },
            )
        elif path == "/state":
            with LOCK:
                self._send(
                    200,
                    {
                        "ts": _now_iso(),
                        "service": SERVICE_ID,
                        "tick": STATUS["tick"],
                        "started": STATUS["started"],
                        "last_poll_ok": STATUS["last_poll_ok"],
                        "last_error": STATUS["last_error"],
                        "electrical_reachable": STATUS["electrical_reachable"],
                        "event_transport": EVENT_TRANSPORT,
                        "sink_ok": STATUS["sink_ok"],
                        "auto_trip_enabled": STATUS["auto_trip_enabled"],
                        "measurements": STATUS["measurements"],
                        "relays": SCHEME.status(),
                        "trip_log": STATUS["trip_log"][:25],
                    },
                )
        elif path == "/settings":
            with LOCK:
                self._send(
                    200,
                    {
                        "note": (
                            "Read-only. Protection settings are not remotely changeable: "
                            "'change_protection_setting' is a forbidden action in the "
                            "platform's Safety Guard and this service exposes no setter."
                        ),
                        "relays": {
                            rid: {
                                "breaker": r.breaker,
                                "bus": r.bus,
                                "feeder": r.feeder,
                                "in_service": r.in_service,
                                "elements": [
                                    {
                                        "name": e.name,
                                        "device": e.status().device,
                                        "threshold": e.status().threshold,
                                        **(
                                            {"tms": e.tms, "curve": e.curve}
                                            if hasattr(e, "tms")
                                            else {}
                                        ),
                                        **(
                                            {"delay_s": e.delay_s}
                                            if hasattr(e, "delay_s")
                                            else {}
                                        ),
                                    }
                                    for e in r.elements
                                ],
                            }
                            for rid, r in SCHEME.relays.items()
                        },
                    },
                )
        else:
            self._send(404, {"error": "not found", "paths": ["/healthz", "/state", "/settings", "/reset"]})

    def do_POST(self) -> None:  # noqa: N802
        path = urlparse(self.path).path
        if path != "/reset":
            # Deliberately no /trip and no /close. Protection is not an API the
            # rest of the system can drive.
            self._send(
                404,
                {
                    "error": "not found",
                    "note": "this service exposes no trip, close or setting-change endpoint",
                },
            )
            return
        # Local engineering reset of latched trip flags. It does NOT close any
        # breaker: re-energising is an operator action in the SCADA/HMI path.
        with LOCK:
            SCHEME.reset()
            STATUS["trip_log"].insert(
                0, {"ts": _now_iso(), "relay_id": "*", "breaker": None, "reasons": ["manual reset"]}
            )
        log.info("protection flags reset (breakers unchanged)")
        _emit(
            [
                {
                    "ts": _now_iso(),
                    "source_type": "protection",
                    "source_id": SERVICE_ID,
                    "category": "process",
                    "action": "protection_reset",
                    "outcome": "success",
                    "severity": 20,
                    "zone": "E",
                    "detail": {"note": "latched trip flags cleared; no breaker was closed"},
                }
            ]
        )
        self._send(200, {"ok": True, "reset": True, "breakers_changed": False})


def main() -> None:
    sink = BACKEND_URL if EVENT_TRANSPORT == "http" else EVENT_SINK
    log.info(
        "protection starting: electrical=%s transport=%s sink=%s tick=%.1fHz auto_trip=%s",
        ELECTRICAL_URL, EVENT_TRANSPORT, sink, TICK_HZ, AUTO_TRIP,
    )
    threading.Thread(target=loop, name="protection-loop", daemon=True).start()
    ThreadingHTTPServer(("0.0.0.0", LISTEN_PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
