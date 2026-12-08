#!/usr/bin/env python3
# infra/railway/api/server.py (owner: WS2) — the SEC: REST + SSE front end on plc:8080.
#
# WHY this file is transport only: the Signalling Equipment Controller replaces
# tank_sim.py in the `plc` slot (RAILWAY_CONTRACT.md section 2) and is the only
# writable surface of the railway lab. The safety authority is WS1's engine; the
# job here is to make sure the engine is only ever asked a well-formed question
# by a caller allowed to ask it, and that the answer — approval or refusal — is
# recorded. Nothing in this file decides whether a train may move.
#
# WHY stdlib http.server and nothing else: contract section 3 and the Phase 0
# finding that this repo has no build step anywhere. Same shape as
# infra/fwpanel/app.py: BaseHTTPRequestHandler, a threading server, json. Adding
# Flask would add a package index to an air-gapped OT image for no gain.
#
# WHY a 409 is not an error: the interlocking refusing a route is the system
# working. It is returned with the verdict object as the body and audited as a
# safety decision with its invariant id, never as a 5xx and never as a stack
# trace. The only 5xx this server emits is a genuine fault in itself.
#
# WHY the status codes are pinned (contract section 6): 400 malformed, 403 role
# (audited as I9), 404 unknown asset, 409 interlocking rejection + verdict body,
# 422 bad enum value. Plus 405 for the wrong method on a real path and 413 for a
# body over the 64 KiB cap, because calling either of those "malformed" is a lie.
#
# Response shapes, so the OCC (WS3/WS4) can code against them:
#   collection endpoints -> {"<plural>": [...], "count": N, "ts": "...Z"}
#   detail endpoints     -> the asset object itself, unwrapped
#   command endpoints    -> the engine's verdict object, unwrapped
#   errors               -> {"error": CODE, "message": ..., "status": N, ...}
import argparse
import json
import os
import queue
import re
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

from . import roles
from . import validate as V
from .audit import AuditLog, utc_now_z
from .driver import TICK_MS, EventRelay, SimDriver, SseHub
from .validate import ApiError

API = "/api/v1"
STREAM_PATH = API + "/stream"
HEARTBEAT_S = 15.0          # proxies hold an idle event-stream open this long
DEFAULT_TOPOLOGY = "/opt/sec/topology/network.json"
DEFAULT_PORT = 8080
# Asset ids in network.json are of the form T_CEN_P1 / SG_VIA_W / rq-000147.
ID = r"([A-Za-z0-9_.:-]{1,64})"


def load_engine_class():
    """Import WS1's engine. Returns (Engine, implementation_name).

    The development stub is only ever imported when SEC_ENGINE is set to it
    explicitly, so a production container cannot reach it by accident.
    """
    impl = (os.environ.get("SEC_ENGINE") or "").strip().lower()
    if impl in ("devstub", "stub"):
        from ._devstub import Engine          # DEVELOPMENT ONLY - see _devstub.py
        print("[sec] *** DEVELOPMENT STUB ENGINE (SEC_ENGINE=%s) *** this is NOT the "
              "railway interlocking; it exists to exercise the HTTP layer only"
              % impl, file=sys.stderr, flush=True)
        return Engine, "devstub"
    tried = []
    # railsim.engine is the pinned name. `sim.engine` is accepted as well so the
    # SEC starts whether WS1's package directory is infra/railway/sim/railsim or
    # infra/railway/sim itself; both resolve with the PYTHONPATH the Dockerfile
    # sets (/opt/sec:/opt/sec/railsim).
    for module_name in ("railsim.engine", "sim.engine"):
        try:
            module = __import__(module_name, fromlist=["Engine"])
            return getattr(module, "Engine"), module_name
        except Exception as exc:              # noqa: BLE001 - report, do not hide
            tried.append("%s (%s: %s)" % (module_name, type(exc).__name__, exc))
    raise SystemExit(
        "[sec] FATAL: cannot import the railway engine.\n"
        "       tried: %s\n"
        "       PYTHONPATH=%s\n"
        "       Set SEC_ENGINE=devstub to run the development stub instead."
        % ("; ".join(tried), os.environ.get("PYTHONPATH", "")))


class Req:
    """One HTTP request: the parsed bits plus lazy, capped body access."""

    def __init__(self, method, path, query, handler):
        self.method = method
        self.path = path
        self.query = query
        self.handler = handler
        self.role, self.role_recognised, self.raw_role = roles.from_header(
            handler.headers.get("X-OT-Role"))
        self.client = handler.client_address[0] if handler.client_address else "-"
        self._body = None

    def body(self):
        if self._body is None:
            self._body = V.parse_json_object(self._read_raw())
        return self._body

    def _read_raw(self):
        handler = self.handler
        encoding = (handler.headers.get("Transfer-Encoding") or "").lower()
        if "chunked" in encoding:
            # Refused rather than implemented: no legitimate SEC client needs it,
            # and a chunked reader is an unbounded read by another name.
            handler.close_connection = True
            raise V.bad_request("chunked request bodies are not accepted; "
                                "send a Content-Length")
        declared = handler.headers.get("Content-Length")
        if declared is None:
            return b""
        try:
            length = int(declared)
        except ValueError:
            handler.close_connection = True
            raise V.bad_request("Content-Length is not an integer")
        if length < 0:
            handler.close_connection = True
            raise V.bad_request("Content-Length is negative")
        if length > V.BODY_LIMIT:
            # We never read it, so the connection must go: the unread body would
            # otherwise be parsed as the next request on a keep-alive socket.
            handler.close_connection = True
            raise V.too_large("request body is %d bytes; the limit is %d"
                              % (length, V.BODY_LIMIT),
                              limit=V.BODY_LIMIT, received=length)
        if length == 0:
            return b""
        return handler.rfile.read(length)


