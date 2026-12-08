// infra/railway/occ/js/pages/stations.js (owner: WS3) — PAGE 7, stations and platforms.
//
// WHY A STATION PAGE AT ALL, GIVEN THE MAP: the schematic answers "where", this page
// answers "what is happening at this place" — which platform is free, which trains are
// standing, which routes lead in and out, and whether anything here is alarming. On a
// real panel that is a different question asked by a different person.
//
// HOW A STATION'S STATE IS DERIVED, AND WHY THAT IS NOT INVENTION: the SEC has
// GET /api/v1/stations, and it is used when it answers. The per-platform occupancy, the
// trains present and the connected tracks are joined from the live section and train
// lists by the relationships the TOPOLOGY states (section.station, section.platform,
// train.section) — the OCC never guesses that a train is at a station because it looks
// close on the diagram. A station whose sections are all missing from the snapshot shows
// UNKNOWN, never CLEAR (invariant I7).
//
// Alarms and comms per station are filtered from the live alarm list by asset id: the
// station, its sections, its platforms, its signals and its points. If the engine
// attributes an alarm to an asset this page does not know about, the alarm still shows
// up on the Alarms page — this page says it is filtered, so nothing looks complete that
// is not.

import { subscribe, getState, refreshState } from '../core/bus.mjs';
import { registerPage, setSubCrumb, navigate } from '../core/router.mjs';
import { topologyIndex } from '../core/topology.mjs';
import { api } from '../core/api.mjs';
import {
  el, card, dataTable, detailPanel, statusBadge, kpiCard, loadingState, emptyState,
  errorState, button, kvList, clear, countPills,
} from '../core/ui.mjs';
import {
  fmtDistance, fmtSpeed, fmtDelay, fmtTime, fmtNumber, fmtList, DASH,
} from '../core/fmt.mjs';

let host = null;
let unsubs = [];
let topo = null;
let lastState = null;
let selectedId = null;
let table = null;
let panel = null;
let kpiHost = null;
let kpiEls = new Map();
let platformHost = null;
let apiStations = null;        // GET /api/v1/stations, when it answers
let apiStationsError = null;

