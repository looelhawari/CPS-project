# infra/railway/sim/railsim/topology.py (owner: WS1) — loader, referential validation, track graph.
#
# WHY validation is loud and happens once, at load:
# network.json is the single source of truth for the engine, the OCC map and the
# interlocking service (contract section 8). A dangling reference in it — a route
# listing a section that no longer exists, a zone forgetting a section — would not
# crash the engine, it would make the interlocking quietly check fewer things than
# it claims to. That is the worst possible failure mode for a safety model, so every
# cross-reference is resolved here and a TopologyError lists ALL the problems at
# once rather than the first one.
#
# WHY the track graph is derived, never stored:
# Sections declare `from`/`to` nodes; two sections are adjacent iff they share a
# node. Storing an adjacency list in JSON as well would be a second truth that can
# disagree with the first. The same reasoning covers the conflicting-route table:
# conflicts are a *consequence* of the section and point lists, computed here, not
# authored by hand. Today's topology yields 31 conflicting pairs out of the 120
# unordered pairs of 16 routes, and a test pins that number so a topology edit
# cannot silently widen or narrow the interlocking.
#
# WHY no YAML and no schema library: contract section 3 — stdlib only, and the
# browser fetches this same file for the map.
from __future__ import annotations

import itertools
import json
from collections import deque
from typing import Dict, Iterable, List, Optional, Sequence, Set, Tuple

from .model import (
    TRAIN_LENGTH_M,
    Direction,
    Line,
    Node,
    Platform,
    Point,
    PointPosition,
    Route,
    Section,
    Signal,
    Station,
    Train,
    TrainStatus,
    Zone,
)


class TopologyError(Exception):
    """Raised with the complete list of referential problems found at load time."""