class Sec:
    """The application: route table, authorisation, audit, engine wiring."""

    # Order matters: the literal /routes/available must be tried before
    # /routes/{id}, and /trains/{id}/history before /trains/{id}.
    GET_ROUTES = [
        (r"^/healthz$", "g_healthz"),
        # Additive alias, not a contract change: /healthz sits outside /api and
        # so does not pass through the OCC's /api/* reverse proxy. The OCC needs
        # a reachability probe that is cheap (no engine snapshot, unlike
        # /api/v1/simulation) and reachable through the proxy. Same handler.
        (r"^" + API + r"/healthz$", "g_healthz"),
        (r"^" + API + r"/topology$", "g_topology"),
        (r"^" + API + r"/state$", "g_state"),
        (r"^" + API + r"/trains$", "g_trains"),
        (r"^" + API + r"/trains/" + ID + r"/history$", "g_train_history"),
        (r"^" + API + r"/trains/" + ID + r"$", "g_train"),
        (r"^" + API + r"/sections$", "g_sections"),
        (r"^" + API + r"/sections/" + ID + r"$", "g_section"),
        (r"^" + API + r"/signals$", "g_signals"),
        (r"^" + API + r"/signals/" + ID + r"/history$", "g_signal_history"),
        (r"^" + API + r"/signals/" + ID + r"$", "g_signal"),
        (r"^" + API + r"/points$", "g_points"),
        (r"^" + API + r"/points/" + ID + r"$", "g_point"),
        (r"^" + API + r"/routes$", "g_routes"),
        (r"^" + API + r"/routes/available$", "g_routes_available"),
        (r"^" + API + r"/routes/" + ID + r"$", "g_route"),
        (r"^" + API + r"/stations$", "g_stations"),
        (r"^" + API + r"/stations/" + ID + r"$", "g_station"),
        (r"^" + API + r"/zones$", "g_zones"),
        # ADDITIVE, not in contract section 6: WS1's engine exposes
        # invariants() — the authoritative live I1..I9 table. Contract section 7
        # requires rail-ilk to serve that table, and rail-ilk may only read the
        # SEC over HTTP. Without this path the monitoring service would have to
        # re-implement I1..I9 and could then disagree with the interlocking,
        # which is worse than one extra read-only endpoint. Flagged for WS5 to
        # fold into section 6. rail-ilk falls back to its own derivation (and
        # labels it as such) if this 404s.
        (r"^" + API + r"/invariants$", "g_invariants"),
        (r"^" + API + r"/alarms$", "g_alarms"),
        (r"^" + API + r"/events$", "g_events"),
        (r"^" + API + r"/safety-log$", "g_safety_log"),
        (r"^" + API + r"/scenarios$", "g_scenarios"),
        (r"^" + API + r"/simulation$", "g_simulation"),
    ]
    POST_ROUTES = [
        (r"^" + API + r"/routes/request$", "p_route_request", roles.OPERATE),
        (r"^" + API + r"/routes/" + ID + r"/cancel$", "p_route_cancel", roles.OPERATE),
        (r"^" + API + r"/signals/" + ID + r"/aspect$", "p_signal_aspect", roles.OPERATE),
        (r"^" + API + r"/points/" + ID + r"/position$", "p_point_position", roles.OPERATE),
        (r"^" + API + r"/trains/" + ID + r"/command$", "p_train_command", roles.OPERATE),
        (r"^" + API + r"/alarms/" + ID + r"/ack$", "p_alarm_ack", roles.OPERATE),
        (r"^" + API + r"/simulation/control$", "p_sim_control", roles.SIMCTL),
        (r"^" + API + r"/simulation/scenario$", "p_sim_scenario", roles.SIMCTL),
    ]

    def __init__(self, topology_path, engine_cls, impl_name, log_path=None):
        self.topology_path = topology_path
        self.topology_file = self._read_topology_file(topology_path)
        self.topo_routes = {r["id"]: r for r in self.topology_file.get("routes", [])
                            if isinstance(r, dict) and "id" in r}
        self.topo_stations = {s["id"]: s for s in self.topology_file.get("stations", [])
                              if isinstance(s, dict) and "id" in s}
        self.audit = AuditLog(log_path)
        self.impl = impl_name
        self.eng = engine_cls(topology_path)
        self.hub = SseHub()
        self.stopping = threading.Event()
        self.started_monotonic = time.monotonic()
        self.driver = SimDriver(self.eng, self.hub, self.stopping, self.audit)
        self.relay = EventRelay(self.eng, self.hub, self.stopping, self.audit)
        self._get_routes = [(re.compile(p), n) for p, n in self.GET_ROUTES]
        self._post_routes = [(re.compile(p), n, c) for p, n, c in self.POST_ROUTES]
        self._req_seq = 0
        self._seq_lock = threading.Lock()

    # ---- lifecycle ------------------------------------------------------
    @staticmethod
    def _read_topology_file(path):
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
        if not isinstance(data, dict):
            raise SystemExit("[sec] FATAL: %s is not a JSON object" % path)
        return data

    def start(self):
        self.driver.start()
        self.relay.start()
        self.audit.write({"type": "service_start", "service_detail": "SEC",
                          "engine": self.impl, "topology": self.topology_path,
                          "tick_ms": TICK_MS,
                          "audit_degraded": bool(self.audit.degraded_reason)})

    def stop(self):
        self.stopping.set()
        self.audit.write({"type": "service_stop", "service_detail": "SEC",
                          "ticks_driven": self.driver.ticks_driven,
                          "tick": self.driver.tick})
        self.audit.close()

    def uptime_s(self):
        return int(time.monotonic() - self.started_monotonic)

    # ---- engine access --------------------------------------------------
    def _eng(self, call, *args, **kwargs):
        """Call the engine, turning a crash into an honest 500 rather than a
        hung connection. Only a fault in the engine reaches this path; a
        rejection is a verdict and comes back as a normal return value."""
        try:
            return getattr(self.eng, call)(*args, **kwargs)
        except ApiError:
            raise
        except Exception as exc:                  # noqa: BLE001
            traceback.print_exc()
            raise V.engine_error("engine.%s failed: %s: %s"
                                 % (call, type(exc).__name__, exc), call=call)

    @staticmethod
    def _as_list(value):
        if isinstance(value, dict):
            return list(value.values())
        if isinstance(value, (list, tuple)):
            return list(value)
        return []

    def _find(self, call, ident):
        for item in self._as_list(self._eng(call)):
            if isinstance(item, dict) and str(item.get("id")) == ident:
                return item
            if isinstance(item, str) and item == ident:
                return {"id": item}
        return None

    def _require(self, kind, call, ident):
        found = self._find(call, ident)
        if found is None:
            raise V.not_found("no such %s: %s" % (kind, ident), kind=kind, id=ident)
        return found

    def _require_section(self, section_id, field):
        found = self._find("sections", section_id)
        if found is not None:
            return found
        # A friendly, honest error for the most likely mistake: routes in
        # network.json run section-to-section, not station-to-station.
        station = self.topo_stations.get(section_id)
        if station is not None:
            platforms = [p.get("section") for p in station.get("platforms", [])]
            raise V.bad_request(
                "'%s' is a station id; %s must be a track section id "
                "(platform sections of %s: %s)"
                % (section_id, field, section_id, ", ".join(x for x in platforms if x)),
                field=field, station=section_id, platform_sections=platforms)
        raise V.not_found("no such section: %s" % section_id,
                          kind="section", id=section_id, field=field)

    def _collection(self, plural, call):
        items = self._as_list(self._eng(call))
        return 200, {plural: items, "count": len(items), "ts": utc_now_z()}, {}

    # ---- dispatch -------------------------------------------------------
    def dispatch(self, req):
        if req.method in ("GET", "HEAD"):
            for pattern, name in self._get_routes:
                match = pattern.match(req.path)
                if match:
                    if not roles.permits(req.role, roles.READ):
                        raise self.role_refusal(req, roles.READ)
                    return getattr(self, name)(req, match)
            if req.path == STREAM_PATH:
                # GET is intercepted before dispatch; HEAD lands here.
                raise V.method_not_allowed("%s is not allowed on %s"
                                           % (req.method, req.path), allow="GET")
            if self._matches_post(req.path):
                raise V.method_not_allowed("%s is not allowed on %s; this endpoint "
                                           "is POST only" % (req.method, req.path),
                                           allow="POST")
            raise V.not_found("no such endpoint: %s" % req.path)

        if req.method == "POST":
            for pattern, name, capability in self._post_routes:
                match = pattern.match(req.path)
                if match:
                    return self._command(req, match, name, capability)
            # Still audited: contract I9 covers a non-existent command.
            try:
                if req.path == STREAM_PATH or self._matches_get(req.path):
                    raise V.method_not_allowed("POST is not allowed on %s; this "
                                               "endpoint is read-only" % req.path,
                                               allow="GET")
                raise V.not_found("no such command endpoint: %s" % req.path)
            except ApiError as exc:
                self.audit_command(req, exc.status, code=exc.code,
                                   message=exc.message, detail=exc.detail)
                raise

        raise V.method_not_allowed("%s is not supported by the SEC" % req.method,
                                   allow="GET, HEAD, POST")

    def _matches_get(self, path):
        return any(pattern.match(path) for pattern, _ in self._get_routes)

    def _matches_post(self, path):
        return any(pattern.match(path) for pattern, _, _ in self._post_routes)

    def _command(self, req, match, name, capability):
        """Every POST goes through here so that it is audited either way."""
        try:
            if not roles.permits(req.role, capability):
                raise self.role_refusal(req, capability)
            status, payload, headers = getattr(self, name)(req, match)
        except ApiError as exc:
            self.audit_command(req, exc.status, code=exc.code, message=exc.message,
                               detail=exc.detail)
            raise
        self.audit_command(req, status, verdict=payload)
        return status, payload, headers

    def role_refusal(self, req, capability):
        if not req.role_recognised:
            message = ("X-OT-Role %r is not a recognised role (%s); it was treated "
                       "as least privilege '%s', which may not %s"
                       % (req.raw_role, ", ".join(roles.ROLE_NAMES),
                          roles.LEAST_PRIVILEGE_ROLE, capability))
        else:
            message = ("role '%s' may not %s; allowed here: %s"
                       % (req.role, capability,
                          ", ".join(r for r in roles.ROLE_NAMES
                                    if roles.permits(r, capability))))
        return V.forbidden(message, role=req.role, raw_role=req.raw_role,
                           required_capability=capability,
                           capabilities=roles.capabilities_of(req.role))

    # ---- audit ----------------------------------------------------------
    def audit_command(self, req, status, verdict=None, code=None, message=None,
                      detail=None):
        verdict = verdict if isinstance(verdict, dict) else None
        if status == 403:
            kind, server_error = "authz_denied", False
        elif status == 409:
            kind, server_error = "safety_refusal", False
        elif status in (400, 404, 405, 413, 422):
            kind, server_error = "command_invalid", False
        elif status >= 500:
            kind, server_error = "server_error", True
        else:
            kind, server_error = "command_accepted", False
        record = {
            "type": kind,
            "method": req.method,
            "path": req.path,
            "role": req.role,
            "raw_role": req.raw_role or None,
            "role_recognised": req.role_recognised,
            "client": req.client,
            "status": status,
            "tick": self.driver.tick,
            "server_error": server_error,
        }
        # Invariant I9: a malformed, unauthorised or non-existent command is
        # rejected AND audited. The id is carried on the record so the SIEM can
        # count I9 events without parsing prose.
        if kind in ("authz_denied", "command_invalid"):
            record["invariant"] = "I9"
        if code:
            record["error_code"] = code
        if message:
            record["message"] = message
        if detail:
            record["detail"] = detail
        if verdict is not None:
            record["decision"] = verdict.get("decision")
            record["invariant"] = verdict.get("invariant") or record.get("invariant")
            record["reasons"] = verdict.get("reasons")
            record["request_id"] = verdict.get("request_id")
            record["sim_time"] = verdict.get("ts")
        self.audit.write(record)

    # ---- GET handlers ---------------------------------------------------
    def g_healthz(self, req, match):
        return 200, {"ok": True, "uptime_s": self.uptime_s(),
                     "tick": int(self.driver.tick)}, {}

    def g_topology(self, req, match):
        # The engine's own copy is authoritative ("the network.json model, as
        # loaded"); the file we parsed at startup is the fallback so /topology
        # keeps answering even if the engine is wedged.
        try:
            loaded = self.eng.topology_raw()
            if isinstance(loaded, (dict, list)):
                return 200, loaded, {}
        except Exception:                             # noqa: BLE001
            traceback.print_exc()
        return 200, self.topology_file, {}

    def g_state(self, req, match):
        return 200, self._eng("state"), {}

    def g_trains(self, req, match):
        return self._collection("trains", "trains")

    def g_train(self, req, match):
        return 200, self._require("train", "trains", match.group(1)), {}

    def g_train_history(self, req, match):
        train_id = match.group(1)
        self._require("train", "trains", train_id)
        history = self._as_list(self._eng("train_history", train_id))
        return 200, {"train_id": train_id, "history": history,
                     "count": len(history), "ts": utc_now_z()}, {}

    def g_sections(self, req, match):
        return self._collection("sections", "sections")

    def g_section(self, req, match):
        return 200, self._require("section", "sections", match.group(1)), {}

    def g_signals(self, req, match):
        return self._collection("signals", "signals")

    def g_signal(self, req, match):
        return 200, self._require("signal", "signals", match.group(1)), {}

    def g_signal_history(self, req, match):
        signal_id = match.group(1)
        self._require("signal", "signals", signal_id)
        history = self._as_list(self._eng("signal_history", signal_id))
        return 200, {"signal_id": signal_id, "history": history,
                     "count": len(history), "ts": utc_now_z()}, {}

    def g_points(self, req, match):
        return self._collection("points", "points")

    def g_point(self, req, match):
        return 200, self._require("point", "points", match.group(1)), {}

    def g_routes(self, req, match):
        return self._collection("routes", "routes")

    def g_route(self, req, match):
        return 200, self._require("route", "routes", match.group(1)), {}

    def g_stations(self, req, match):
        return self._collection("stations", "stations")

    def g_station(self, req, match):
        return 200, self._require("station", "stations", match.group(1)), {}

    def g_zones(self, req, match):
        return self._collection("zones", "zones")

    def g_alarms(self, req, match):
        severity = V.query_enum(req.query, "severity", V.ALARM_SEVERITIES)
        category = V.query_enum(req.query, "category", V.ALARM_CATEGORIES)
        status = V.query_enum(req.query, "status", V.ALARM_STATUSES)
        alarms = self._as_list(self._eng("alarms", severity=severity,
                                         category=category, status=status))
        return 200, {"alarms": alarms, "count": len(alarms),
                     "filters": {"severity": severity, "category": category,
                                 "status": status},
                     "ts": utc_now_z()}, {}

    def g_events(self, req, match):
        event_type = V.query_str(req.query, "type", 64)
        asset = V.query_str(req.query, "asset", 64)
        since = V.query_str(req.query, "since", 64)
        limit = V.query_int(req.query, "limit", default=200, lo=1, hi=5000)
        events = self._as_list(self._eng("events", type=event_type, asset=asset,
                                         since=since, limit=limit))
        return 200, {"events": events, "count": len(events),
                     "filters": {"type": event_type, "asset": asset,
                                 "since": since, "limit": limit},
                     "ts": utc_now_z()}, {}

    def g_safety_log(self, req, match):
        limit = V.query_int(req.query, "limit", default=200, lo=1, hi=5000)
        decisions = self._as_list(self._eng("safety_log", limit=limit))
        return 200, {"decisions": decisions, "count": len(decisions),
                     "limit": limit, "ts": utc_now_z()}, {}

    def g_scenarios(self, req, match):
        return self._collection("scenarios", "scenarios")

    def g_invariants(self, req, match):
        """The engine's own I1..I9 table. 404 if the engine does not publish one,
        so no caller can mistake silence for a pass."""
        if not hasattr(self.eng, "invariants"):
            raise V.not_found("this engine (%s) does not publish an invariant table"
                              % self.impl, engine=self.impl)
        rows = self._as_list(self._eng("invariants"))
        return 200, {"invariants": rows, "count": len(rows),
                     "source": "engine", "engine": self.impl,
                     "tick": self.driver.tick, "ts": utc_now_z()}, {}

    def g_simulation(self, req, match):
        # Prefer the engine's own simulation() view when it has one: it is the
        # authority on mode/scenario and it costs far less than a full snapshot.
        if hasattr(self.eng, "simulation"):
            summary = self._eng("simulation")
            if isinstance(summary, dict):
                extra = {"tick_ms": TICK_MS, "ticks_driven": self.driver.ticks_driven,
                         "uptime_s": self.uptime_s(), "engine": self.impl,
                         "sse_clients": self.hub.count(),
                         "audit_path": self.audit.path,
                         "audit_degraded": self.audit.degraded_reason,
                         "ts": utc_now_z()}
                merged = dict(summary)
                merged.update(extra)
                return 200, merged, {}
        state = self._eng("state")
        state = state if isinstance(state, dict) else {}
        return 200, {
            "mode": state.get("mode"),
            "tick": state.get("tick", self.driver.tick),
            "sim_time": state.get("sim_time"),
            "paused": state.get("paused", self.driver.paused),
            "speed": state.get("speed", self.driver.speed),
            "scenario": state.get("scenario"),
            "tick_ms": TICK_MS,
            "ticks_driven": self.driver.ticks_driven,
            "uptime_s": self.uptime_s(),
            "engine": self.impl,
            "sse_clients": self.hub.count(),
            "audit_path": self.audit.path,
            "audit_degraded": self.audit.degraded_reason,
            "ts": utc_now_z(),
        }, {}

    def g_routes_available(self, req, match):
        """Candidate routes for origin/destination plus an ADVISORY pre-check.

        The pre-check is computed from read-only live state (section states and
        point locks) against the route's requirements in network.json. It is
        explicitly not a verdict: only POST /api/v1/routes/request asks the
        interlocking, and only that answer is authoritative. The response says
        so in the payload so no UI can present this as a safety decision.
        """
        origin = V.query_str(req.query, "origin", 64)
        destination = V.query_str(req.query, "destination", 64)
        if origin:
            self._require_section(origin, "origin")
        if destination:
            self._require_section(destination, "destination")
        sections = {s.get("id"): s for s in self._as_list(self._eng("sections"))
                    if isinstance(s, dict)}
        points = {p.get("id"): p for p in self._as_list(self._eng("points"))
                  if isinstance(p, dict)}
        # Point protection comes from the topology, which is the authority for it.
        protects = {p["id"]: p.get("protects", [])
                    for p in self.topology_file.get("points", [])
                    if isinstance(p, dict) and "id" in p}
        live_routes = {r.get("id"): r for r in self._as_list(self._eng("routes"))
                       if isinstance(r, dict)}
        candidates = []
        for route_id, topo_route in self.topo_routes.items():
            if origin and topo_route.get("origin") != origin:
                continue
            if destination and topo_route.get("destination") != destination:
                continue
            candidates.append({
                "route": live_routes.get(route_id, topo_route),
                "requires": {"sections": topo_route.get("sections", []),
                             "points": topo_route.get("points", {}),
                             "entry_signal": topo_route.get("entry_signal")},
                "pre_check": self._pre_check(topo_route, sections, points, protects),
            })
        return 200, {"origin": origin, "destination": destination,
                     "count": len(candidates), "candidates": candidates,
                     "advisory": True,
                     "note": "pre_check is an advisory read-only projection of "
                             "current state. The authoritative verdict comes from "
                             "POST /api/v1/routes/request.",
                     "ts": utc_now_z()}, {}

    @staticmethod
    def _pre_check(topo_route, sections, points, protects=None):
        protects = protects or {}
        route_id = topo_route.get("id")
        blockers = []
        for section_id in topo_route.get("sections", []) or []:
            section = sections.get(section_id)
            if section is None:
                blockers.append({"invariant": "I7", "asset": section_id,
                                 "reason": "section %s is not known to the engine; "
                                           "unknown is never read as clear" % section_id})
                continue
            state = str(section.get("state", "UNKNOWN")).upper()
            # I7: a section whose reading is stale is not CLEAR, whatever it says.
            if section.get("stale") or section.get("inconsistent"):
                blockers.append({"invariant": "I7", "asset": section_id,
                                 "reason": "section %s reading is stale or "
                                           "inconsistent" % section_id})
            if state in ("OCCUPIED", "BLOCKED", "FAULT"):
                blockers.append({"invariant": "I3", "asset": section_id,
                                 "reason": "section %s is %s" % (section_id, state)})
            elif state == "RESERVED":
                # Reserved BY THIS ROUTE is not a conflict: re-requesting a route
                # already held is idempotent, and the interlocking approves it.
                holder = section.get("reserved_by")
                if holder is not None and route_id is not None and holder == route_id:
                    pass
                else:
                    blockers.append({"invariant": "I2", "asset": section_id,
                                     "reason": "section %s is already RESERVED%s"
                                               % (section_id,
                                                  " by route %s" % holder if holder
                                                  else "")})
            elif state != "CLEAR":
                blockers.append({"invariant": "I7", "asset": section_id,
                                 "reason": "section %s state is %s, which is not "
                                           "CLEAR" % (section_id, state)})
        for point_id, demanded in (topo_route.get("points") or {}).items():
            point = points.get(point_id)
            if point is None:
                blockers.append({"invariant": "I7", "asset": point_id,
                                 "reason": "point %s is not known to the engine"
                                           % point_id})
                continue
            lock = str(point.get("lock", "UNLOCKED")).upper()
            position = str(point.get("position", "UNKNOWN")).upper()
            if lock == "LOCKED_MAINTENANCE":
                blockers.append({"invariant": "I5", "asset": point_id,
                                 "reason": "point %s is LOCKED_MAINTENANCE" % point_id})
            elif (lock == "LOCKED_BY_ROUTE"
                    and point.get("locked_by") != route_id
                    and position != str(demanded).upper()):
                blockers.append({"invariant": "I5", "asset": point_id,
                                 "reason": "point %s is LOCKED_BY_ROUTE at %s by route "
                                           "%s but this route demands %s"
                                           % (point_id, position,
                                              point.get("locked_by") or "another route",
                                              demanded)})
            if position != str(demanded).upper():
                # The point would have to MOVE for this route, so I5's second
                # clause applies: it may not move over an occupied section.
                for protected in protects.get(point_id, []):
                    state = str((sections.get(protected) or {}).get("state",
                                                                    "UNKNOWN")).upper()
                    if state == "OCCUPIED":
                        blockers.append(
                            {"invariant": "I5", "asset": point_id,
                             "reason": "point %s must move to %s but its protected "
                                       "section %s is OCCUPIED"
                                       % (point_id, demanded, protected)})
        return {"clear": not blockers, "blockers": blockers,
                "checked": ["I2", "I3", "I5", "I7"], "advisory": True}

    # ---- POST handlers --------------------------------------------------
    def p_route_request(self, req, match):
        body = req.body()
        origin = V.req_str(body, "origin", 64)
        destination = V.req_str(body, "destination", 64)
        train_id = V.opt_str(body, "train_id", 64)
        self._require_section(origin, "origin")
        self._require_section(destination, "destination")
        if train_id:
            self._require("train", "trains", train_id)
        verdict = self._eng("request_route", origin, destination,
                            train_id=train_id, actor=req.role)
        return self._verdict(verdict)

    def p_route_cancel(self, req, match):
        route_id = match.group(1)
        self._require("route", "routes", route_id)
        return self._verdict(self._eng("cancel_route", route_id, req.role))

    def p_signal_aspect(self, req, match):
        signal_id = match.group(1)
        # 404 before 422: an unknown asset is the more specific truth.
        self._require("signal", "signals", signal_id)
        aspect = V.req_enum(req.body(), "aspect", V.SIGNAL_ASPECTS)
        return self._verdict(self._eng("set_signal", signal_id, aspect, req.role))

    def p_point_position(self, req, match):
        point_id = match.group(1)
        self._require("point", "points", point_id)
        position = V.req_enum(req.body(), "position", V.POINT_POSITIONS_COMMANDABLE)
        return self._verdict(self._eng("set_point", point_id, position, req.role))

    def p_train_command(self, req, match):
        train_id = match.group(1)
        self._require("train", "trains", train_id)
        command = V.req_enum(req.body(), "command", V.TRAIN_COMMANDS)
        # COMMS_LOSS / COMMS_RESTORE are fault injection, which section 6 puts
        # with simulation control in the engineer's hands, not the operator's.
        if command in V.TRAIN_COMMANDS_INJECTION and not roles.permits(
                req.role, roles.INJECT):
            raise self.role_refusal(req, roles.INJECT)
        return self._verdict(self._eng("train_command", train_id, command, req.role))

    def p_alarm_ack(self, req, match):
        alarm_id = match.group(1)
        self._require("alarm", "alarms", alarm_id)
        by = V.req_str(req.body(), "by", 64)
        return self._verdict(self._eng("ack_alarm", alarm_id, by),
                             default_ok={"ok": True, "alarm_id": alarm_id,
                                         "acknowledged_by": by, "ts": utc_now_z()})

    def p_sim_control(self, req, match):
        body = req.body()
        action = V.req_enum(body, "action", V.SIM_ACTIONS)
        speed = None
        if action == "SPEED":
            speed = V.req_number(body, "speed", V.SPEED_MIN, V.SPEED_MAX)
        elif "speed" in body and body["speed"] is not None:
            speed = V.req_number(body, "speed", V.SPEED_MIN, V.SPEED_MAX)
        return self._verdict(self._eng("sim_control", action, speed=speed),
                             default_ok={"ok": True, "action": action,
                                         "speed": speed, "ts": utc_now_z()})

    def p_sim_scenario(self, req, match):
        scenario_id = V.req_str(req.body(), "scenario_id", 64)
        known = self._scenario_ids()
        if known and scenario_id not in known:
            raise V.not_found("no such scenario: %s (known: %s)"
                              % (scenario_id, ", ".join(known)),
                              kind="scenario", id=scenario_id, known=known)
        return self._verdict(self._eng("load_scenario", scenario_id),
                             default_ok={"ok": True, "scenario": scenario_id,
                                         "ts": utc_now_z()})

    def _scenario_ids(self):
        ids = []
        for item in self._as_list(self._eng("scenarios")):
            if isinstance(item, dict):
                value = item.get("id") or item.get("scenario_id")
                if value:
                    ids.append(str(value))
            elif isinstance(item, str):
                ids.append(item)
        return ids

    @staticmethod
    def _verdict(result, default_ok=None):
        """Engine return value -> (status, body). REJECTED is 409 with the
        verdict object verbatim as the body; everything else is 200."""
        if result is None:
            return 200, (default_ok or {"ok": True, "ts": utc_now_z()}), {}
        if not isinstance(result, dict):
            return 200, {"ok": True, "result": result, "ts": utc_now_z()}, {}
        if str(result.get("decision", "")).upper() == "REJECTED":
            return 409, result, {}
        return 200, result, {}

    # ---- SSE ------------------------------------------------------------
    def serve_sse(self, req):
        """GET /api/v1/stream — text/event-stream for the OCC.

        One bounded queue per client, removed in the finally block, so a closed
        browser tab cannot leak a thread or a queue. Heartbeats are comments
        (`: ping`), which EventSource ignores but proxies count as traffic.
        """
        handler = req.handler
        label = "%s/%s" % (req.client, req.role)
        client_queue = self.hub.register(label)
        handler.close_connection = True
        try:
            handler.send_response(200)
            handler.send_header("Content-Type", "text/event-stream; charset=utf-8")
            handler.send_header("Cache-Control", "no-cache")
            handler.send_header("Connection", "close")
            # Tells nginx-style proxies not to buffer; harmless elsewhere.
            handler.send_header("X-Accel-Buffering", "no")
            handler.end_headers()
            out = handler.wfile
            out.write(b": sec stream open\nretry: 3000\n\n")
            out.flush()
            self._sse_event(out, 0, "state", self._safe_state())
            last_write = time.monotonic()
            while not self.stopping.is_set():
                try:
                    seq, kind, payload = client_queue.get(timeout=1.0)
                except queue.Empty:
                    if time.monotonic() - last_write >= HEARTBEAT_S:
                        out.write(b": ping\n\n")
                        out.flush()
                        last_write = time.monotonic()
                    continue
                self._sse_event(out, seq, kind, payload)
                last_write = time.monotonic()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass            # the client went away; that is the normal ending
        finally:
            self.hub.unregister(client_queue)

    @staticmethod
    def _sse_event(out, seq, kind, payload):
        body = json.dumps(payload, separators=(",", ":"), default=str)
        # One data: line. json.dumps never emits a raw newline, so this is safe
        # without splitting, and it keeps the frame small.
        out.write(("id: %d\nevent: %s\ndata: %s\n\n" % (seq, kind, body))
                  .encode("utf-8"))
        out.flush()

    def _safe_state(self):
        try:
            state = self.eng.state()
            if isinstance(state, dict):
                return state
        except Exception:                             # noqa: BLE001
            traceback.print_exc()
        return {"tick": self.driver.tick, "degraded": True,
                "note": "engine.state() unavailable", "ts": utc_now_z()}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "SEC"
    sys_version = ""

    def log_message(self, fmt, *args):
        # Silence: every decision that matters is in the JSONL audit trail, and
        # an access log on stderr would drown it. Same choice as fwpanel/app.py.
        pass

    def do_GET(self):
        self._serve("GET")

    def do_HEAD(self):
        self._serve("HEAD")

    def do_POST(self):
        self._serve("POST")

    def do_PUT(self):
        self._method_not_allowed("PUT")

    def do_PATCH(self):
        self._method_not_allowed("PATCH")

    def do_DELETE(self):
        self._method_not_allowed("DELETE")

    def do_OPTIONS(self):
        self._respond(204, None, {"Allow": "GET, HEAD, POST, OPTIONS"}, "OPTIONS")

    def _method_not_allowed(self, method):
        self._respond(405, {"error": "METHOD_NOT_ALLOWED", "status": 405,
                            "message": "%s is not supported by the SEC" % method,
                            "ts": utc_now_z()},
                      {"Allow": "GET, HEAD, POST"}, method)

    def _serve(self, method):
        app = self.server.app
        parsed = urlparse(self.path)
        path = parsed.path or "/"
        if len(path) > 1 and path.endswith("/"):
            path = path.rstrip("/") or "/"
        query = {k: v[0] for k, v in parse_qs(parsed.query,
                                              keep_blank_values=True).items()}
        try:
            req = Req(method, path, query, self)
        except Exception:                             # noqa: BLE001
            traceback.print_exc()
            self._respond(500, {"error": "INTERNAL", "status": 500,
                                "message": "request could not be parsed",
                                "ts": utc_now_z()}, {}, method)
            return
        try:
            if method == "GET" and path == STREAM_PATH:
                if not roles.permits(req.role, roles.READ):
                    raise app.role_refusal(req, roles.READ)
                app.serve_sse(req)
                return
            status, payload, headers = app.dispatch(req)
        except ApiError as exc:
            self._respond(exc.status, _error_body(exc, method), _error_headers(exc),
                          method, req.role)
            return
        except Exception as exc:                      # noqa: BLE001
            traceback.print_exc()
            if method == "POST":
                try:
                    app.audit_command(req, 500, code="INTERNAL", message=str(exc))
                except Exception:                     # noqa: BLE001
                    pass
            self._respond(500, {"error": "INTERNAL", "status": 500,
                                "message": "%s: %s" % (type(exc).__name__, exc),
                                "ts": utc_now_z()}, {}, method, req.role)
            return
        self._respond(status, payload, headers, method, req.role)

    def _respond(self, status, payload, headers=None, method="GET", role=None):
        body = b""
        if payload is not None:
            body = json.dumps(payload, separators=(",", ":"),
                              default=str).encode("utf-8") + b"\n"
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            if role:
                self.send_header("X-OT-Role-Applied", role)
            for key, value in (headers or {}).items():
                self.send_header(key, value)
            self.end_headers()
            if method != "HEAD" and body:
                self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self.close_connection = True


