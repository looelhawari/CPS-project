#!/usr/bin/env python3
# infra/railway/ilk/server.py (owner: WS2) — Interlocking Monitoring Service on rail-ilk:8080.
#
# WHY a separate container for a read-only view: so that "can you even reach the
# interlocking?" is its own, testable authorisation question. The SEC on
# 10.10.3.20:8080 is reachable by engineer1 AND vendor1; this service on
# 10.10.3.40:8080 is reachable by engineer1 only, enforced by PermitOpen on the
# jump host plus one additive fw2 rule (RAILWAY_CONTRACT.md section 2). Attack
# S15 is exactly the test that operator1 and vendor1 get nothing here.
#
# WHY it exposes NO POST at all: a monitoring plane that can command is not a
# monitoring plane. do_POST/do_PUT/do_PATCH/do_DELETE all answer 405 with an
# Allow header, which is a refusal an attack script can assert on, rather than
# a 404 that looks like a typo.
#
# WHY it polls instead of sharing memory: it must have no privileged channel the
# SEC does not already offer every OCC client. It reads the same public GET
# endpoints over ot_net — intra-zone switched traffic, so FW2-DROP-EGRESS and
# the "OT never initiates outbound" guarantee are untouched. Nothing here
# leaves 10.10.3.0/24.
#
# WHY GETs are served from a cache: an HTTP request here must never block on the
# SEC. The poller owns the network; the handlers read a snapshot under a lock.
#
# WHY stale data is reported as UNKNOWN and not as PASS: invariant I7 — stale
# safety state is never read as good. If the last successful poll is older than
# STALE_AFTER_S every evaluation collapses to UNKNOWN and says why.
#
# HONESTY: the pass/fail column below is this service's own re-derivation from
# the state the SEC publishes. It is a monitoring aid, not an independent safety
# channel and not a certification of anything. Where a snapshot cannot decide an
# invariant (I6 release ordering, I9 command audit) that is said plainly rather
# than guessed, and the answer is UNKNOWN.
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

SEC_BASE = os.environ.get("SEC_BASE", "http://10.10.3.20:8080")
POLL_S = float(os.environ.get("ILK_POLL_S", "2.0"))
STALE_AFTER_S = float(os.environ.get("ILK_STALE_S", "10.0"))
HTTP_TIMEOUT_S = 4.0
DECISION_CAP = 500
# The SEC's own role model: this service only ever reads, so it asks for the
# least-privileged role the SEC offers. It could ask for more; it does not.
POLL_ROLE = "viewer"

INVARIANTS = [
    ("I1", "Two trains may not occupy the same exclusive section at once"),
    ("I2", "Conflicting routes may not be reserved at once"),
    ("I3", "A route may not be set if any section on it is OCCUPIED, BLOCKED or FAULT"),
    ("I4", "A signal may not show GREEN unless its route is LOCKED, every required "
           "point is detected in position and every section ahead is CLEAR"),
    ("I5", "A point may not move while LOCKED_BY_ROUTE, nor while its protected "
           "section is occupied"),
    ("I6", "A route releases only section-by-section behind the train, after the "
           "train has fully cleared each one"),
    ("I7", "UNKNOWN or stale safety state is never read as CLEAR"),
    ("I8", "Loss of communication drives the affected movement to its most "
           "restrictive state"),
    ("I9", "A malformed, unauthorised or non-existent command is rejected and audited"),
]
RESERVED_ROUTE_STATES = ("APPROVED", "LOCKED", "ACTIVE")
NOT_CLEAR = ("OCCUPIED", "BLOCKED", "FAULT", "UNKNOWN")


def utc_now_z():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _get(obj, *names):
    """First present key out of several candidate names, else None. The SEC's
    field names are pinned by the contract for states and enums but not for
    every container, so a monitor that guesses must guess out loud."""
    if not isinstance(obj, dict):
        return None
    for name in names:
        if name in obj and obj[name] is not None:
            return obj[name]
    return None