class Topology:
    """The loaded, validated network, plus the graph helpers derived from it."""

    def __init__(self, raw: Dict, source_path: Optional[str] = None) -> None:
        self.raw: Dict = raw
        self.source_path = source_path
        self.meta: Dict = raw.get("meta", {})
        self.errors: List[str] = []

        self.lines: Dict[str, Line] = {}
        self.zones: Dict[str, Zone] = {}
        self.stations: Dict[str, Station] = {}
        self.nodes: Dict[str, Node] = {}
        self.sections: Dict[str, Section] = {}
        self.points: Dict[str, Point] = {}
        self.signals: Dict[str, Signal] = {}
        self.routes: Dict[str, Route] = {}
        self.trains: Dict[str, Train] = {}

        self._build()
        self._validate()
        if self.errors:
            raise TopologyError(
                "network.json failed referential validation:\n  - "
                + "\n  - ".join(self.errors)
            )
        self._index_graph()
        self._conflicts = self._compute_conflicts()

    # --- construction ---------------------------------------------------------

    def _build(self) -> None:
        r = self.raw
        for d in r.get("lines", []):
            self.lines[d["id"]] = Line(d["id"], d["name"], d["colour_role"], list(d["sections"]))
        for d in r.get("zones", []):
            self.zones[d["id"]] = Zone(
                d["id"], d["name"], list(d["sections"]), list(d["points"]), list(d["signals"])
            )
        for d in r.get("stations", []):
            self.stations[d["id"]] = Station(
                d["id"], d["name"], d["code"], list(d["at"]), d["zone"],
                [Platform(p["id"], p["name"], p["section"], p["length_m"]) for p in d["platforms"]],
            )
        for d in r.get("nodes", []):
            self.nodes[d["id"]] = Node(d["id"], list(d["at"]), d["kind"], d.get("point"))
        for d in r.get("sections", []):
            self.sections[d["id"]] = Section(
                id=d["id"], name=d["name"], from_node=d["from"], to_node=d["to"],
                length_m=int(d["length_m"]), station=d.get("station"), platform=d.get("platform"),
                zone=d["zone"], exclusive=bool(d.get("exclusive", True)),
                bidirectional=bool(d.get("bidirectional", True)),
                single_line=bool(d.get("single_line", False)),
                geometry=[list(p) for p in d.get("geometry", [])],
            )
        for d in r.get("points", []):
            self.points[d["id"]] = Point(
                id=d["id"], name=d["name"], node=d["node"], at=list(d["at"]), zone=d["zone"],
                common=d["common"], normal_to=d["normal_to"], reverse_to=d["reverse_to"],
                protects=list(d["protects"]), transition_ticks=int(d["transition_ticks"]),
                legs={k: [list(p) for p in v] for k, v in d.get("legs", {}).items()},
            )
        for d in r.get("signals", []):
            self.signals[d["id"]] = Signal(
                id=d["id"], name=d["name"], type=d["type"], zone=d["zone"],
                guards_section=d["guards_section"], from_section=d["from_section"],
                direction=Direction(d["direction"]), at=list(d["at"]),
            )
        for d in r.get("routes", []):
            self.routes[d["id"]] = Route(
                id=d["id"], name=d["name"], origin=d["origin"], destination=d["destination"],
                direction=Direction(d["direction"]), sections=list(d["sections"]),
                points=dict(d.get("points", {})), signals=list(d.get("signals", [])),
                entry_signal=d.get("entry_signal"),
            )
        for d in r.get("trains", []):
            self.trains[d["id"]] = Train(
                id=d["id"], number=d["number"], type=d["type"],
                max_speed_kmh=int(d["max_speed_kmh"]), start_section=d["start_section"],
                start_offset_m=int(d.get("start_offset_m", 0)),
                start_direction=Direction(d["direction"]), destination=d["destination"],
                initial_next_stop=d["next_stop"], initial_status=TrainStatus(d["initial_status"]),
                length_m=TRAIN_LENGTH_M.get(d["type"], 150),
            )

    # --- referential validation ----------------------------------------------

    def _need(self, table: Dict, key: Optional[str], where: str, what: str) -> None:
        if key is None:
            return
        if key not in table:
            self.errors.append(f"{where}: {what} '{key}' does not exist")

    def _validate(self) -> None:
        for s in self.sections.values():
            self._need(self.nodes, s.from_node, s.id, "from-node")
            self._need(self.nodes, s.to_node, s.id, "to-node")
            self._need(self.zones, s.zone, s.id, "zone")
            self._need(self.stations, s.station, s.id, "station")
            if len(s.geometry) < 2:
                self.errors.append(f"{s.id}: geometry needs at least two points")
            if s.length_m <= 0:
                self.errors.append(f"{s.id}: length_m must be positive")
        for n in self.nodes.values():
            self._need(self.points, n.point, n.id, "point")
        for z in self.zones.values():
            for sid in z.sections:
                self._need(self.sections, sid, z.id, "section")
            for pid in z.points:
                self._need(self.points, pid, z.id, "point")
            for gid in z.signals:
                self._need(self.signals, gid, z.id, "signal")
        for st in self.stations.values():
            self._need(self.zones, st.zone, st.id, "zone")
            for pf in st.platforms:
                self._need(self.sections, pf.section, pf.id, "section")
                sec = self.sections.get(pf.section)
                if sec is not None and sec.platform != pf.id:
                    self.errors.append(
                        f"{pf.id}: section {pf.section} does not point back at this platform"
                    )
        for ln in self.lines.values():
            for sid in ln.sections:
                self._need(self.sections, sid, ln.id, "section")
        for p in self.points.values():
            self._need(self.nodes, p.node, p.id, "node")
            self._need(self.zones, p.zone, p.id, "zone")
            for role, sid in (("common", p.common), ("normal_to", p.normal_to),
                              ("reverse_to", p.reverse_to)):
                self._need(self.sections, sid, p.id, role)
            for sid in p.protects:
                self._need(self.sections, sid, p.id, "protected section")
            if p.transition_ticks <= 0:
                self.errors.append(f"{p.id}: transition_ticks must be positive")
            for leg in ("normal", "reverse"):
                if leg not in p.legs:
                    self.errors.append(f"{p.id}: missing '{leg}' leg geometry")
        for g in self.signals.values():
            self._need(self.zones, g.zone, g.id, "zone")
            self._need(self.sections, g.guards_section, g.id, "guarded section")
            self._need(self.sections, g.from_section, g.id, "approach section")
        for rt in self.routes.values():
            self._need(self.sections, rt.origin, rt.id, "origin")
            self._need(self.sections, rt.destination, rt.id, "destination")
            if not rt.sections:
                self.errors.append(f"{rt.id}: route has no sections")
            for sid in rt.sections:
                self._need(self.sections, sid, rt.id, "section")
            for pid, pos in rt.points.items():
                self._need(self.points, pid, rt.id, "point")
                if pos not in (PointPosition.NORMAL, PointPosition.REVERSE):
                    self.errors.append(f"{rt.id}: point {pid} demands illegal position '{pos}'")
            for gid in rt.signals:
                self._need(self.signals, gid, rt.id, "signal")
            if rt.entry_signal is not None:
                self._need(self.signals, rt.entry_signal, rt.id, "entry signal")
                if rt.entry_signal not in rt.signals:
                    self.errors.append(f"{rt.id}: entry signal not in its own signal list")
        for t in self.trains.values():
            self._need(self.sections, t.start_section, t.id, "start section")
            self._need(self.stations, t.destination, t.id, "destination station")
            self._need(self.stations, t.initial_next_stop, t.id, "next-stop station")
            sec = self.sections.get(t.start_section)
            if sec is not None and not 0 <= t.start_offset_m <= sec.length_m:
                self.errors.append(f"{t.id}: start_offset_m outside {t.start_section}")

        # Every section must belong to exactly one zone, and the zone must agree. An
        # unzoned section has no interlocking owner, which is a safety hole, not a
        # cosmetic omission.
        owners: Dict[str, List[str]] = {sid: [] for sid in self.sections}
        for z in self.zones.values():
            for sid in z.sections:
                if sid in owners:
                    owners[sid].append(z.id)
        for sid, zs in owners.items():
            if not zs:
                self.errors.append(f"{sid}: belongs to no zone")
            elif len(zs) > 1:
                self.errors.append(f"{sid}: claimed by several zones {zs}")
            elif self.sections[sid].zone != zs[0]:
                self.errors.append(
                    f"{sid}: declares zone {self.sections[sid].zone} but {zs[0]} lists it"
                )
        for pid, p in self.points.items():
            if pid not in self.zones.get(p.zone, Zone("", "", [], [], [])).points:
                self.errors.append(f"{pid}: zone {p.zone} does not list it")
        for gid, g in self.signals.items():
            if gid not in self.zones.get(g.zone, Zone("", "", [], [], [])).signals:
                self.errors.append(f"{gid}: zone {g.zone} does not list it")

    # --- graph ----------------------------------------------------------------

    def _index_graph(self) -> None:
        self.node_sections: Dict[str, List[str]] = {nid: [] for nid in self.nodes}
        for s in self.sections.values():
            self.node_sections[s.from_node].append(s.id)
            self.node_sections[s.to_node].append(s.id)
        for nid in self.node_sections:
            self.node_sections[nid].sort()

        self.point_by_node: Dict[str, str] = {
            n.point and n.id: n.point for n in self.nodes.values() if n.point
        }
        self.point_by_node = {n.id: n.point for n in self.nodes.values() if n.point}

        # Adjacency for route-finding, which is NOT just "shares a node". At a point
        # node the two diverging legs meet each other geometrically but no train can
        # run from one to the other: the switch connects the common section to ONE leg
        # at a time. Treating the legs as adjacent would make Junction platform 2 look
        # like a sensible way to reach the Northern Line, and a train sent there would
        # arrive and never be able to leave. So a pair of sections at a point node is
        # adjacent only if one of them is the point's common section.
        self.adjacency: Dict[str, List[str]] = {}
        for sid, s in self.sections.items():
            nb: Set[str] = set()
            for nid in (s.from_node, s.to_node):
                pid = self.point_by_node.get(nid)
                common = self.points[pid].common if pid else None
                for other in self.node_sections[nid]:
                    if other == sid:
                        continue
                    if common is None or sid == common or other == common:
                        nb.add(other)
            self.adjacency[sid] = sorted(nb)

        self.station_of_section: Dict[str, Optional[str]] = {
            sid: s.station for sid, s in self.sections.items()
        }
        self.platforms_of_station: Dict[str, List[str]] = {
            st.id: [pf.section for pf in st.platforms] for st in self.stations.values()
        }
        self.routes_from: Dict[str, List[str]] = {sid: [] for sid in self.sections}
        for rt in self.routes.values():
            self.routes_from[rt.origin].append(rt.id)
        for sid in self.routes_from:
            self.routes_from[sid].sort()

        self._dist_cache: Dict[Tuple[str, str], Optional[int]] = {}

    def other_node(self, section_id: str, node_id: str) -> str:
        s = self.sections[section_id]
        return s.to_node if node_id == s.from_node else s.from_node

    def shared_node(self, a: str, b: str) -> Optional[str]:
        sa, sb = self.sections[a], self.sections[b]
        ends_a = {sa.from_node, sa.to_node}
        ends_b = {sb.from_node, sb.to_node}
        common = sorted(ends_a & ends_b)
        return common[0] if common else None

    def onward_sections(self, section_id: str, via_node: str) -> List[str]:
        """Sections reachable by leaving `section_id` through `via_node`."""
        return [s for s in self.node_sections[via_node] if s != section_id]

    def point_at_node(self, node_id: str) -> Optional[str]:
        return self.point_by_node.get(node_id)

    def hops(self, origin: str, target: str) -> Optional[int]:
        """Breadth-first section hop count; None if unreachable. Memoised, pure."""
        key = (origin, target)
        if key in self._dist_cache:
            return self._dist_cache[key]
        if origin == target:
            self._dist_cache[key] = 0
            return 0
        seen = {origin}
        q = deque([(origin, 0)])
        while q:
            cur, d = q.popleft()
            for nxt in self.adjacency[cur]:
                if nxt in seen:
                    continue
                if nxt == target:
                    self._dist_cache[key] = d + 1
                    return d + 1
                seen.add(nxt)
                q.append((nxt, d + 1))
        self._dist_cache[key] = None
        return None

    def hops_to_station(self, section_id: str, station_id: str) -> Optional[int]:
        best: Optional[int] = None
        for pf in self.platforms_of_station.get(station_id, []):
            d = self.hops(section_id, pf)
            if d is not None and (best is None or d < best):
                best = d
        return best

    def nearest_station(self, section_id: str, exclude: Sequence[str] = ()) -> Optional[str]:
        best: Tuple[int, str] | None = None
        for sid in sorted(self.stations):
            if sid in exclude:
                continue
            d = self.hops_to_station(section_id, sid)
            if d is None:
                continue
            if best is None or (d, sid) < best:
                best = (d, sid)
        return best[1] if best else None

    def point_on_section(self, section_id: str, frac: float, from_node: str) -> List[float]:
        """Interpolate a schematic x/y along a section's polyline, so the engine and
        the OCC map can never disagree about where a train is drawn."""
        s = self.sections[section_id]
        pts = [list(map(float, p)) for p in s.geometry]
        if from_node == s.to_node:
            pts.reverse()
        spans = [
            ((pts[i + 1][0] - pts[i][0]) ** 2 + (pts[i + 1][1] - pts[i][1]) ** 2) ** 0.5
            for i in range(len(pts) - 1)
        ]
        total = sum(spans) or 1.0
        want = max(0.0, min(1.0, frac)) * total
        run = 0.0
        for i, span in enumerate(spans):
            if run + span >= want or i == len(spans) - 1:
                t = 0.0 if span == 0 else (want - run) / span
                return [
                    round(pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, 2),
                    round(pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t, 2),
                ]
            run += span
        return [round(pts[-1][0], 2), round(pts[-1][1], 2)]

    # --- static route conflicts (the I2 table) --------------------------------

    def _compute_conflicts(self) -> Dict[str, List[str]]:
        """Two routes conflict if they share any exclusive section, or demand the same
        point in opposing positions. Both halves are needed: sharing a section is the
        flank/head-on case, opposing point positions is the case where the overlap is
        the *switch* rather than the track."""
        out: Dict[str, List[str]] = {rid: [] for rid in self.routes}
        for a, b in itertools.combinations(sorted(self.routes), 2):
            if self.routes_conflict(self.routes[a], self.routes[b]):
                out[a].append(b)
                out[b].append(a)
        for rid in out:
            out[rid].sort()
        return out

    def routes_conflict(self, a: Route, b: Route) -> bool:
        return bool(self.shared_exclusive_sections(a, b)) or bool(self.opposing_points(a, b))

    def shared_exclusive_sections(self, a: Route, b: Route) -> List[str]:
        shared = set(a.sections) & set(b.sections)
        return sorted(sid for sid in shared if self.sections[sid].exclusive)

    def opposing_points(self, a: Route, b: Route) -> List[str]:
        return sorted(
            pid for pid, pos in a.points.items()
            if pid in b.points and b.points[pid] != pos
        )

    def conflicts_of(self, route_id: str) -> List[str]:
        return list(self._conflicts[route_id])

    def conflicting_pairs(self) -> List[Tuple[str, str]]:
        return sorted(
            (a, b) for a, bs in self._conflicts.items() for b in bs if a < b
        )

    def route_pair_count(self) -> int:
        n = len(self.routes)
        return n * (n - 1) // 2


def load_topology(path: str) -> Topology:
    with open(path, "r", encoding="utf-8") as fh:
        raw = json.load(fh)
    return Topology(raw, source_path=path)