def _error_body(exc, method):
    body = {"error": exc.code, "status": exc.status, "message": exc.message,
            "ts": utc_now_z()}
    if exc.detail:
        body["detail"] = exc.detail
    # I9 covers malformed, unauthorised and non-existent COMMANDS; a bad GET is
    # not a command, so the id is only claimed where the contract puts it.
    if method == "POST" and exc.status in (400, 403, 404, 405, 413, 422):
        body["invariant"] = "I9"
    return body


def _error_headers(exc):
    if exc.detail and "allow" in exc.detail:
        return {"Allow": exc.detail["allow"]}
    return {}


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="SEC — Signalling Equipment Controller (railway API on plc:8080)")
    parser.add_argument("--topology", default=os.environ.get("RAILWAY_TOPOLOGY",
                                                             DEFAULT_TOPOLOGY))
    parser.add_argument("--bind", default=os.environ.get("SEC_BIND", "0.0.0.0"))
    parser.add_argument("--port", type=int,
                        default=int(os.environ.get("SEC_PORT", DEFAULT_PORT)))
    parser.add_argument("--log", default=os.environ.get("RAILWAY_LOG"))
    args = parser.parse_args(argv)

    engine_cls, impl = load_engine_class()
    app = Sec(args.topology, engine_cls, impl, log_path=args.log)
    server = ThreadingHTTPServer((args.bind, args.port), Handler)
    server.daemon_threads = True
    server.app = app
    app.start()
    print("[sec] SEC on %s:%d — engine=%s topology=%s audit=%s%s"
          % (args.bind, args.port, impl, args.topology, app.audit.path,
             " (DEGRADED)" if app.audit.degraded_reason else ""), flush=True)

    def shutdown(*_a):
        threading.Thread(target=server.shutdown, daemon=True).start()

    import signal as signal_module
    for signame in ("SIGTERM", "SIGINT"):
        signum = getattr(signal_module, signame, None)
        if signum is None:
            continue
        try:
            signal_module.signal(signum, shutdown)
        except (ValueError, OSError):
            pass            # not the main thread, or the platform lacks it
    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        pass
    finally:
        app.stop()
        server.server_close()
        print("[sec] stopped after %d ticks" % app.driver.ticks_driven, flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