def _index(items, key="id"):
    return {str(_get(item, key)): item for item in items or []
            if isinstance(item, dict) and _get(item, key) is not None}


class SecMirror:
    """Polls the SEC and keeps the last good snapshot. Never raises outward."""

    def __init__(self, base, stopping):
        self.base = base.rstrip("/")
        self.stopping = stopping
        self._lock = threading.Lock()
        self.state = None
        self.zones = []
        self.decisions = []
        self.topology = None
        self.last_ok_monotonic = None
        self.last_ok_ts = None
        self.last_error = None
        self.polls_ok = 0
        self.polls_failed = 0
        self.sec_tick = None
        # The SEC's own I1..I9 table, when it publishes one. Preferred over this
        # service's re-derivation so the monitor can never contradict the
        # interlocking. None means "not offered"; the fallback then applies.
        self.sec_invariants = None
        self.sec_invariants_ok = False

    # ---- network --------------------------------------------------------
    def _fetch(self, path):
        request = urllib.request.Request(self.base + path, method="GET")
        request.add_header("X-OT-Role", POLL_ROLE)
        request.add_header("Accept", "application/json")
        with urllib.request.urlopen(request, timeout=HTTP_TIMEOUT_S) as response:
            return json.load(response)

    def poll_once(self):
        try:
            state = self._fetch("/api/v1/state")
            zones = _get(self._fetch("/api/v1/zones"), "zones") or []
            log = self._fetch("/api/v1/safety-log?limit=%d" % DECISION_CAP)
            decisions = _get(log, "decisions") or []
            topology = self.topology
            if topology is None:
                # Fetched once: the topology is static by contract, and the
                # route requirements in it are what I2/I3/I4 are checked against.
                topology = self._fetch("/api/v1/topology")
            # Optional and tried every poll: a 404 here is not a poll failure,
            # it just means this SEC build does not publish the table and the
            # local derivation is used instead.
            invariants, invariants_ok = None, False
            try:
                payload = self._fetch("/api/v1/invariants")
                rows = _get(payload, "invariants")
                if isinstance(rows, list):
                    invariants, invariants_ok = rows, True
            except (urllib.error.URLError, urllib.error.HTTPError, OSError,
                    ValueError, TimeoutError):
                pass
        except (urllib.error.URLError, urllib.error.HTTPError, OSError,
                ValueError, TimeoutError) as exc:
            with self._lock:
                self.polls_failed += 1
                self.last_error = "%s: %s" % (type(exc).__name__, exc)
            return False
        with self._lock:
            self.state = state if isinstance(state, dict) else None
            self.zones = zones
            self.decisions = decisions
            self.topology = topology
            self.sec_invariants = invariants
            self.sec_invariants_ok = invariants_ok
            self.sec_tick = _get(self.state or {}, "tick")
            self.last_ok_monotonic = time.monotonic()
            self.last_ok_ts = utc_now_z()
            self.last_error = None
            self.polls_ok += 1
        return True

    def run(self):
        while not self.stopping.is_set():
            self.poll_once()
            self.stopping.wait(POLL_S)

    # ---- reads ----------------------------------------------------------
    def age_s(self):
        with self._lock:
            if self.last_ok_monotonic is None:
                return None
            return round(time.monotonic() - self.last_ok_monotonic, 2)

    def stale(self):
        age = self.age_s()
        return age is None or age > STALE_AFTER_S

    def snapshot(self):
        with self._lock:
            return (self.state, list(self.zones), list(self.decisions), self.topology)

    def invariant_mirror(self):
        with self._lock:
            if self.sec_invariants_ok and isinstance(self.sec_invariants, list):
                return list(self.sec_invariants)
            return None

    def health(self):
        with self._lock:
            return {"polls_ok": self.polls_ok, "polls_failed": self.polls_failed,
                    "last_error": self.last_error, "sec_tick": self.sec_tick,
                    "last_poll_ts": self.last_ok_ts}


