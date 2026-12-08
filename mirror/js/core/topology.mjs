// infra/railway/occ/js/core/topology.js (owner: WS3) — one cached load of GET /api/v1/topology.
//
// WHY CACHE IT: the topology is static for the life of the SEC process (contract §2: one
// model, loaded once). The schematic map, the Overview, the Network page and the Stations
// page all need it. Fetching it per page would be four identical requests against a
// single-threaded stdlib server on every navigation, so it is fetched once and the same
// promise is handed to every caller. A failure is not cached: a retry really retries.
//
// WHY INDEXES: pages constantly need "the sections of this station" or "the routes that
// touch this platform". Building those lookups here means each page does not re-derive
// them, and nothing in the UI invents a relationship the topology did not state.
//
// EXPORTS
//   loadTopology({force?})     -> Promise<topology>        (the raw payload, as loaded)
//   getTopologySync()          -> topology | null          (null before the first load)
//   topologyIndex()            -> Promise<index>
//   index = {
//     sections:Map, signals:Map, points:Map, stations:Map, routes:Map, zones:Map,
//     nodes:Map, lines:Map, trains:Map,            // id -> definition
//     sectionsOfStation:Map,                       // stationId -> [section]
//     platformsOfStation:Map,                      // stationId -> [platform]
//     platformById:Map,                            // platformId -> {platform, station}
//     stationOfSection:Map,                        // sectionId -> station
//     signalsOfSection:Map,                        // sectionId -> [signal] (guards_section)
//     pointsOfSection:Map,                         // sectionId -> [point]  (protects)
//     routesTouchingSection:Map,                   // sectionId -> [route]
//     routesFromStation:Map, routesToStation:Map,  // stationId -> [route]
//     viewbox:[x,y,w,h], networkName:string, disclaimer:string }
//   clearTopology()            -> drop the cache (used by a hard retry)

import { api } from './api.mjs';

let cached = null;
let inflight = null;
let indexCache = null;

export function getTopologySync() { return cached; }

export function clearTopology() {
  cached = null;
  inflight = null;
  indexCache = null;
}

export function loadTopology(opts = {}) {
  if (opts.force) clearTopology();
  if (cached) return Promise.resolve(cached);
  if (inflight) return inflight;
  inflight = api.topology()
    .then((topo) => {
      cached = topo;
      inflight = null;
      return topo;
    })
    .catch((err) => {
      inflight = null;                 // a failure must not be sticky
      throw err;
    });
  return inflight;
}

function byId(list) {
  const m = new Map();
  for (const item of (list || [])) if (item && item.id != null) m.set(String(item.id), item);
  return m;
}

function pushTo(map, key, value) {
  if (key == null) return;
  const k = String(key);
  if (!map.has(k)) map.set(k, []);
  map.get(k).push(value);
}

function buildIndex(topo) {
  const sections = byId(topo.sections);
  const stations = byId(topo.stations);
  const idx = {
    raw: topo,
    sections,
    signals: byId(topo.signals),
    points: byId(topo.points),
    stations,
    routes: byId(topo.routes),
    zones: byId(topo.zones),
    nodes: byId(topo.nodes),
    lines: byId(topo.lines),
    trains: byId(topo.trains),
    sectionsOfStation: new Map(),
    platformsOfStation: new Map(),
    platformById: new Map(),
    stationOfSection: new Map(),
    signalsOfSection: new Map(),
    pointsOfSection: new Map(),
    routesTouchingSection: new Map(),
    routesFromStation: new Map(),
    routesToStation: new Map(),
    viewbox: (topo.meta && topo.meta.viewbox) || [0, 0, 1800, 480],
    networkName: (topo.meta && topo.meta.network_name) || '',
    disclaimer: (topo.meta && topo.meta.disclaimer) || '',
  };

  for (const s of (topo.sections || [])) {
    if (s.station) {
      pushTo(idx.sectionsOfStation, s.station, s);
      idx.stationOfSection.set(String(s.id), stations.get(String(s.station)) || null);
    }
  }
  for (const st of (topo.stations || [])) {
    idx.platformsOfStation.set(String(st.id), (st.platforms || []).slice());
    for (const pf of (st.platforms || [])) {
      idx.platformById.set(String(pf.id), { platform: pf, station: st });
    }
  }
  for (const sg of (topo.signals || [])) {
    pushTo(idx.signalsOfSection, sg.guards_section, sg);
  }
  for (const pt of (topo.points || [])) {
    for (const sec of (pt.protects || [])) pushTo(idx.pointsOfSection, sec, pt);
  }
  for (const r of (topo.routes || [])) {
    for (const sec of (r.sections || [])) pushTo(idx.routesTouchingSection, sec, r);
    // "From/to this station" is derived from the route's origin/destination SECTION,
    // because that is the only link the topology actually states.
    const origin = sections.get(String(r.origin));
    const dest = sections.get(String(r.destination));
    if (origin && origin.station) pushTo(idx.routesFromStation, origin.station, r);
    if (dest && dest.station) pushTo(idx.routesToStation, dest.station, r);
  }
  return idx;
}

export function topologyIndex(opts = {}) {
  if (indexCache && !opts.force) return Promise.resolve(indexCache);
  return loadTopology(opts).then((topo) => {
    indexCache = buildIndex(topo);
    return indexCache;
  });
}

export default { loadTopology, topologyIndex, getTopologySync, clearTopology };
