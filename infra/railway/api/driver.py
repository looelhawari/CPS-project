# infra/railway/api/driver.py (owner: WS2) — the tick thread and the SSE fan-out hub.
#
# WHY a driver thread at all: RAILWAY_CONTRACT.md section 3 makes the engine
# purely tick-based — engine.tick() advances exactly TICK_MS of simulated time
# and nothing in the model reads the wall clock. Something therefore has to
# call tick() on a schedule, and that something is here, outside the engine, so
# that determinism is preserved: a test can call tick() N times itself without
# a clock anywhere near it.
#
# WHY the hub owns per-client queues and the engine subscription is singular:
# engine.subscribe() hands out a queue, and leaking one per browser tab would
# make the engine fan out to an unbounded set. Instead EventRelay holds exactly
# ONE engine subscription for the whole process and copies each event into the
# bounded per-client queues the hub manages. A client that goes away is dropped
# from a dict; the engine never learns about it.
#
# WHY state is published by the driver and NOT forwarded from the engine queue:
# the contract requires `event: state` once per tick. Publishing it from the
# thread that did the tick makes that guarantee independent of whatever kinds
# the engine chooses to broadcast, and lets us skip the snapshot entirely when
# nobody is listening (the common case: no SSE client attached).
#
# WHY the oldest event is dropped for a slow client: `state` is a full snapshot,
# so the newest one is strictly more useful than the oldest. Blocking the tick
# thread on a stalled TCP socket would stop the railway, which is the one thing
# this loop may never do.
import queue
import sys
import threading
import time

TICK_MS = 500          # contract section 3: one tick == 500 ms of simulated time
PAUSED_POLL_S = 0.25   # how often we re-check whether the operator un-paused
SPEED_MIN = 0.1
SPEED_MAX = 50.0


class SseHub:
    """Bounded fan-out to the connected /api/v1/stream clients."""

    MAX_QUEUE = 512

    def __init__(self):
        self._clients = {}        # queue.Queue -> client label
        self._lock = threading.Lock()
        self._seq = 0
        self.dropped = 0
        self.published = 0

    def register(self, label=""):
        q = queue.Queue(maxsize=self.MAX_QUEUE)
        with self._lock:
            self._clients[q] = label
        return q

    def unregister(self, q):
        with self._lock:
            self._clients.pop(q, None)
        # Drain so the snapshots it still holds can be collected immediately.
        try:
            while True:
                q.get_nowait()
        except queue.Empty:
            pass

    def count(self):
        with self._lock:
            return len(self._clients)

    def clients(self):
        with self._lock:
            return sorted(self._clients.values())

    def publish(self, kind, payload):
        with self._lock:
            targets = list(self._clients.keys())
            if not targets:
                return 0
            self._seq += 1
            event = (self._seq, kind, payload)
            self.published += 1
        delivered = 0
        for q in targets:
            try:
                q.put_nowait(event)
                delivered += 1
                continue
            except queue.Full:
                pass
            try:
                q.get_nowait()          # drop the oldest, keep the newest
            except queue.Empty:
                pass
            try:
                q.put_nowait(event)
                delivered += 1
            except queue.Full:
                self.dropped += 1
        return delivered


class SimDriver(threading.Thread):
    """Calls engine.tick() at the simulated rate, honouring pause and speed."""

    name_prefix = "sec-driver"

    def __init__(self, engine, hub, stopping, audit):
        threading.Thread.__init__(self, name=self.name_prefix, daemon=True)
        self.eng = engine
        self.hub = hub
        self.stopping = stopping
        self.audit = audit
        self.tick = 0
        self.ticks_driven = 0
        self.paused = False
        self.speed = 1.0
        self.last_error = None
        self.engine_errors = 0
        self._pending_state = True   # publish the first snapshot on connect/start

    def run(self):
        # Deadline scheduling rather than sleep-per-iteration: building a state
        # snapshot and fanning it out costs real time, and at speed 10 that work
        # is a large fraction of the 50 ms budget. Sleeping the *remainder* of
        # the interval keeps the simulated rate honest instead of drifting slow.
        deadline = time.monotonic()
        snapshot = self._snapshot()
        while not self.stopping.is_set():
            if snapshot is not None:
                self.tick = _as_int(snapshot.get("tick"), self.tick)
                self.paused = bool(snapshot.get("paused", False))
                self.speed = _clamp_speed(snapshot.get("speed", 1.0))
                if self._pending_state and self.hub.count():
                    self.hub.publish("state", snapshot)
                    self._pending_state = False
            if self.paused:
                # Paused means no ticks and therefore no state events. The SSE
                # heartbeat is what keeps the connection alive meanwhile.
                self.stopping.wait(PAUSED_POLL_S)
                deadline = time.monotonic()
                snapshot = self._snapshot()
                continue
            result = self._tick_once()
            if result is False:
                self.stopping.wait(1.0)
                deadline = time.monotonic()
                snapshot = self._snapshot()
                continue
            # WS1's engine.tick() hands back the post-tick state. Using it saves
            # building a second full snapshot of the same tick, which at speed 10
            # is the difference between keeping the rate and missing it. An engine
            # that returns something else just gets the extra call.
            snapshot = (result if isinstance(result, dict) and "tick" in result
                        else self._snapshot())
            deadline += (TICK_MS / 1000.0) / self.speed
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                # Behind the clock: reset rather than spin to catch up. A lab
                # that cannot keep up then runs visibly slow, which is honest.
                deadline = time.monotonic()
                continue
            self.stopping.wait(remaining)

    def _snapshot(self):
        try:
            snapshot = self.eng.state()
        except Exception as exc:                      # noqa: BLE001 - must not die
            self._note("state", exc)
            return None
        return snapshot if isinstance(snapshot, dict) else None

    def _tick_once(self):
        """-> the engine's tick() return value, or False if it raised."""
        try:
            result = self.eng.tick()
        except Exception as exc:                      # noqa: BLE001 - must not die
            self._note("tick", exc)
            return False
        self.ticks_driven += 1
        self._pending_state = True
        return result

    def _note(self, what, exc):
        self.engine_errors += 1
        self.last_error = "%s: %s: %s" % (what, type(exc).__name__, exc)
        # Rate-limited: the first failure and then every 100th, so a broken
        # engine does not fill the audit trail it is supposed to protect.
        if self.engine_errors == 1 or self.engine_errors % 100 == 0:
            print("[sec] engine.%s failed (%d so far): %s"
                  % (what, self.engine_errors, self.last_error),
                  file=sys.stderr, flush=True)
            self.audit.write({"type": "engine_error", "call": what,
                              "error": self.last_error, "count": self.engine_errors,
                              "tick": self.tick, "server_error": True})
        return False