class Evaluator:
    """Re-derives I1..I9 from the SEC snapshot. UNKNOWN where it cannot tell."""

    def __init__(self, state, topology, decisions):
        self.state = state or {}
        self.topology = topology or {}
        self.decisions = decisions or []
        self.sections = _index(_get(self.state, "sections") or [])
        self.signals = _index(_get(self.state, "signals") or [])
        self.points = _index(_get(self.state, "points") or [])
        self.routes = _index(_get(self.state, "routes") or [])
        self.trains = _index(_get(self.state, "trains") or [])
        self.topo_routes = _index(_get(self.topology, "routes") or [])
        self.topo_signals = _index(_get(self.topology, "signals") or [])
        self.topo_points = _index(_get(self.topology, "points") or [])

    # ---- helpers --------------------------------------------------------
    def _section_state(self, section_id):
        section = self.sections.get(section_id)
        if section is None:
            return None
        value = _get(section, "state")
        return str(value).upper() if value is not None else None

    def _route_requirements(self, route_id):
        live = self.routes.get(route_id) or {}
        topo = self.topo_routes.get(route_id) or {}
        sections = _get(live, "sections") or _get(topo, "sections") or []
        points = _get(live, "points") or _get(topo, "points") or {}
        return list(sections), dict(points) if isinstance(points, dict) else {}

    def _last_rejection(self, invariant_id):
        for decision in self.decisions:
            if not isinstance(decision, dict):
                continue
            if str(_get(decision, "invariant") or "") == invariant_id:
                return {"ts": _get(decision, "ts"),
                        "request_id": _get(decision, "request_id"),
                        "decision": _get(decision, "decision"),
                        "reasons": _get(decision, "reasons")}
        return None

    def _reserved_routes(self):
        out = []
        for route_id, route in self.routes.items():
            if str(_get(route, "state") or "").upper() in RESERVED_ROUTE_STATES:
                out.append(route_id)
        return sorted(out)

    # ---- the nine ------------------------------------------------------
    def i1(self):
        if not self.sections:
            return self._unknown("no sections in the SEC state snapshot")
        offenders = []
        measured = False
        for section_id, section in self.sections.items():
            occupants = _get(section, "occupied_by", "occupants", "trains")
            if isinstance(occupants, list):
                measured = True
                if _get(section, "exclusive") is not False and len(occupants) > 1:
                    offenders.append({"asset": section_id, "occupied_by": occupants})
        if not measured:
            # Second route to the same fact: group the trains by section.
            by_section = {}
            for train_id, train in self.trains.items():
                located = _get(train, "section", "current_section")
                if located:
                    by_section.setdefault(str(located), []).append(train_id)
                    measured = True
            for section_id, here in by_section.items():
                if len(here) > 1 and _get(self.sections.get(section_id, {}),
                                          "exclusive") is not False:
                    offenders.append({"asset": section_id, "occupied_by": sorted(here)})
        if not measured:
            return self._unknown("neither section occupancy nor train position is "
                                 "present in the snapshot")
        return self._verdict(not offenders, offenders,
                             "checked %d sections for multiple occupancy"
                             % len(self.sections))

    def i2(self):
        reserved = self._reserved_routes()
        if not reserved:
            return self._pass([], "no route is currently reserved")
        offenders = []
        for i, left in enumerate(reserved):
            left_sections, left_points = self._route_requirements(left)
            for right in reserved[i + 1:]:
                right_sections, right_points = self._route_requirements(right)
                shared = sorted(set(left_sections) & set(right_sections))
                if shared:
                    offenders.append({"asset": "%s+%s" % (left, right),
                                      "shared_sections": shared})
                opposed = sorted(p for p in set(left_points) & set(right_points)
                                 if str(left_points[p]).upper()
                                 != str(right_points[p]).upper())
                if opposed:
                    offenders.append({"asset": "%s+%s" % (left, right),
                                      "opposed_points": opposed})
        return self._verdict(not offenders, offenders,
                             "compared %d reserved routes pairwise" % len(reserved))

    def i3(self):
        reserved = self._reserved_routes()
        if not reserved:
            return self._pass([], "no route is currently reserved")
        offenders = []
        for route_id in reserved:
            sections, _points = self._route_requirements(route_id)
            if not sections:
                return self._unknown("route %s has no section list in the snapshot "
                                     "or the topology" % route_id)
            for section_id in sections:
                state = self._section_state(section_id)
                if state is None:
                    offenders.append({"asset": section_id, "route": route_id,
                                      "reason": "section unknown to the SEC"})
                elif state in ("BLOCKED", "FAULT"):
                    offenders.append({"asset": section_id, "route": route_id,
                                      "reason": "section is %s" % state})
        return self._verdict(not offenders, offenders,
                             "checked the sections of %d reserved routes for "
                             "BLOCKED/FAULT" % len(reserved))

    def i4(self):
        if not self.signals:
            return self._unknown("no signals in the SEC state snapshot")
        offenders = []
        proceeding = []
        for signal_id, signal in self.signals.items():
            aspect = str(_get(signal, "aspect") or "").upper()
            if aspect not in ("GREEN", "YELLOW"):
                continue
            proceeding.append(signal_id)
            guarded = _get(signal, "guards_section") or _get(
                self.topo_signals.get(signal_id, {}), "guards_section")
            if guarded is None:
                offenders.append({"asset": signal_id,
                                  "reason": "guards_section is not published, so a "
                                            "proceed aspect cannot be justified"})
                continue
            state = self._section_state(str(guarded))
            if state is None or state in NOT_CLEAR:
                offenders.append({"asset": signal_id,
                                  "reason": "section %s ahead is %s"
                                            % (guarded, state or "UNKNOWN")})
            holding = [r for r in self._reserved_routes()
                       if signal_id in (_get(self.routes.get(r, {}), "signals")
                                        or _get(self.topo_routes.get(r, {}), "signals")
                                        or [])]
            if not holding:
                offenders.append({"asset": signal_id,
                                  "reason": "no reserved route includes this signal"})
        return self._verdict(not offenders, offenders,
                             "checked %d signals showing a proceed aspect"
                             % len(proceeding))

    def i5(self):
        if not self.points:
            return self._unknown("no points in the SEC state snapshot")
        offenders = []
        for point_id, point in self.points.items():
            lock = str(_get(point, "lock") or "").upper()
            position = str(_get(point, "position") or "UNKNOWN").upper()
            if lock in ("LOCKED_BY_ROUTE", "LOCKED_MAINTENANCE") \
                    and position == "TRANSITIONING":
                offenders.append({"asset": point_id,
                                  "reason": "point is %s yet TRANSITIONING" % lock})
            protects = _get(point, "protects") or _get(
                self.topo_points.get(point_id, {}), "protects") or []
            if position == "TRANSITIONING":
                for section_id in protects:
                    if self._section_state(str(section_id)) == "OCCUPIED":
                        offenders.append({"asset": point_id,
                                          "reason": "moving while protected section "
                                                    "%s is OCCUPIED" % section_id})
        return self._verdict(not offenders, offenders,
                             "checked %d points for movement under lock or over an "
                             "occupied section" % len(self.points))

    def i6(self):
        # Release ordering is a property of a sequence of ticks, not of one
        # snapshot. Saying PASS here would be a guess dressed as a measurement.
        return self._unknown(
            "sequential release cannot be decided from a single snapshot; the SEC "
            "safety log is the evidence for I6",
            last_rejection=self._last_rejection("I6"))

    def i7(self):
        unknown_assets = []
        for name, collection in (("section", self.sections), ("signal", self.signals),
                                 ("point", self.points)):
            for asset_id, asset in collection.items():
                value = str(_get(asset, "state") or _get(asset, "position")
                            or _get(asset, "aspect") or "").upper()
                if value == "UNKNOWN":
                    unknown_assets.append({"asset": asset_id, "kind": name})
        # Holding UNKNOWN is legal. Reserving a route *over* UNKNOWN is not.
        offenders = []
        for route_id in self._reserved_routes():
            sections, _points = self._route_requirements(route_id)
            for section_id in sections:
                if self._section_state(section_id) == "UNKNOWN":
                    offenders.append({"asset": section_id, "route": route_id,
                                      "reason": "reserved route crosses a section "
                                                "whose state is UNKNOWN"})
        result = self._verdict(not offenders, offenders,
                               "%d assets currently report UNKNOWN; none of them is "
                               "under a reserved route"
                               % len(unknown_assets))
        result["unknown_assets"] = unknown_assets
        return result

    def i8(self):
        if not self.trains:
            return self._unknown("no trains in the SEC state snapshot")
        lost = [t for t, train in self.trains.items()
                if str(_get(train, "status") or "").upper()
                in ("COMMUNICATION_LOST", "COMMS_LOST")]
        if not lost:
            return self._pass([], "no train is reporting loss of communication")
        offenders = []
        for train_id in lost:
            train = self.trains[train_id]
            located = _get(train, "section", "current_section")
            zone = _get(self.sections.get(str(located), {}), "zone")
            if zone is None:
                offenders.append({"asset": train_id,
                                  "reason": "cannot resolve the train's zone, so the "
                                            "restrictive state cannot be confirmed"})
                continue
            permissive = [s for s, signal in self.signals.items()
                          if _get(signal, "zone") == zone
                          and str(_get(signal, "aspect") or "").upper()
                          in ("GREEN", "YELLOW")]
            if permissive:
                offenders.append({"asset": train_id,
                                  "reason": "zone %s still shows proceed aspects: %s"
                                            % (zone, ", ".join(sorted(permissive)))})
        return self._verdict(not offenders, offenders,
                             "checked %d train(s) reporting COMMUNICATION_LOST"
                             % len(lost))

    def i9(self):
        # The audit trail for I9 is the SEC's JSONL file, which reaches the SIEM
        # by read-only volume and is deliberately NOT exposed on the network.
        # This service can only see the I9 decisions the SEC publishes in its
        # safety log, so that is all it claims.
        i9_decisions = [d for d in self.decisions
                        if isinstance(d, dict)
                        and str(_get(d, "invariant") or "") == "I9"]
        return {"status": "UNKNOWN",
                "basis": "command audit is verified at the SEC (JSONL -> SIEM by "
                         "read-only volume), not over the network; this service sees "
                         "only the %d I9 decision(s) in the published safety log"
                         % len(i9_decisions),
                "offenders": [],
                "last_rejection": self._last_rejection("I9")}

    # ---- result shapes --------------------------------------------------
    def _verdict(self, ok, offenders, basis):
        return {"status": "PASS" if ok else "FAIL", "basis": basis,
                "offenders": offenders}

    def _pass(self, offenders, basis):
        return {"status": "PASS", "basis": basis, "offenders": offenders}

    @staticmethod
    def _unknown(basis, last_rejection=None):
        result = {"status": "UNKNOWN", "basis": basis, "offenders": []}
        if last_rejection is not None:
            result["last_rejection"] = last_rejection
        return result

    def evaluate_all(self):
        rows = []
        for invariant_id, text in INVARIANTS:
            method = getattr(self, invariant_id.lower())
            try:
                result = method()
            except Exception as exc:              # noqa: BLE001 - never 500 here
                result = self._unknown("evaluation raised %s: %s"
                                       % (type(exc).__name__, exc))
            row = {"id": invariant_id, "invariant": text}
            row.update(result)
            row.setdefault("last_rejection", self._last_rejection(invariant_id))
            rows.append(row)
        return rows