function pick(obj, keys, fallback = null) {
  if (!obj) return fallback;
  for (const k of keys) {
    const v = obj[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return fallback;
}

function liveSection(id) {
  if (!lastState || !Array.isArray(lastState.sections)) return null;
  return lastState.sections.find((s) => String(pick(s, ['id'], '')) === String(id)) || null;
}

function sectionState(id) {
  const live = liveSection(id);
  return live ? String(pick(live, ['state', 'status'], 'UNKNOWN')) : null;
}

function liveApiStation(id) {
  if (!apiStations) return null;
  const list = Array.isArray(apiStations) ? apiStations : (apiStations.stations || []);
  return list.find((s) => String(pick(s, ['id'], '')) === String(id)) || null;
}

function trainsAtStation(stationId) {
  const secs = (topo.sectionsOfStation.get(String(stationId)) || []).map((s) => String(s.id));
  const list = lastState && Array.isArray(lastState.trains) ? lastState.trains : [];
  return list.filter((t) => secs.includes(String(pick(t, ['section', 'section_id', 'current_section'], ''))));
}

/** Worst-case roll-up of a station's own sections. UNKNOWN is never folded into CLEAR. */
function stationRollup(stationId) {
  const secs = topo.sectionsOfStation.get(String(stationId)) || [];
  const states = secs.map((s) => sectionState(s.id) || 'UNKNOWN');
  if (!states.length) return { state: 'UNKNOWN', states };
  const order = ['FAULT', 'BLOCKED', 'UNKNOWN', 'OCCUPIED', 'RESERVED', 'CLEAR'];
  for (const want of order) if (states.includes(want)) return { state: want, states };
  return { state: 'UNKNOWN', states };
}

function stationAssets(stationId) {
  const secs = topo.sectionsOfStation.get(String(stationId)) || [];
  const ids = new Set([String(stationId)]);
  for (const s of secs) {
    ids.add(String(s.id));
    if (s.platform) ids.add(String(s.platform));
    for (const sg of (topo.signalsOfSection.get(String(s.id)) || [])) ids.add(String(sg.id));
    for (const pt of (topo.pointsOfSection.get(String(s.id)) || [])) ids.add(String(pt.id));
  }
  return ids;
}

function alarmsForStation(stationId) {
  const ids = stationAssets(stationId);
  const list = lastState && Array.isArray(lastState.alarms_recent) ? lastState.alarms_recent : [];
  return list.filter((a) => ids.has(String(pick(a, ['asset', 'asset_id', 'object', 'source'], ''))));
}

/** Comms status for a station: the worst comms fact its own assets report. */
function commsForStation(stationId) {
  const ids = stationAssets(stationId);
  const signals = (lastState && Array.isArray(lastState.signals) ? lastState.signals : [])
    .filter((s) => ids.has(String(pick(s, ['id'], ''))));
  const trains = trainsAtStation(stationId);
  const lostSignals = signals.filter((s) =>
    String(pick(s, ['op_state', 'operational_state', 'state'], '')) === 'COMMS_LOST');
  const lostTrains = trains.filter((t) => String(pick(t, ['status'], '')) === 'COMMUNICATION_LOST');
  if (lostSignals.length || lostTrains.length) {
    return {
      label: 'Comms lost: ' + [
        lostSignals.length ? lostSignals.length + ' signal(s)' : null,
        lostTrains.length ? lostTrains.length + ' train(s)' : null,
      ].filter(Boolean).join(', '),
      tone: 'critical',
      icon: '⌁',
    };
  }
  if (!signals.length && !trains.length) {
    return { label: 'No comms-bearing asset reported', tone: 'unknown', icon: '?' };
  }
  return { label: 'All reporting assets in contact', tone: 'ok', icon: '✓' };
}

// --------------------------------------------------------------------- KPIs
function renderKpis() {
  if (!kpiHost) return;
  const stations = Array.from(topo.stations.values());
  let platforms = 0;
  let occupiedPlatforms = 0;
  let unknownPlatforms = 0;
  for (const st of stations) {
    for (const pf of (st.platforms || [])) {
      platforms += 1;
      const s = sectionState(pf.section);
      if (s === null || s === 'UNKNOWN') unknownPlatforms += 1;
      else if (s === 'OCCUPIED') occupiedPlatforms += 1;
    }
  }
  const faulted = stations.filter((st) => stationRollup(st.id).state === 'FAULT').length;

  const specs = [
    { id: 'stations', label: 'Stations', icon: '⌂', value: stations.length, tone: 'info',
      hint: 'Stations in GET /api/v1/topology' },
    { id: 'platforms', label: 'Platforms', icon: '═', value: platforms, tone: 'neutral',
      hint: 'Platforms declared across all stations in the topology' },
    { id: 'occupied', label: 'Platforms occupied', icon: '●', value: occupiedPlatforms, tone: 'active',
      hint: 'Platform sections whose live state is OCCUPIED' },
    { id: 'unknown', label: 'Platforms unknown', icon: '?', value: unknownPlatforms,
      tone: unknownPlatforms > 0 ? 'unknown' : 'ok',
      hint: 'Platform sections absent from the snapshot or reported UNKNOWN — not CLEAR (I7)' },
    { id: 'faulted', label: 'Stations with a fault', icon: '⚠', value: faulted,
      tone: faulted > 0 ? 'critical' : 'ok',
      hint: 'Stations with at least one section in FAULT' },
  ];
  for (const spec of specs) {
    let inst = kpiEls.get(spec.id);
    if (!inst) {
      inst = kpiCard({ label: spec.label, icon: spec.icon, hint: spec.hint });
      kpiEls.set(spec.id, inst);
      kpiHost.appendChild(inst.el);
    }
    inst.update({ value: fmtNumber(spec.value), tone: spec.tone });
  }
}

// ------------------------------------------------------------- station table
const COLUMNS = [
  { id: 'code', label: 'Code', width: 72,
    get: (r) => r.def.code,
    render: (r) => el('span', { class: 'mono', text: String(r.def.code || DASH) }) },
  { id: 'name', label: 'Station', width: 200, get: (r) => r.def.name },
  { id: 'state', label: 'Roll-up state', width: 140,
    get: (r) => r.rollup.state,
    render: (r) => statusBadge('section', r.rollup.state) },
  { id: 'platforms', label: 'Platforms', align: 'right', width: 90,
    get: (r) => (r.def.platforms || []).length },
  { id: 'free', label: 'Platforms free', align: 'right', width: 110,
    get: (r) => r.free },
  { id: 'trains', label: 'Trains present', align: 'right', width: 110,
    get: (r) => r.trains.length },
  { id: 'alarms', label: 'Alarms', align: 'right', width: 86,
    get: (r) => r.alarms.length,
    render: (r) => (r.alarms.length
      ? statusBadge({ label: String(r.alarms.length), tone: 'danger', icon: '⚠', size: 'sm' })
      : el('span', { class: 'faint mono', text: '0' })) },
  { id: 'comms', label: 'Comms', width: 210,
    get: (r) => r.comms.label,
    render: (r) => statusBadge({ label: r.comms.label, tone: r.comms.tone, icon: r.comms.icon, size: 'sm' }) },
  { id: 'zone', label: 'Zone', width: 190,
    get: (r) => zoneName(r.def.zone) },
];

function zoneName(id) {
  const z = topo && topo.zones.get(String(id));
  return z ? z.name : String(id || DASH);
}

function stationRows() {
  return Array.from(topo.stations.values()).map((def) => {
    const rollup = stationRollup(def.id);
    const platforms = (def.platforms || []).map((pf) => ({
      pf, state: sectionState(pf.section),
    }));
    return {
      id: def.id,
      def,
      rollup,
      platforms,
      free: platforms.filter((p) => p.state === 'CLEAR').length,
      trains: trainsAtStation(def.id),
      alarms: alarmsForStation(def.id),
      comms: commsForStation(def.id),
    };
  });
}

// ------------------------------------------------- platform occupancy board
function renderPlatformBoard() {
  if (!platformHost) return;
  clear(platformHost);
  const board = el('div', { class: 'pfboard' });
  for (const st of topo.stations.values()) {
    const col = el('div', { class: 'pfboard__station' });
    col.appendChild(el('button', {
      class: 'pfboard__name', type: 'button',
      on: { click: () => select(st.id) },
    }, [
      el('span', { class: 'mono', text: st.code || st.id }),
      el('span', { text: ' ' + st.name }),
    ]));
    if (!(st.platforms || []).length) {
      col.appendChild(el('p', { class: 'panel__note', text: 'No platforms in the topology.' }));
    }
    for (const pf of (st.platforms || [])) {
      const state = sectionState(pf.section);
      const live = liveSection(pf.section);
      const occupant = live ? pick(live, ['occupied_by', 'train_id', 'train'], null) : null;
      const train = occupant
        ? (lastState.trains || []).find((t) => String(pick(t, ['id'], '')) === String(occupant))
        : (trainsAtStation(st.id).find((t) =>
          String(pick(t, ['section', 'section_id', 'current_section'], '')) === String(pf.section)) || null);
      col.appendChild(el('div', {
        class: 'pfslot', dataset: { state: state || 'UNKNOWN' },
        on: { click: () => select(st.id) },
      }, [
        el('div', { class: 'pfslot__head' }, [
          el('span', { class: 'pfslot__name', text: pf.name || pf.id }),
          statusBadge('section', state),
        ]),
        el('div', { class: 'pfslot__meta' }, [
          el('span', { class: 'mono faint', text: String(pf.section) }),
          el('span', { class: 'faint', text: '  ' + fmtDistance(pf.length_m) }),
        ]),
        el('div', { class: 'pfslot__train' }, train
          ? el('span', {}, [
            el('span', { class: 'mono', text: String(pick(train, ['number', 'id'], '')) }),
            ' ',
            statusBadge('train_status', pick(train, ['status'], null)),
          ])
          : el('span', { class: 'faint', text: state === 'CLEAR' ? 'free' : 'no train reported' })),
      ]));
    }
    board.appendChild(col);
  }
  platformHost.appendChild(board);
  platformHost.appendChild(el('p', { class: 'panel__note', text:
    'A platform is shown as occupied only when its own track section reports OCCUPIED. '
    + 'A platform whose section is missing from the snapshot shows UNKNOWN — it is not '
    + 'assumed free (invariant I7).' }));
}

// -------------------------------------------------------------------- detail
function renderDetail() {
  if (!panel) return;
  if (!selectedId) { panel.update(null); setSubCrumb(null); return; }
  const def = topo.stations.get(String(selectedId));
  if (!def) {
    panel.update({
      title: String(selectedId),
      sections: [{ body: emptyState('No station with this id in the topology.') }],
    });
    return;
  }
  setSubCrumb(def.code || def.id);

  const rollup = stationRollup(def.id);
  const sections = topo.sectionsOfStation.get(String(def.id)) || [];
  const trains = trainsAtStation(def.id);
  const alarms = alarmsForStation(def.id);
  const comms = commsForStation(def.id);
  const fromRoutes = topo.routesFromStation.get(String(def.id)) || [];
  const toRoutes = topo.routesToStation.get(String(def.id)) || [];
  const apiSt = liveApiStation(def.id);

  const sectionRows = sections.map((s) => {
    const live = liveSection(s.id);
    return [
      el('span', { class: 'mono', text: s.id }),
      el('span', { class: 'row row--tight' }, [
        statusBadge('section', live ? pick(live, ['state'], null) : null),
        el('span', { class: 'faint', text: s.name + (s.platform ? '  (' + s.platform + ')' : '') }),
      ]),
    ];
  });

  const platformRows = (def.platforms || []).map((pf) => {
    const state = sectionState(pf.section);
    const live = liveSection(pf.section);
    return [
      pf.name || pf.id,
      el('span', { class: 'row row--tight' }, [
        statusBadge('section', state),
        el('span', { class: 'faint mono', text: pf.section }),
        el('span', { class: 'faint', text: fmtDistance(pf.length_m) }),
        live && pick(live, ['occupied_by', 'train_id'], null)
          ? el('span', { class: 'mono', text: String(pick(live, ['occupied_by', 'train_id'], '')) })
          : null,
      ]),
    ];
  });

  const trainBody = trains.length
    ? el('div', { class: 'stack' }, trains.map((t) => el('button', {
      class: 'linkrow', type: 'button',
      on: { click: () => navigate('trains', { id: pick(t, ['id'], '') }) },
    }, [
      el('span', { class: 'mono', text: String(pick(t, ['number', 'id'], '')) }),
      statusBadge('train_status', pick(t, ['status'], null)),
      el('span', { class: 'faint', text: String(pick(t, ['section', 'section_id'], '')) }),
      el('span', { class: 'faint', text: fmtSpeed(pick(t, ['speed_kmh', 'speed'], null)) }),
      el('span', { class: 'faint', text: fmtDelay(pick(t, ['delay_s', 'delay'], null)) }),
    ])))
    : emptyState('No train is on one of this station’s sections in the current snapshot.');

  const alarmBody = alarms.length
    ? el('div', { class: 'stack' }, alarms.map((a) => el('div', { class: 'linkrow' }, [
      statusBadge('alarm_severity', pick(a, ['severity'], null)),
      statusBadge('alarm_status', pick(a, ['status'], null)),
      el('span', { class: 'mono faint', text: String(pick(a, ['asset', 'asset_id'], '')) }),
      el('span', { text: String(pick(a, ['message', 'text'], '')) }),
      el('span', { class: 'faint', text: fmtTime(pick(a, ['ts', 'sim_time'], null)) }),
    ])))
    : emptyState('No alarm in the recent window is attributed to an asset of this station.');

  panel.update({
    title: def.name,
    subtitle: def.id + '  ·  ' + (def.code || '') + '  ·  ' + zoneName(def.zone),
    badges: [
      statusBadge('section', rollup.state),
      statusBadge({ label: comms.label, tone: comms.tone, icon: comms.icon, size: 'sm' }),
      statusBadge({
        label: trains.length + ' train' + (trains.length === 1 ? '' : 's'),
        tone: trains.length ? 'active' : 'neutral', icon: '▶', size: 'sm',
      }),
    ],
    sections: [
      {
        title: 'Occupancy',
        body: countPills([
          ['platforms', (def.platforms || []).length, 'neutral'],
          ['free', (def.platforms || []).filter((p) => sectionState(p.section) === 'CLEAR').length, 'ok'],
          ['occupied', (def.platforms || []).filter((p) => sectionState(p.section) === 'OCCUPIED').length, 'active'],
          ['unknown', (def.platforms || []).filter((p) => {
            const s = sectionState(p.section);
            return s === null || s === 'UNKNOWN';
          }).length, 'unknown'],
        ]),
        note: 'Roll-up state is the worst state among this station’s own sections.',
      },
      { title: 'Platforms', body: platformRows.length ? kvList(platformRows) : emptyState('None declared.') },
      { title: 'Connected track sections', body: sectionRows.length ? kvList(sectionRows) : emptyState('None.') },
      { title: 'Trains here now', body: trainBody },
      {
        title: 'Routes',
        rows: [
          ['Outgoing', fromRoutes.length ? fmtList(fromRoutes.map((r) => r.id), 8) : DASH],
          ['Incoming', toRoutes.length ? fmtList(toRoutes.map((r) => r.id), 8) : DASH],
        ],
        note: 'Derived from each route’s origin/destination SECTION in the topology — '
            + 'the only station link the model states.',
      },
      { title: 'Alarms attributed to this station', body: alarmBody },
      {
        title: 'Comms',
        rows: [
          ['Status', statusBadge({ label: comms.label, tone: comms.tone, icon: comms.icon })],
          ['Signals in this station', fmtNumber(sections.reduce(
            (n, s) => n + (topo.signalsOfSection.get(String(s.id)) || []).length, 0))],
        ],
        note: 'Derived from signal op_state and train status. The SEC does not publish a '
            + 'per-station comms field; if it starts to, this panel will show it instead.',
      },
      apiSt ? {
        title: 'GET /api/v1/stations/' + def.id,
        body: kvList(Object.entries(apiSt)
          .filter(([, v]) => typeof v !== 'object')
          .map(([k, v]) => [k, String(v)])),
        note: 'The SEC’s own station record, shown as returned.',
      } : {
        title: 'GET /api/v1/stations',
        body: apiStationsError
          ? errorState(apiStationsError, { title: 'The station endpoint did not answer' })
          : emptyState('The endpoint answered, but with no record for this station id.'),
      },
    ],
    actions: [
      { label: 'Show on the map', tone: 'info',
        onClick: () => navigate('network', { select: 'station:' + def.id }) },
    ],
  });
}

function select(id) {
  selectedId = id || null;
  if (table) table.setSelected(selectedId);
  renderDetail();
}

// -------------------------------------------------------------------- update
function render() {
  const rows = stationRows();
  renderKpis();
  if (!table) {
    table = dataTable({
      columns: COLUMNS,
      rows,
      rowKey: (r) => r.id,
      searchPlaceholder: 'Search stations, codes, zones…',
      filters: [
        { id: 'state', label: 'Roll-up state', get: (r) => r.rollup.state, options:
          ['CLEAR', 'OCCUPIED', 'RESERVED', 'BLOCKED', 'FAULT', 'UNKNOWN']
            .map((v) => ({ value: v, label: v })) },
      ],
      sort: { col: 'code', dir: 'asc' },
      onRowClick: (r) => select(r.id),
      selectedKey: selectedId,
      emptyMessage: 'No stations in GET /api/v1/topology.',
    });
    return table;
  }
  table.update(rows);
  table.setSelected(selectedId);
  renderPlatformBoard();
  renderDetail();
  return table;
}

function onState(state) {
  lastState = state;
  render();
}

registerPage('stations', {
  title: 'Stations & Platforms',
  async mount(hostEl, ctx) {
    host = hostEl;
    lastState = getState();
    selectedId = (ctx && ctx.params && ctx.params.id) || null;

    clear(host);
    host.appendChild(el('div', { class: 'page-head' }, [
      el('h2', { text: 'Stations and platforms' }),
      el('p', { text:
        'Station and platform structure from GET /api/v1/topology, joined to the live '
        + 'section, train and alarm lists. Occupancy is read from each platform’s own '
        + 'track section — never inferred from how close a train looks.' }),
    ]));

    kpiHost = el('div', { class: 'grid grid--kpis' });
    host.appendChild(kpiHost);

    const boot = loadingState('Loading GET /api/v1/topology…');
    host.appendChild(boot);

    try {
      topo = await topologyIndex();
    } catch (err) {
      boot.remove();
      host.appendChild(errorState(err, {
        title: 'Stations cannot be listed',
        hint: 'Station and platform structure comes from GET /api/v1/topology. Nothing is '
            + 'listed from memory.',
        onRetry: () => { navigate('stations'); },
      }));
      return;
    }
    boot.remove();

    platformHost = el('div');
    panel = detailPanel({
      title: 'Station details',
      onClose: () => select(null),
      empty: emptyState('Pick a station.', {
        hint: 'Platforms, connected tracks, trains present, routes, alarms and comms '
            + 'appear here.',
      }),
    });

    const tableInst = render();
    const listCard = card({
      title: 'All stations',
      subtitle: 'Roll-up state is the worst state among the station’s own sections.',
      body: tableInst.el,
    });
    const boardCard = card({
      title: 'Platform occupancy',
      subtitle: 'Every platform in the network, with the live state of its track section.',
      body: platformHost,
    });

    host.appendChild(el('div', { class: 'grid grid--split', style: { marginTop: 'var(--gap)' } }, [
      el('div', { class: 'stack' }, [listCard.el, boardCard.el]),
      panel.el,
    ]));

    renderPlatformBoard();
    renderDetail();

    // The SEC's own station endpoint, used when it answers. The page works without it;
    // it simply says so in the detail panel instead of inventing a record.
    api.stations()
      .then((payload) => { apiStations = payload; renderDetail(); })
      .catch((err) => { apiStationsError = err; renderDetail(); });

    unsubs.push(subscribe('state', onState));
    const snap = getState();
    if (snap) onState(snap);
    else refreshState().catch((err) => {
      host.insertBefore(errorState(err, {
        title: 'No live state from the SEC',
        hint: 'The structure above is topology; every state badge needs '
            + 'GET /api/v1/state.',
        onRetry: () => refreshState().catch(() => {}),
      }), host.firstChild);
    });
  },
  unmount() {
    unsubs.forEach((fn) => { try { fn(); } catch (e) { /* gone */ } });
    unsubs = [];
    if (panel) { panel.destroy(); panel = null; }
    table = null;
    kpiEls = new Map();
    apiStations = null;
    apiStationsError = null;
    setSubCrumb(null);
    host = null;
  },
});
