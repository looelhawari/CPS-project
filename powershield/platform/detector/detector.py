"""Detection engine — process-aware layer.

What makes this different from a normal SIEM rule
-------------------------------------------------
A conventional rule can tell you that *a control command happened*. It cannot
tell you whether that command made **engineering sense**. This engine joins the
cyber event stream to the state of the electrical twin at the moment of the
event, and asks the question a substation engineer would ask:

    "A breaker just opened. Was there a fault? Did any protection element pick
     up? Did a relay actually trip? If the answer to all three is no, then
     nothing in the power system asked for that breaker to open."

An opening with no electrical cause is the signature of process manipulation
(MITRE ATT&CK for ICS T0855 Unauthorized Command Message, T0831 Manipulation of
Control) — and it is invisible to a rule that only sees the network.

Rules implemented
-----------------
* ``PS-PROC-001`` breaker opened with no electrical cause            (process_aware)
* ``PS-PROC-002`` breaker command attributed to protection, but no relay tripped
                  — i.e. a forged ``source=protection`` command       (process_aware)
* ``PS-PROC-003`` protection relay tripped but the breaker did not open
                  — failure to clear, or a blocked trip               (process_aware)
* ``PS-ATOM-001`` the Safety Guard denied a forbidden action — something tried
                  to drive the process through the security platform  (atomic)

Deliberate limits, stated rather than hidden
--------------------------------------------
* **These rules cannot tell an attacker from a maintenance crew.** PS-PROC-001
  fires on a breaker opening with no electrical cause — which is exactly what a
  legitimate operator switching for maintenance also looks like from here. The
  missing input is authorization context (who was authenticated, through which
  session, holding which just-in-time grant), which arrives with the identity
  plane in phase 5. Until then this rule's precision on an operational system
  would be poor, and no precision figure should be quoted for it.
* **Judgement is deferred by ``PS_JUDGE_DELAY_S`` (default 20 s)** and that delay
  is part of these rules' detection latency. It must be included in any reported
  MTTD, not subtracted from it.
* **Parked judgements live in memory only.** A detector restart loses any
  breaker-opening still inside its deferral window, so that opening is never
  judged. The cursor survives a restart; the pending queue does not.
* The correlation window is wall-clock and the twin ticks at 2 Hz, so a trip and
  its breaker operation can legitimately be a tick apart. The window
  (``PS_CAUSE_WINDOW_S``, default 15 s) is generous on purpose: a false negative
  here is far cheaper than crying wolf at every protection operation. The cost
  of that choice is that an attacker who opens a breaker within the window of a
  genuine, unrelated trip on the same breaker would be masked. That is a real
  gap, not a solved problem.
* These rules are evaluated on events, so they inherit the collector's latency
  (~1 s poll). Reported detection latency must include it.
* This engine only detects. It cannot operate anything: every response it asks
  for goes through the platform's Safety Guard, which will refuse anything that
  touches the process — including the "obvious" fix of closing the breaker back.
"""

from __future__ import annotations

import datetime as dt
import json
import logging
import os
import time
import urllib.error
import urllib.request
from collections import deque

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("ps-detector")

BACKEND = os.environ.get("PS_BACKEND_URL", "http://ps-backend:9000").rstrip("/")
STATE_PATH = os.environ.get("PS_STATE_PATH", "/state/cursor.json")
POLL_S = float(os.environ.get("PS_POLL_S", "1.0"))
BATCH = int(os.environ.get("PS_BATCH", "200"))
HTTP_TIMEOUT = float(os.environ.get("PS_HTTP_TIMEOUT", "5.0"))
# How long a protection trip "explains" a breaker operation on the same breaker.
CAUSE_WINDOW_S = float(os.environ.get("PS_CAUSE_WINDOW_S", "15.0"))
# How long to wait for a breaker to actually open after a trip before alarming.
# Must exceed CAUSE_WINDOW_S or a trip whose open is still in flight alarms.
CLEAR_TIMEOUT_S = float(os.environ.get("PS_CLEAR_TIMEOUT_S", "20.0"))
# How long to hold a breaker-open before judging it. See PENDING below.
JUDGE_DELAY_S = float(os.environ.get("PS_JUDGE_DELAY_S", "20.0"))
RESPOND = os.environ.get("PS_AUTO_RESPOND", "1") not in ("0", "false", "False")

STATS = {"events_seen": 0, "detections": 0, "actions_requested": 0, "errors": 0}