class Ilk:
    def __init__(self, mirror):
        self.mirror = mirror
        self.started = time.monotonic()

    def uptime_s(self):
        return int(time.monotonic() - self.started)

    def healthz(self, query):
        health = self.mirror.health()
        return 200, {"ok": True, "uptime_s": self.uptime_s(),
                     "sec_base": self.mirror.base,
                     "sec_reachable": not self.mirror.stale(),
                     "last_poll_age_s": self.mirror.age_s(),
                     "sec_tick": health["sec_tick"],
                     "polls_ok": health["polls_ok"],
                     "polls_failed": health["polls_failed"],
                     "last_error": health["last_error"],
                     "ts": utc_now_z()}

    def zones(self, query):
        state, zones, _decisions, _topology = self.mirror.snapshot()
        return 200, {"zones": zones, "count": len(zones),
                     "sec_tick": _get(state or {}, "tick"),
                     "sim_time": _get(state or {}, "sim_time"),
                     "stale": self.mirror.stale(),
                     "last_poll_age_s": self.mirror.age_s(),
                     "ts": utc_now_z()}

    def invariants(self, query):
        state, _zones, decisions, topology = self.mirror.snapshot()
        stale = self.mirror.stale()
        mirrored = None if stale else self.mirror.invariant_mirror()
        if mirrored is not None:
            # The interlocking's own table, mirrored verbatim. Preferred over the
            # local derivation precisely so this service cannot contradict it.
            counts = {}
            for row in mirrored:
                key = str(_get(row, "status", "state", "result") or "UNKNOWN").upper()
                counts[key] = counts.get(key, 0) + 1
            return 200, {"invariants": mirrored, "count": len(mirrored),
                         "summary": counts, "stale": False,
                         "source": "sec-engine",
                         "last_poll_age_s": self.mirror.age_s(),
                         "sec_tick": _get(state or {}, "tick"),
                         "sim_time": _get(state or {}, "sim_time"),
                         "note": "mirrored verbatim from the SEC's own invariant "
                                 "table (GET /api/v1/invariants). No certification "
                                 "is claimed.",
                         "ts": utc_now_z()}
        if stale or state is None:
            # I7: stale state is never read as good. Every row is UNKNOWN, and
            # the reason is the staleness itself.
            reason = ("the SEC has not been polled successfully for %s s (threshold "
                      "%s s)" % (self.mirror.age_s(), STALE_AFTER_S)
                      if state is not None else
                      "no successful poll of the SEC yet")
            rows = [{"id": i, "invariant": text, "status": "UNKNOWN",
                     "basis": reason, "offenders": [], "last_rejection": None}
                    for i, text in INVARIANTS]
        else:
            rows = Evaluator(state, topology, decisions).evaluate_all()
        counts = {"PASS": 0, "FAIL": 0, "UNKNOWN": 0}
        for row in rows:
            counts[row["status"]] = counts.get(row["status"], 0) + 1
        return 200, {"invariants": rows, "count": len(rows), "summary": counts,
                     "stale": stale, "last_poll_age_s": self.mirror.age_s(),
                     "source": "ilk-derived",
                     "sec_tick": _get(state or {}, "tick"),
                     "sim_time": _get(state or {}, "sim_time"),
                     "note": "status is this service's re-derivation from the state "
                             "the SEC publishes. It is a monitoring aid, not an "
                             "independent safety channel, and no certification is "
                             "claimed. UNKNOWN means the snapshot cannot decide it.",
                     "ts": utc_now_z()}

    def decisions(self, query):
        _state, _zones, decisions, _topology = self.mirror.snapshot()
        limit = 200
        raw = query.get("limit")
        if raw is not None and str(raw).strip():
            try:
                limit = max(1, min(DECISION_CAP, int(str(raw).strip())))
            except ValueError:
                return 400, {"error": "BAD_REQUEST", "status": 400,
                             "message": "query parameter 'limit' must be an integer",
                             "ts": utc_now_z()}
        shown = decisions[:limit]
        return 200, {"decisions": shown, "count": len(shown), "limit": limit,
                     "available": len(decisions),
                     "stale": self.mirror.stale(),
                     "last_poll_age_s": self.mirror.age_s(),
                     "source": self.mirror.base + "/api/v1/safety-log",
                     "ts": utc_now_z()}


