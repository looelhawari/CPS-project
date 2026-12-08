#!/usr/bin/env python3
# infra/railway/api/_devstub.py (owner: WS2) — DEVELOPMENT STUB ENGINE. NOT THE INTERLOCKING.
#
# ############################################################################
# #  THIS IS NOT A SIGNALLING INTERLOCKING AND MUST NEVER BE PRESENTED AS    #
# #  ONE. It is a throwaway test double that implements WS1's pinned Engine  #
# #  interface just well enough to exercise the HTTP layer in server.py:     #
# #  status codes, role refusals, verdict bodies, SSE framing, audit lines.  #
# #  WS1's infra/railway/sim/** is the real engine and the real safety       #
# #  authority. Nothing here is a safety claim.                              #
# ############################################################################
#
# WHY it exists at all: WS2 and WS1 are written in parallel, and the HTTP layer
# has to be *tested*, not just compiled, before the engine lands. The task
# brief allows exactly one such file, here, clearly marked.
#
# WHY it is never reachable in production: server.py imports it only when the
# environment sets SEC_ENGINE=devstub, and the container sets no such variable.
# A production start with this module present but unselected cannot touch it.
#
# WHY no `random` anywhere: contract section 3 forbids randomness in the model.
# Everything below is a pure function of the tick count and the commands given,
# so a test that ticks N times gets the same state every run.
import json
import queue
import threading
from datetime import datetime, timedelta, timezone

TICK_MS = 500
# Fixed epoch so the simulated clock is reproducible across runs.
SIM_EPOCH = datetime(2026, 12, 8, 14, 0, 0, tzinfo=timezone.utc)
RING = 500

_OCCUPYING = ("OCCUPIED",)
_UNSAFE_FOR_ROUTE = ("OCCUPIED", "BLOCKED", "FAULT")