# ---------------------------------------------------------------------------
# HTTP (stdlib)
# ---------------------------------------------------------------------------
def _get(path: str) -> dict | None:
    try:
        with urllib.request.urlopen(BACKEND + path, timeout=HTTP_TIMEOUT) as r:  # noqa: S310
            return json.loads(r.read().decode("utf-8"))
    except (urllib.error.URLError, OSError, ValueError, TimeoutError) as exc:
        log.warning("GET %s failed: %r", path, exc)
        STATS["errors"] += 1
        return None


def _post(path: str, payload: dict) -> dict | None:
    req = urllib.request.Request(  # noqa: S310
        BACKEND + path,
        data=json.dumps(payload, default=str).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as r:  # noqa: S310
            body = r.read().decode("utf-8")
            return json.loads(body) if body.strip() else {}
    except urllib.error.HTTPError as exc:
        log.warning("POST %s -> HTTP %s: %s", path, exc.code, exc.read()[:400])
        STATS["errors"] += 1
        return None
    except (urllib.error.URLError, OSError, ValueError, TimeoutError) as exc:
        log.warning("POST %s failed: %r", path, exc)
        STATS["errors"] += 1
        return None


def _load_cursor() -> int:
    try:
        with open(STATE_PATH, encoding="utf-8") as fh:
            return int(json.load(fh).get("after_id", 0))
    except (OSError, ValueError, AttributeError):
        return 0


def _save_cursor(after_id: int) -> None:
    try:
        os.makedirs(os.path.dirname(STATE_PATH) or ".", exist_ok=True)
        tmp = STATE_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump({"after_id": after_id}, fh)
        os.replace(tmp, STATE_PATH)
    except OSError as exc:
        log.warning("cursor not persisted: %r", exc)


def _parse_ts(value: str | None) -> dt.datetime:
    if not value:
        return dt.datetime.now(dt.timezone.utc)
    try:
        ts = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return dt.datetime.now(dt.timezone.utc)
    return ts if ts.tzinfo else ts.replace(tzinfo=dt.timezone.utc)


# ---------------------------------------------------------------------------
# Short-term memory: recent protection activity, per breaker
# ---------------------------------------------------------------------------
class ProtectionMemory:
    """Recent trips and opens, keyed by breaker.

    Both directions of the trip/open pairing are remembered, because the two
    events come from DIFFERENT producers writing to DIFFERENT files, and the
    collector reads those files in glob order. A breaker-open can therefore be
    ingested *before* the trip that caused it. Matching in only one direction
    produced two high-severity false positives on a textbook fault clearance:
    PS-PROC-002 because the trip was not yet in memory, then PS-PROC-003 because
    the open had already been consumed before the trip armed the clearance
    watch. Memory is now symmetric, and the judgement itself is deferred (see
    `PENDING` below) so late corroboration still counts.
    """

    def __init__(self) -> None:
        self.trips: dict[str, dt.datetime] = {}          # breaker -> last trip ts
        self.trip_relay: dict[str, str] = {}             # breaker -> relay id
        self.opens: dict[str, dt.datetime] = {}          # breaker -> last open ts
        self.awaiting_clear: dict[str, dt.datetime] = {} # breaker -> trip ts
        self.alarmed_clear: set[str] = set()
        self.recent = deque(maxlen=500)

    def record_trip(self, breaker: str, relay: str, ts: dt.datetime) -> None:
        self.trips[breaker] = ts
        self.trip_relay[breaker] = relay
        self.alarmed_clear.discard(breaker)
        self.recent.append(("trip", breaker, relay, ts))
        # Only arm the failure-to-clear watch if we have NOT already seen this
        # breaker open near this trip. Out-of-order arrival is normal.
        prior_open = self.opens.get(breaker)
        if prior_open is not None and abs((prior_open - ts).total_seconds()) <= CAUSE_WINDOW_S:
            return
        self.awaiting_clear[breaker] = ts

    def record_open(self, breaker: str, ts: dt.datetime) -> None:
        self.opens[breaker] = ts
        self.awaiting_clear.pop(breaker, None)
        self.alarmed_clear.discard(breaker)
        self.recent.append(("open", breaker, None, ts))

    def explained_by_trip(self, breaker: str, ts: dt.datetime) -> tuple[bool, str | None, float | None]:
        trip_ts = self.trips.get(breaker)
        if trip_ts is None:
            return False, None, None
        age = abs((ts - trip_ts).total_seconds())
        if age <= CAUSE_WINDOW_S:
            return True, self.trip_relay.get(breaker), age
        return False, self.trip_relay.get(breaker), age

    def overdue_clearances(self, now: dt.datetime) -> list[tuple[str, str, float]]:
        out = []
        for breaker, trip_ts in list(self.awaiting_clear.items()):
            age = (now - trip_ts).total_seconds()
            if age >= CLEAR_TIMEOUT_S and breaker not in self.alarmed_clear:
                self.alarmed_clear.add(breaker)
                out.append((breaker, self.trip_relay.get(breaker, "unknown"), age))
        return out


MEM = ProtectionMemory()

# Breaker-open judgements waiting for corroborating evidence to arrive.
#
# Why defer at all: the rules decide that a breaker opening had no electrical
# cause. "No cause" is the ABSENCE of evidence, and absence can never be
# established from a single event the instant it arrives — the trip that
# explains it may still be in another producer's file, or in the next collector
# poll. Judging immediately is how a textbook fault clearance became a
# severity-95 "forged command" alert.
#
# So each open is parked for PS_JUDGE_DELAY_S and judged afterwards, once all
# plausibly-corroborating events have had time to land. The cost is real and
# must be reported: this delay is part of the detection latency for these rules
# and has to be included in any MTTD figure, not quietly subtracted from it.
PENDING: list[dict] = []


# ---------------------------------------------------------------------------
# Response: a Tier-1, cyber-only playbook
# ---------------------------------------------------------------------------
def _run_playbook(incident_id: int | None, asset_id: str | None, summary: str) -> None:
    """Request the evidence-and-notify playbook.

    Every one of these is Tier 1: reversible, confined to the cyber plane, and
    useless to an attacker. Note what is NOT here: nothing closes the breaker,
    nothing resets the relay, nothing changes a protection setting. Those are in
    the Safety Guard's FORBIDDEN_ACTIONS and would be refused if requested, by
    this engine or by anything else.
    """
    if not RESPOND:
        return
    requests = [
        {
            "action_type": "snapshot_evidence",
            "target": {"asset_id": asset_id, "window_minutes": 10},
            "playbook": "PB-PROC-EVIDENCE",
        },
        {
            "action_type": "notify_operator",
            "target": {
                "asset_id": asset_id,
                "severity": 80,
                "message": f"PowerShield: {summary}",
            },
            "playbook": "PB-PROC-EVIDENCE",
        },
    ]
    for req in requests:
        req["incident_id"] = incident_id
        req["requested_by"] = "ps-detector"
        res = _post("/api/v1/actions", req)
        STATS["actions_requested"] += 1
        if res:
            log.info(
                "action %s -> status=%s tier=%s verdict=%s",
                req["action_type"], res.get("status"), res.get("tier"),
                (res.get("safety") or {}).get("verdict"),
            )


def _emit_detection(det: dict, correlation_id: str | None, asset_id: str | None) -> None:
    res = _post("/api/v1/detections", det)
    if res is None:
        return
    STATS["detections"] += 1
    log.warning(
        "DETECTION %s -> incident %s (severity %s, stage %s)",
        det["rule_id"], res.get("incident_id"), res.get("incident_severity"),
        res.get("kill_chain_stage"),
    )
    _run_playbook(res.get("incident_id"), asset_id, det["description"])


# ---------------------------------------------------------------------------
# The rules
# ---------------------------------------------------------------------------
def evaluate(ev: dict) -> None:
    category = ev.get("category")
    action = ev.get("action")
    detail = ev.get("detail") or {}
    ctx = ev.get("process_context") or {}
    ts = _parse_ts(ev.get("ts"))

    # --- learn: protection trips ------------------------------------------
    if category == "process" and action == "protection_trip":
        breaker = detail.get("breaker")
        if breaker:
            MEM.record_trip(breaker, ev.get("asset_id") or "unknown", ts)
        return

    # --- PS-ATOM-001: the platform itself was used as an attack path --------
    if category == "response" and action == "safety_deny":
        requested = detail.get("requested_action")
        corr = ev.get("correlation_id") or f"safetydeny-{ev.get('id') or ts.timestamp()}"
        _emit_detection(
            {
                "ts": ev.get("ts"),
                "rule_id": "PS-ATOM-001",
                "rule_name": "Forbidden response action blocked by Safety Guard",
                "layer": "atomic",
                "severity": 75,
                "confidence": 95,
                "asset_id": ev.get("asset_id"),
                "description": (
                    f"A response action '{requested}' was requested and refused by the "
                    "Safety Guard. Nothing reached the process, but something attempted "
                    "to drive the power system through the security platform."
                ),
                "evidence": {
                    "event_id": ev.get("id"),
                    "event_uid": ev.get("event_uid"),
                    "requested_action": requested,
                    "reasons": detail.get("reasons"),
                    "policy_version": detail.get("policy_version"),
                },
                "labels": {
                    "kill_chain_stage": "impair_process_control",
                    "mitre_ics": ["T0855"],
                    "iec62443": ["SR 5.1", "SR 7.6"],
                    "prevented": True,
                },
                "correlation_id": corr,
            },
            corr,
            ev.get("asset_id"),
        )
        return

    # --- breaker state changes --------------------------------------------
    if not (category == "process" and action == "breaker_state_change"):
        return

    breaker = ev.get("asset_id") or detail.get("breaker") or "unknown"
    closed = detail.get("closed")
    source = str(detail.get("source") or "unknown").lower()

    if closed is not False:
        # A close is an operator/restoration action. Out of scope for the slice,
        # and noted as a gap: an attacker *closing* a breaker onto a fault is a
        # real scenario that these rules do not yet cover.
        return

    MEM.record_open(breaker, ts)

    # Park it. Judgement happens in judge_pending() once corroborating evidence
    # has had time to arrive from the other producers.
    PENDING.append(
        {
            "due": time.monotonic() + JUDGE_DELAY_S,
            "breaker": breaker,
            "ts": ts,
            "source": source,
            "ctx": ctx,
            "detail": detail,
            "event_id": ev.get("id"),
            "event_uid": ev.get("event_uid"),
            "correlation_id": ev.get("correlation_id"),
        }
    )
    log.info(
        "breaker %s opened (source=%s) - deferring judgement %.0fs for corroboration",
        breaker, source, JUDGE_DELAY_S,
    )


def _judge_open(item: dict) -> None:
    """Decide, after the deferral, whether this opening had an electrical cause."""
    breaker = item["breaker"]
    ts = item["ts"]
    source = item["source"]
    ctx = item["ctx"] or {}
    detail = item["detail"] or {}

    fault_active = bool(ctx.get("fault_active"))
    pickup = list(ctx.get("protection_pickup") or [])
    tripped = list(ctx.get("protection_tripped") or [])
    explained, relay, age = MEM.explained_by_trip(breaker, ts)
    corr = item.get("correlation_id") or f"breaker-{breaker}-{int(ts.timestamp())}"

    evidence = {
        "event_id": item.get("event_id"),
        "event_uid": item.get("event_uid"),
        "judged_after_s": JUDGE_DELAY_S,
        "breaker": breaker,
        "claimed_source": source,
        "fault_active_at_event": fault_active,
        "protection_picked_up": pickup,
        "protection_tripped": tripped,
        "matching_trip_relay": relay,
        "seconds_since_trip": None if age is None else round(age, 3),
        "cause_window_s": CAUSE_WINDOW_S,
        "reason_given": detail.get("reason"),
    }

    # PS-PROC-002: the command claims protection origin, but no relay tripped.
    if source == "protection" and not explained:
        _emit_detection(
            {
                "ts": ts.isoformat(),
                "rule_id": "PS-PROC-002",
                "rule_name": "Breaker command forged as protection-originated",
                "layer": "process_aware",
                "severity": 95,
                "confidence": 90,
                "asset_id": breaker,
                "description": (
                    f"Breaker {breaker} was opened by a command attributed to protection, "
                    f"but no relay trip for {breaker} was observed within {CAUSE_WINDOW_S:.0f} s. "
                    "A command impersonating the protection system is not an operational error."
                ),
                "evidence": evidence,
                "labels": {
                    "kill_chain_stage": "impair_process_control",
                    "mitre_ics": ["T0855", "T0831", "T0814"],
                    "iec62443": ["SR 1.1", "SR 3.1"],
                },
                "correlation_id": corr,
            },
            corr,
            breaker,
        )
        return

    # PS-PROC-001: opened with no electrical cause whatsoever.
    if not explained and not fault_active and not pickup and not tripped:
        _emit_detection(
            {
                "ts": ts.isoformat(),
                "rule_id": "PS-PROC-001",
                "rule_name": "Breaker opened with no electrical cause",
                "layer": "process_aware",
                "severity": 90,
                "confidence": 85,
                "asset_id": breaker,
                "description": (
                    f"Breaker {breaker} opened (source claimed: '{source}') with no fault "
                    "active, no protection element picked up and no relay trip. Nothing in "
                    "the power system asked for this breaker to open."
                ),
                "evidence": evidence,
                "labels": {
                    "kill_chain_stage": "impair_process_control",
                    "mitre_ics": ["T0855", "T0831"],
                    "iec62443": ["SR 1.1", "SR 3.1", "SR 5.1"],
                },
                "correlation_id": corr,
            },
            corr,
            breaker,
        )
        return

    log.info(
        "breaker %s opened and is explained (relay=%s, %.2fs ago, fault=%s) - no detection",
        breaker, relay, age if age is not None else -1.0, fault_active,
    )


def judge_pending() -> None:
    """Judge parked breaker-openings whose deferral has elapsed."""
    if not PENDING:
        return
    now = time.monotonic()
    due = [i for i in PENDING if i["due"] <= now]
    if not due:
        return
    PENDING[:] = [i for i in PENDING if i["due"] > now]
    for item in due:
        try:
            _judge_open(item)
        except Exception:
            log.exception("judging breaker %s failed", item.get("breaker"))
            STATS["errors"] += 1


def check_overdue() -> None:
    """PS-PROC-003: a relay tripped but the breaker never opened."""
    now = dt.datetime.now(dt.timezone.utc)
    for breaker, relay, age in MEM.overdue_clearances(now):
        corr = f"failtoclear-{breaker}-{int(now.timestamp())}"
        _emit_detection(
            {
                "ts": now.isoformat(),
                "rule_id": "PS-PROC-003",
                "rule_name": "Protection tripped but breaker did not open",
                "layer": "process_aware",
                "severity": 85,
                "confidence": 70,
                "asset_id": breaker,
                "description": (
                    f"Relay {relay} tripped for breaker {breaker} but no open was observed "
                    f"after {age:.1f} s. Either the trip was blocked or the breaker failed "
                    "to operate; both leave a fault on the system."
                ),
                "evidence": {
                    "breaker": breaker,
                    "relay": relay,
                    "seconds_since_trip": round(age, 2),
                    "clear_timeout_s": CLEAR_TIMEOUT_S,
                    "note": (
                        "This can also be a genuine equipment failure. It is reported as a "
                        "process anomaly, not asserted to be an attack."
                    ),
                },
                "labels": {
                    "kill_chain_stage": "inhibit_response_function",
                    "mitre_ics": ["T0803", "T0878"],
                    "iec62443": ["SR 3.1"],
                },
                "correlation_id": corr,
            },
            corr,
            breaker,
        )


def main() -> None:
    log.info(
        "detector starting: backend=%s cause_window=%.1fs clear_timeout=%.1fs "
        "judge_delay=%.1fs respond=%s",
        BACKEND, CAUSE_WINDOW_S, CLEAR_TIMEOUT_S, JUDGE_DELAY_S, RESPOND,
    )
    if CLEAR_TIMEOUT_S <= CAUSE_WINDOW_S:
        log.warning(
            "PS_CLEAR_TIMEOUT_S (%.1f) <= PS_CAUSE_WINDOW_S (%.1f): a trip whose "
            "breaker-open is still in flight will raise a false PS-PROC-003",
            CLEAR_TIMEOUT_S, CAUSE_WINDOW_S,
        )
    cursor = _load_cursor()
    log.info("resuming from event cursor %d", cursor)
    last_report = time.monotonic()

    while True:
        time.sleep(POLL_S)
        page = _get(f"/api/v1/events?after_id={cursor}&limit={BATCH}")
        if page is None:
            continue
        events = page.get("events") or []
        # Sort the batch into event-time order before evaluating. The page comes
        # back in insertion order, and insertion order is NOT causal order: the
        # producers write to separate files and the collector reads them in glob
        # order, so an effect can be inserted before its cause. Sorting here is
        # cheap insurance; the deferred judgement in judge_pending() is what
        # actually makes the rules correct across polls.
        events.sort(key=lambda e: (_parse_ts(e.get("ts")), e.get("id") or 0))
        for ev in events:
            STATS["events_seen"] += 1
            try:
                evaluate(ev)
            except Exception:
                log.exception("rule evaluation failed for event %s", ev.get("id"))
                STATS["errors"] += 1
        if events:
            cursor = page.get("cursor") or cursor
            _save_cursor(cursor)

        for step in (judge_pending, check_overdue):
            try:
                step()
            except Exception:
                log.exception("%s failed", step.__name__)
                STATS["errors"] += 1

        if time.monotonic() - last_report >= 60:
            last_report = time.monotonic()
            log.info("stats %s cursor=%d pending=%d", STATS, cursor, len(PENDING))


if __name__ == "__main__":
    main()