ROUTES = {
    "/healthz": "healthz",
    "/ilk/zones": "zones",
    "/ilk/invariants": "invariants",
    "/ilk/decisions": "decisions",
}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "RAIL-ILK"
    sys_version = ""

    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        self._serve(False)

    def do_HEAD(self):
        self._serve(True)

    # Read-only by construction: there is no command path to reach.
    def do_POST(self):
        self._refuse("POST")

    def do_PUT(self):
        self._refuse("PUT")

    def do_PATCH(self):
        self._refuse("PATCH")

    def do_DELETE(self):
        self._refuse("DELETE")

    def _refuse(self, method):
        self._send(405, {"error": "METHOD_NOT_ALLOWED", "status": 405,
                         "message": "the Interlocking Monitoring Service is read-only; "
                                    "%s is not available on any path" % method,
                         "allow": ["GET", "HEAD"], "ts": utc_now_z()},
                   {"Allow": "GET, HEAD"})
        print("[rail-ilk] refused %s %s from %s (read-only service)"
              % (method, self.path, self.client_address[0] if self.client_address
                 else "-"), file=sys.stderr, flush=True)

    def _serve(self, head_only):
        parsed = urlparse(self.path)
        path = parsed.path or "/"
        if len(path) > 1 and path.endswith("/"):
            path = path.rstrip("/") or "/"
        query = {k: v[0] for k, v in parse_qs(parsed.query,
                                              keep_blank_values=True).items()}
        name = ROUTES.get(path)
        if name is None:
            self._send(404, {"error": "NOT_FOUND", "status": 404,
                             "message": "no such endpoint: %s" % path,
                             "endpoints": sorted(ROUTES), "ts": utc_now_z()},
                       head_only=head_only)
            return
        try:
            status, payload = getattr(self.server.app, name)(query)
        except Exception as exc:                  # noqa: BLE001
            import traceback
            traceback.print_exc()
            status = 500
            payload = {"error": "INTERNAL", "status": 500,
                       "message": "%s: %s" % (type(exc).__name__, exc),
                       "ts": utc_now_z()}
        self._send(status, payload, head_only=head_only)

    def _send(self, status, payload, headers=None, head_only=False):
        body = json.dumps(payload, separators=(",", ":"),
                          default=str).encode("utf-8") + b"\n"
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            for key, value in (headers or {}).items():
                self.send_header(key, value)
            self.end_headers()
            if not head_only:
                self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self.close_connection = True