class EventRelay(threading.Thread):
    """The process's single engine subscription -> SSE hub + audit trail."""

    def __init__(self, engine, hub, stopping, audit):
        threading.Thread.__init__(self, name="sec-relay", daemon=True)
        self.eng = engine
        self.hub = hub
        self.stopping = stopping
        self.audit = audit
        self.q = None
        self.relayed = 0
        self.last_error = None

    def run(self):
        try:
            self.q = self.eng.subscribe()
        except Exception as exc:                      # noqa: BLE001
            self.last_error = "subscribe: %s: %s" % (type(exc).__name__, exc)
            print("[sec] engine.subscribe() failed: %s — alarm/safety SSE events "
                  "and their audit records are unavailable" % self.last_error,
                  file=sys.stderr, flush=True)
            self.audit.write({"type": "engine_error", "call": "subscribe",
                              "error": self.last_error, "server_error": True})
            return
        try:
            while not self.stopping.is_set():
                try:
                    item = self.q.get(timeout=0.5)
                except queue.Empty:
                    continue
                self._handle(item)
        finally:
            try:
                self.eng.unsubscribe(self.q)
            except Exception:                         # noqa: BLE001
                pass

    def _handle(self, item):
        kind, payload = _split_event(item)
        if kind is None:
            return
        # The driver owns `state`; forwarding it too would double every tick.
        if kind == "state":
            return
        self.hub.publish(kind, payload)
        self.relayed += 1
        if kind == "safety":
            self.audit.write({"type": "safety_decision",
                              "decision": _get(payload, "decision"),
                              "invariant": _get(payload, "invariant"),
                              "reasons": _get(payload, "reasons"),
                              "checked": _get(payload, "checked"),
                              "request_id": _get(payload, "request_id"),
                              "sim_time": _get(payload, "ts"),
                              # A rejection is the interlocking working. Never
                              # an error, however severe it looks upstream.
                              "server_error": False,
                              "payload": payload})
        elif kind == "alarm":
            self.audit.write({"type": "alarm",
                              "alarm_id": _get(payload, "id"),
                              "severity": _get(payload, "severity"),
                              "category": _get(payload, "category"),
                              "status": _get(payload, "status"),
                              "asset": _get(payload, "asset"),
                              "message": _get(payload, "message"),
                              "sim_time": _get(payload, "ts"),
                              "server_error": False,
                              "payload": payload})


def _split_event(item):
    """The engine publishes (kind, payload). Be forgiving about the shape so a
    relay thread can never be the thing that takes the SEC down."""
    if isinstance(item, tuple) and len(item) == 2:
        return str(item[0]), item[1]
    if isinstance(item, dict) and "kind" in item:
        return str(item["kind"]), item.get("payload", item)
    return None, None


def _get(payload, key):
    return payload.get(key) if isinstance(payload, dict) else None


def _as_int(value, fallback):
    try:
        return int(value)
    except (TypeError, ValueError):
        return fallback


def _clamp_speed(value):
    try:
        speed = float(value)
    except (TypeError, ValueError):
        return 1.0
    if speed != speed or speed <= 0:     # NaN or non-positive: never divide by it
        return 1.0
    return min(max(speed, SPEED_MIN), SPEED_MAX)