class Engine:
    """Test double for railsim.engine.Engine. See the banner above."""

    def __init__(self, topology_path):
        with open(topology_path, encoding="utf-8") as handle:
            self.topo = json.load(handle)
        self._lock = threading.RLock()
        self._subs = set()
        self._request_seq = 0
        self._event_seq = 0
        self._alarm_seq = 0
        self.tick_n = 0
        self.paused = False
        self.speed = 1.0
        self.mode = "NORMAL"
        self.scenario = "SC01"
        self.events_ring = []
        self.alarms_ring = []
        self.safety_ring = []
        self.train_hist = {}
        self.signal_hist = {}
        self._build()

    # ---- construction ---------------------------------------------------
    def _build(self):
        self._sec = {}
        for raw in self.topo.get("sections", []):
            self._sec[raw["id"]] = {
                "id": raw["id"], "name": raw.get("name"), "zone": raw.get("zone"),
                "station": raw.get("station"), "platform": raw.get("platform"),
                "length_m": raw.get("length_m"), "exclusive": raw.get("exclusive", True),
                "single_line": raw.get("single_line", False),
                "state": "CLEAR", "occupied_by": [], "reserved_by": None,
            }
        self._sig = {}
        for raw in self.topo.get("signals", []):
            self._sig[raw["id"]] = {
                "id": raw["id"], "name": raw.get("name"), "type": raw.get("type"),
                "zone": raw.get("zone"), "direction": raw.get("direction"),
                "guards_section": raw.get("guards_section"),
                "from_section": raw.get("from_section"), "at": raw.get("at"),
                "aspect": "RED", "op_state": "NORMAL", "route_id": None,
            }
        self._pts = {}
        for raw in self.topo.get("points", []):
            self._pts[raw["id"]] = {
                "id": raw["id"], "name": raw.get("name"), "zone": raw.get("zone"),
                "at": raw.get("at"), "protects": raw.get("protects", []),
                "common": raw.get("common"), "normal_to": raw.get("normal_to"),
                "reverse_to": raw.get("reverse_to"),
                "transition_ticks": raw.get("transition_ticks", 4),
                "position": "NORMAL", "lock": "UNLOCKED", "detected": True,
                "locked_by": None,
            }
        self._rts = {}
        for raw in self.topo.get("routes", []):
            self._rts[raw["id"]] = {
                "id": raw["id"], "name": raw.get("name"), "origin": raw.get("origin"),
                "destination": raw.get("destination"), "direction": raw.get("direction"),
                "sections": list(raw.get("sections", [])),
                "points": dict(raw.get("points", {})),
                "signals": list(raw.get("signals", [])),
                "entry_signal": raw.get("entry_signal"),
                "state": "RELEASED", "train_id": None,
                "conflicts": [],
            }
        for route in self._rts.values():
            mine = set(route["sections"])
            route["conflicts"] = sorted(
                other["id"] for other in self._rts.values()
                if other["id"] != route["id"] and mine & set(other["sections"]))
        self._trn = {}
        for raw in self.topo.get("trains", []):
            self._trn[raw["id"]] = {
                "id": raw["id"], "number": raw.get("number"), "type": raw.get("type"),
                "max_speed_kmh": raw.get("max_speed_kmh", 80),
                "section": raw.get("start_section"),
                "offset_m": raw.get("start_offset_m", 0),
                "direction": raw.get("direction"),
                "destination": raw.get("destination"),
                "next_stop": raw.get("next_stop"),
                "status": raw.get("initial_status", "STOPPED"),
                "speed_kmh": 0, "delay_s": 0,
            }
            self.train_hist.setdefault(raw["id"], [])
        self._refresh_sections()
        # Two seeded alarms so the alarm list, the filters and the ack path all
        # have something real to act on in a development run.
        self._raise_alarm("MEDIUM", "TRAIN_DELAY", "TR3002",
                          "FR3002 is running behind its path (stub seed)")
        self._raise_alarm("LOW", "SIGNAL_FAILURE", "SG_NOR_1",
                          "SG_NOR_1 lamp proving intermittent (stub seed)")

    def _refresh_sections(self):
        for section in self._sec.values():
            here = sorted(t["id"] for t in self._trn.values()
                          if t["section"] == section["id"])
            section["occupied_by"] = here
            if here:
                if section["state"] not in ("BLOCKED", "FAULT"):
                    section["state"] = "OCCUPIED"
            elif section["state"] == "OCCUPIED":
                section["state"] = "RESERVED" if section["reserved_by"] else "CLEAR"

    # ---- clock ----------------------------------------------------------
    def _sim_time(self):
        moment = SIM_EPOCH + timedelta(milliseconds=TICK_MS * self.tick_n)
        return moment.strftime("%Y-%m-%dT%H:%M:%SZ")

    # ---- pub/sub --------------------------------------------------------
    def subscribe(self):
        q = queue.Queue(maxsize=256)
        with self._lock:
            self._subs.add(q)
        return q

    def unsubscribe(self, q):
        with self._lock:
            self._subs.discard(q)

    def _publish(self, kind, payload):
        for q in list(self._subs):
            try:
                q.put_nowait((kind, payload))
            except queue.Full:
                pass

    # ---- records --------------------------------------------------------
    def _event(self, event_type, asset, actor, message, severity="INFORMATIONAL"):
        self._event_seq += 1
        record = {"id": "ev-%06d" % self._event_seq, "ts": self._sim_time(),
                  "tick": self.tick_n, "type": event_type, "asset": asset,
                  "actor": actor, "message": message, "severity": severity}
        self.events_ring.append(record)
        del self.events_ring[:-RING]
        return record

    def _raise_alarm(self, severity, category, asset, message):
        self._alarm_seq += 1
        alarm = {"id": "AL-%04d" % self._alarm_seq, "severity": severity,
                 "category": category, "status": "ACTIVE", "asset": asset,
                 "message": message, "ts": self._sim_time(), "tick": self.tick_n,
                 "acknowledged_by": None, "acknowledged_ts": None}
        self.alarms_ring.append(alarm)
        del self.alarms_ring[:-RING]
        self._publish("alarm", alarm)
        return alarm

    def _verdict(self, decision, invariant, reasons, checked, extra=None):
        self._request_seq += 1
        verdict = {"decision": decision, "invariant": invariant,
                   "reasons": list(reasons), "checked": list(checked),
                   "ts": self._sim_time(), "request_id": "rq-%06d" % self._request_seq}
        if extra:
            verdict.update(extra)
        self.safety_ring.append(verdict)
        del self.safety_ring[:-RING]
        self._publish("safety", verdict)
        return verdict

    # ---- tick -----------------------------------------------------------
    def tick(self):
        with self._lock:
            self.tick_n += 1
            metres_per_tick_factor = (1000.0 / 3600.0) * (TICK_MS / 1000.0)
            for train in self._trn.values():
                if train["status"] != "RUNNING":
                    train["speed_kmh"] = 0
                    continue
                train["speed_kmh"] = train["max_speed_kmh"]
                section = self._sec.get(train["section"]) or {}
                length = section.get("length_m") or 0
                train["offset_m"] = round(
                    train["offset_m"] + train["max_speed_kmh"] * metres_per_tick_factor, 1)
                if length and train["offset_m"] >= length:
                    # The stub does not hand a train to the next section: section
                    # transfer is interlocking behaviour and belongs to WS1.
                    train["offset_m"] = length
                    train["status"] = "DWELLING"
                    train["speed_kmh"] = 0
                    self.train_hist.setdefault(train["id"], []).append(
                        {"tick": self.tick_n, "ts": self._sim_time(),
                         "section": train["section"], "offset_m": train["offset_m"],
                         "status": "DWELLING"})
            self._refresh_sections()
            return self.tick_n

    # ---- read API -------------------------------------------------------
    def topology_raw(self):
        return self.topo

    def trains(self):
        with self._lock:
            return [dict(t) for t in self._trn.values()]

    def sections(self):
        with self._lock:
            return [dict(s) for s in self._sec.values()]

    def signals(self):
        with self._lock:
            return [dict(s) for s in self._sig.values()]

    def points(self):
        with self._lock:
            return [dict(p) for p in self._pts.values()]

    def routes(self):
        with self._lock:
            return [dict(r) for r in self._rts.values()]

    def zones(self):
        with self._lock:
            out = []
            for raw in self.topo.get("zones", []):
                locked_points = [p for p in raw.get("points", [])
                                 if self._pts.get(p, {}).get("lock") != "UNLOCKED"]
                reserved = [r["id"] for r in self._rts.values()
                            if r["state"] in ("LOCKED", "ACTIVE", "APPROVED")
                            and any(self._sec.get(s, {}).get("zone") == raw["id"]
                                    for s in r["sections"])]
                out.append({
                    "id": raw["id"], "name": raw.get("name"),
                    "sections": raw.get("sections", []),
                    "points": raw.get("points", []),
                    "signals": raw.get("signals", []),
                    "locked_points": locked_points,
                    "reserved_routes": reserved,
                    "lock_state": "LOCKED" if (locked_points or reserved) else "FREE",
                })
            return out

    def stations(self):
        with self._lock:
            out = []
            for raw in self.topo.get("stations", []):
                platforms = []
                for platform in raw.get("platforms", []):
                    section = self._sec.get(platform.get("section"), {})
                    platforms.append(dict(platform,
                                          state=section.get("state", "UNKNOWN"),
                                          occupied_by=section.get("occupied_by", [])))
                out.append({"id": raw["id"], "name": raw.get("name"),
                            "code": raw.get("code"), "at": raw.get("at"),
                            "zone": raw.get("zone"), "platforms": platforms})
            return out

    def alarms(self, severity=None, category=None, status=None):
        with self._lock:
            out = []
            for alarm in self.alarms_ring:
                if severity and alarm["severity"] != severity:
                    continue
                if category and alarm["category"] != category:
                    continue
                if status and alarm["status"] != status:
                    continue
                out.append(dict(alarm))
            return out[::-1]

    def events(self, type=None, asset=None, since=None, limit=200):
        with self._lock:
            out = []
            for event in self.events_ring:
                if type and event["type"] != type:
                    continue
                if asset and event["asset"] != asset:
                    continue
                if since and event["ts"] < since:
                    continue
                out.append(dict(event))
            return out[-int(limit or 200):][::-1]

    def safety_log(self, limit=200):
        with self._lock:
            return [dict(v) for v in self.safety_ring[-int(limit or 200):]][::-1]

    def train_history(self, train_id):
        with self._lock:
            return [dict(h) for h in self.train_hist.get(train_id, [])]

    def signal_history(self, signal_id):
        with self._lock:
            return [dict(h) for h in self.signal_hist.get(signal_id, [])]

    def scenarios(self):
        return [
            {"id": "SC01", "name": "Normal timetable",
             "description": "Baseline running, no faults injected.",
             "injects": [], "duration_ticks": 0},
            {"id": "SC02", "name": "Viaduct occupancy sensor fault",
             "description": "T_VIA reports FAULT; routes over the single line "
                            "must be refused by I3.",
             "injects": [{"asset": "T_VIA", "state": "FAULT"}],
             "duration_ticks": 600},
            {"id": "SC03", "name": "Junction signal lamp failure",
             "description": "SG_IJN_E goes DARK; I8 drives the movement to its "
                            "most restrictive state.",
             "injects": [{"asset": "SG_IJN_E", "aspect": "DARK"}],
             "duration_ticks": 600},
        ]

    def state(self):
        with self._lock:
            sections = [dict(s) for s in self._sec.values()]
            signals = [dict(s) for s in self._sig.values()]
            points = [dict(p) for p in self._pts.values()]
            routes = [dict(r) for r in self._rts.values()]
            trains = [dict(t) for t in self._trn.values()]
            active = [a for a in self.alarms_ring if a["status"] == "ACTIVE"]
            return {
                "tick": self.tick_n, "sim_time": self._sim_time(), "mode": self.mode,
                "paused": self.paused, "speed": self.speed, "scenario": self.scenario,
                "trains": trains, "sections": sections, "signals": signals,
                "points": points, "routes": routes, "zones": self.zones(),
                "kpis": {
                    "trains_total": len(trains),
                    "trains_moving": sum(1 for t in trains if t["status"] == "RUNNING"),
                    "trains_stopped": sum(1 for t in trains
                                          if t["status"] in ("STOPPED", "DWELLING",
                                                             "EMERGENCY_STOP")),
                    "sections_occupied": sum(1 for s in sections
                                             if s["state"] == "OCCUPIED"),
                    "sections_clear": sum(1 for s in sections if s["state"] == "CLEAR"),
                    "sections_faulted": sum(1 for s in sections
                                            if s["state"] in ("FAULT", "BLOCKED")),
                    "routes_active": sum(1 for r in routes if r["state"] == "ACTIVE"),
                    "routes_reserved": sum(1 for r in routes
                                           if r["state"] in ("LOCKED", "APPROVED")),
                    "signals_total": len(signals),
                    "signals_faulted": sum(1 for s in signals
                                           if s["op_state"] != "NORMAL"
                                           or s["aspect"] == "FAULT"),
                    "points_total": len(points),
                    "points_faulted": sum(1 for p in points
                                          if p["position"] == "UNKNOWN"
                                          or not p["detected"]),
                    "alarms_active": len(active),
                },
                "alarms_recent": [dict(a) for a in self.alarms_ring[-10:]][::-1],
                "events_recent": [dict(e) for e in self.events_ring[-10:]][::-1],
                "engine": "devstub",
                "engine_note": "DEVELOPMENT STUB — not the railway interlocking",
            }

    # ---- command API ----------------------------------------------------
    def request_route(self, origin, destination, train_id=None, actor="operator"):
        checked = ["I1", "I2", "I3", "I5", "I7"]
        with self._lock:
            candidates = [r for r in self._rts.values()
                          if r["origin"] == origin and r["destination"] == destination]
            if not candidates:
                return self._verdict("REJECTED", "I9",
                                     ["no route is defined from %s to %s"
                                      % (origin, destination)], ["I9"])
            route = candidates[0]
            for section_id in route["sections"]:
                section = self._sec.get(section_id)
                if section is None:
                    return self._reject(route, "I7", checked,
                                        "section %s is unknown; UNKNOWN is never read "
                                        "as CLEAR" % section_id)
                state = section["state"]
                if state in _OCCUPYING:
                    who = ", ".join(section["occupied_by"]) or "an unidentified train"
                    return self._reject(route, "I3", checked,
                                        "section %s is OCCUPIED by %s"
                                        % (section_id, who))
                if state in ("BLOCKED", "FAULT"):
                    return self._reject(route, "I3", checked,
                                        "section %s is %s" % (section_id, state))
                if state == "UNKNOWN":
                    return self._reject(route, "I7", checked,
                                        "section %s state is UNKNOWN" % section_id)
                if state == "RESERVED" and section["reserved_by"] != route["id"]:
                    return self._reject(route, "I2", checked,
                                        "section %s is already RESERVED by route %s"
                                        % (section_id, section["reserved_by"]))
            for point_id, demanded in route["points"].items():
                point = self._pts.get(point_id)
                if point is None:
                    return self._reject(route, "I7", checked,
                                        "point %s is unknown" % point_id)
                if point["lock"] == "LOCKED_MAINTENANCE":
                    return self._reject(route, "I5", checked,
                                        "point %s is LOCKED_MAINTENANCE" % point_id)
                if point["lock"] == "LOCKED_BY_ROUTE" and point["position"] != demanded:
                    return self._reject(route, "I2", checked,
                                        "point %s is LOCKED_BY_ROUTE at %s by route %s "
                                        "but this route demands %s"
                                        % (point_id, point["position"],
                                           point["locked_by"], demanded))
            reasons = ["all %d sections on %s are clear"
                       % (len(route["sections"]), route["id"])]
            for section_id in route["sections"]:
                self._sec[section_id]["state"] = "RESERVED"
                self._sec[section_id]["reserved_by"] = route["id"]
            for point_id, demanded in route["points"].items():
                point = self._pts[point_id]
                point["position"] = demanded
                point["lock"] = "LOCKED_BY_ROUTE"
                point["locked_by"] = route["id"]
                point["detected"] = True
                reasons.append("%s free and detected %s" % (point_id, demanded))
            route["state"] = "LOCKED"
            route["train_id"] = train_id
            self._refresh_sections()
            self._event("route_locked", route["id"], actor,
                        "route %s locked for %s" % (route["id"], train_id or "no train"))
            return self._verdict("APPROVED", None, reasons, checked,
                                 extra={"route_id": route["id"],
                                        "train_id": train_id,
                                        "entry_signal": route["entry_signal"]})

    def _reject(self, route, invariant, checked, reason):
        verdict = self._verdict("REJECTED", invariant, [reason], checked,
                                extra={"route_id": route["id"]})
        self._raise_alarm("INFORMATIONAL", "INTERLOCKING_REJECTION", route["id"],
                          "route %s refused by %s: %s" % (route["id"], invariant, reason))
        return verdict

    def cancel_route(self, route_id, actor):
        with self._lock:
            route = self._rts.get(route_id)
            if route is None:
                return self._verdict("REJECTED", "I9",
                                     ["no such route: %s" % route_id], ["I9"])
            if route["state"] in ("RELEASED",):
                return self._verdict("REJECTED", "I9",
                                     ["route %s is not reserved, nothing to release"
                                      % route_id], ["I9"],
                                     extra={"route_id": route_id})
            for section_id in route["sections"]:
                section = self._sec.get(section_id)
                if section and section["reserved_by"] == route_id:
                    section["reserved_by"] = None
                    if section["state"] == "RESERVED":
                        section["state"] = "CLEAR"
            for point_id in route["points"]:
                point = self._pts.get(point_id)
                if point and point["locked_by"] == route_id:
                    point["lock"] = "UNLOCKED"
                    point["locked_by"] = None
            for signal_id in route["signals"]:
                if signal_id in self._sig:
                    self._sig[signal_id]["aspect"] = "RED"
            route["state"] = "RELEASED"
            route["train_id"] = None
            self._refresh_sections()
            self._event("route_released", route_id, actor,
                        "route %s released by %s" % (route_id, actor))
            return self._verdict("RELEASED", None,
                                 ["route %s released; all signals returned to RED"
                                  % route_id], ["I6"], extra={"route_id": route_id})

    def set_signal(self, signal_id, aspect, actor):
        with self._lock:
            signal = self._sig.get(signal_id)
            if signal is None:
                return self._verdict("REJECTED", "I9",
                                     ["no such signal: %s" % signal_id], ["I9"])
            if aspect in ("GREEN", "YELLOW"):
                locked = [r for r in self._rts.values()
                          if signal_id in r["signals"] and r["state"] in ("LOCKED",
                                                                          "ACTIVE")]
                if not locked:
                    return self._verdict(
                        "REJECTED", "I4",
                        ["no route through %s is LOCKED, so a proceed aspect may not "
                         "be shown" % signal_id], ["I4"], extra={"signal_id": signal_id})
                guarded = self._sec.get(signal["guards_section"], {})
                if guarded.get("state") not in ("CLEAR", "RESERVED"):
                    return self._verdict(
                        "REJECTED", "I4",
                        ["section %s ahead of %s is %s"
                         % (signal["guards_section"], signal_id,
                            guarded.get("state", "UNKNOWN"))], ["I4"],
                        extra={"signal_id": signal_id})
                signal["route_id"] = locked[0]["id"]
            previous = signal["aspect"]
            signal["aspect"] = aspect
            self.signal_hist.setdefault(signal_id, []).append(
                {"tick": self.tick_n, "ts": self._sim_time(), "from": previous,
                 "to": aspect, "actor": actor})
            self._event("signal_aspect", signal_id, actor,
                        "%s %s -> %s" % (signal_id, previous, aspect))
            return self._verdict("APPROVED", None,
                                 ["%s set from %s to %s" % (signal_id, previous, aspect)],
                                 ["I4"], extra={"signal_id": signal_id,
                                                "aspect": aspect})

    def set_point(self, point_id, position, actor):
        with self._lock:
            point = self._pts.get(point_id)
            if point is None:
                return self._verdict("REJECTED", "I9",
                                     ["no such point: %s" % point_id], ["I9"])
            if point["lock"] == "LOCKED_BY_ROUTE":
                return self._verdict("REJECTED", "I5",
                                     ["point %s is LOCKED_BY_ROUTE by %s and may not "
                                      "move" % (point_id, point["locked_by"])], ["I5"],
                                     extra={"point_id": point_id})
            if point["lock"] == "LOCKED_MAINTENANCE":
                return self._verdict("REJECTED", "I5",
                                     ["point %s is LOCKED_MAINTENANCE" % point_id],
                                     ["I5"], extra={"point_id": point_id})
            for section_id in point["protects"]:
                section = self._sec.get(section_id, {})
                if section.get("state") == "OCCUPIED":
                    return self._verdict(
                        "REJECTED", "I5",
                        ["protected section %s is OCCUPIED by %s"
                         % (section_id, ", ".join(section.get("occupied_by", []))
                            or "an unidentified train")], ["I5"],
                        extra={"point_id": point_id})
            previous = point["position"]
            point["position"] = position
            point["detected"] = True
            self._event("point_moved", point_id, actor,
                        "%s %s -> %s" % (point_id, previous, position))
            return self._verdict(
                "APPROVED", None,
                ["point %s moved %s -> %s" % (point_id, previous, position),
                 "development stub: the %d-tick transition is instantaneous here"
                 % point["transition_ticks"]],
                ["I5"], extra={"point_id": point_id, "position": position})

    def train_command(self, train_id, command, actor):
        with self._lock:
            train = self._trn.get(train_id)
            if train is None:
                return self._verdict("REJECTED", "I9",
                                     ["no such train: %s" % train_id], ["I9"])
            previous = train["status"]
            if command == "PAUSE":
                train["status"] = "STOPPED"
            elif command == "RESUME":
                train["status"] = "RUNNING"
            elif command == "STOP":
                train["status"] = "STOPPED"
            elif command == "EMERGENCY_STOP":
                train["status"] = "EMERGENCY_STOP"
                self._raise_alarm("HIGH", "TRAIN_DELAY", train_id,
                                  "emergency stop applied to %s by %s"
                                  % (train_id, actor))
            elif command == "COMMS_LOSS":
                train["status"] = "COMMUNICATION_LOST"
                # I8: loss of communication drives the movement to its most
                # restrictive state. Signals in the train's zone go to RED.
                zone = self._sec.get(train["section"], {}).get("zone")
                for signal in self._sig.values():
                    if signal["zone"] == zone:
                        signal["aspect"] = "RED"
                        signal["op_state"] = "COMMS_LOST"
                self._raise_alarm("CRITICAL", "COMMUNICATION_LOSS", train_id,
                                  "communications lost with %s; zone %s signals "
                                  "driven to RED" % (train_id, zone))
            elif command == "COMMS_RESTORE":
                train["status"] = "STOPPED"
                zone = self._sec.get(train["section"], {}).get("zone")
                for signal in self._sig.values():
                    if signal["zone"] == zone and signal["op_state"] == "COMMS_LOST":
                        signal["op_state"] = "NORMAL"
            train["speed_kmh"] = 0 if train["status"] != "RUNNING" else train[
                "max_speed_kmh"]
            self.train_hist.setdefault(train_id, []).append(
                {"tick": self.tick_n, "ts": self._sim_time(), "from": previous,
                 "to": train["status"], "command": command, "actor": actor})
            self._event("train_command", train_id, actor,
                        "%s %s: %s -> %s" % (train_id, command, previous,
                                             train["status"]))
            return self._verdict("APPROVED", None,
                                 ["%s %s accepted: %s -> %s"
                                  % (train_id, command, previous, train["status"])],
                                 ["I8"], extra={"train_id": train_id,
                                                "command": command,
                                                "status": train["status"]})

    def ack_alarm(self, alarm_id, by):
        with self._lock:
            for alarm in self.alarms_ring:
                if alarm["id"] == alarm_id:
                    # Acknowledges only; never clears the cause (contract section 6).
                    alarm["status"] = "ACKNOWLEDGED"
                    alarm["acknowledged_by"] = by
                    alarm["acknowledged_ts"] = self._sim_time()
                    self._event("alarm_ack", alarm_id, by,
                                "alarm %s acknowledged by %s" % (alarm_id, by))
                    self._publish("alarm", dict(alarm))
                    return dict(alarm)
            return None

    def sim_control(self, action, speed=None):
        with self._lock:
            if action == "START":
                self.paused = False
                self.mode = "NORMAL"
            elif action == "PAUSE":
                self.paused = True
                self.mode = "SIMULATION_PAUSED"
            elif action == "RESUME":
                self.paused = False
                self.mode = "NORMAL"
            elif action == "RESET":
                self.tick_n = 0
                self.events_ring = []
                self.alarms_ring = []
                self.safety_ring = []
                self.train_hist = {}
                self.signal_hist = {}
                self._alarm_seq = 0
                self._event_seq = 0
                self._build()
                self.paused = False
                self.mode = "NORMAL"
            elif action == "SPEED":
                if speed is not None:
                    self.speed = float(speed)
            self._event("sim_control", "simulation", "engineer",
                        "action %s (speed=%s)" % (action, speed))
            return {"ok": True, "action": action, "paused": self.paused,
                    "speed": self.speed, "mode": self.mode, "tick": self.tick_n,
                    "ts": self._sim_time()}

    def load_scenario(self, scenario_id):
        with self._lock:
            known = [s["id"] for s in self.scenarios()]
            if scenario_id not in known:
                return None
            self.scenario = scenario_id
            self._event("scenario_loaded", scenario_id, "engineer",
                        "scenario %s loaded (stub: injects are not applied)"
                        % scenario_id)
            return {"ok": True, "scenario": scenario_id, "tick": self.tick_n,
                    "note": "development stub does not apply scenario injects",
                    "ts": self._sim_time()}