def main():
    bind = os.environ.get("ILK_BIND", "0.0.0.0")
    port = int(os.environ.get("ILK_PORT", "8080"))
    host = urlparse(SEC_BASE).hostname or ""
    if not host.startswith("10.10.3.") and host not in ("127.0.0.1", "localhost"):
        # Not a hard failure (SEC_BASE is operator-set), but it is said loudly:
        # polling anything outside ot_net would be OT-initiated egress, which
        # FW2-DROP-EGRESS exists to prevent.
        print("[rail-ilk] WARNING: SEC_BASE host %r is not in ot_net (10.10.3.0/24). "
              "This service is only ever meant to poll intra-zone." % host,
              file=sys.stderr, flush=True)
    stopping = threading.Event()
    mirror = SecMirror(SEC_BASE, stopping)
    poller = threading.Thread(target=mirror.run, name="ilk-poller", daemon=True)
    poller.start()
    server = ThreadingHTTPServer((bind, port), Handler)
    server.daemon_threads = True
    server.app = Ilk(mirror)
    print("[rail-ilk] Interlocking Monitoring Service on %s:%d — read-only, polling "
          "%s every %.1fs as role '%s'" % (bind, port, SEC_BASE, POLL_S, POLL_ROLE),
          flush=True)

    def shutdown(*_a):
        stopping.set()
        threading.Thread(target=server.shutdown, daemon=True).start()

    import signal as signal_module
    for signame in ("SIGTERM", "SIGINT"):
        signum = getattr(signal_module, signame, None)
        if signum is None:
            continue
        try:
            signal_module.signal(signum, shutdown)
        except (ValueError, OSError):
            pass
    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        pass
    finally:
        stopping.set()
        server.server_close()
        print("[rail-ilk] stopped", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
