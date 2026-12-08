// infra/railway/occ/js/pages/network.js (owner: WS3) — PAGE 2, the full network view.
//
// WHY A SEPARATE PAGE FROM THE OVERVIEW MAP: on the Overview the diagram is one card
// among several and shows station names and section states only. Here it is the whole
// screen at full detail — every signal id, point id and platform label — with a
// contextual panel on the right. The operator inspects an asset WITHOUT navigating away,
// because losing sight of the diagram to read a detail is exactly what a control-room
// view must not make you do.
//
// WHAT THE PANEL SHOWS: topology facts (geometry, zone, length, what guards what) joined
// to the live state for that one asset. Every live field is read out of the current
// snapshot by id; nothing is cached from a previous tick and nothing is interpolated. If
// the snapshot has no entry for the selected asset, the panel says so — that is the
// UNKNOWN case of invariant I7 and it is not shown as CLEAR.
//
// FAULT ISOLATION is the schematic's own mode: it dims everything that is not reporting
// FAULT / FAILED / COMMS_LOST / UNKNOWN, so a degraded railway can be read at a glance.
// It dims the healthy rather than brightening the broken, which keeps the colours honest.

import { subscribe, getState, refreshState } from '../core/bus.mjs';
import { registerPage, setSubCrumb } from '../core/router.mjs';
import { topologyIndex } from '../core/topology.mjs';
import { createSchematic } from '../map/schematic.mjs';
import {
  el, card, detailPanel, statusBadge, loadingState, errorState, emptyState,
  filterBar, button, kvList, clear, toast,
} from '../core/ui.mjs';
import {
  fmtDistance, fmtSpeed, fmtTime, fmtNumber, fmtList, fmtDelay, enumInfo, DASH, missing,
} from '../core/fmt.mjs';

let host = null;
let unsubs = [];
let map = null;
let panel = null;
let topo = null;
let lastState = null;
let selection = null;
let searchResults = null;
let bar = null;

function pick(obj, keys, fallback = null) {
  if (!obj) return fallback;
  for (const k of keys) {
    const v = obj[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return fallback;
}

function liveById(listName, id) {
  if (!lastState || !Array.isArray(lastState[listName])) return null;
  return lastState[listName].find((x) => String(pick(x, ['id'], '')) === String(id)) || null;
}

function noLiveNote(what) {
  return 'The current snapshot carries no entry for this ' + what
       + '. Treated as UNKNOWN, never as CLEAR (invariant I7).';
}

// ----------------------------------------------------------- panel builders
function sectionPanel(id) {
  const def = topo.sections.get(String(id));
  const live = liveById('sections', id);
  const state = live ? String(pick(live, ['state', 'status'], 'UNKNOWN')) : null;
  const occupant = live ? pick(live, ['occupied_by', 'train_id', 'train'], null) : null;
  const station = def && def.station ? topo.stations.get(String(def.station)) : null;
  const signals = topo.signalsOfSection.get(String(id)) || [];
  const points = topo.pointsOfSection.get(String(id)) || [];
  const routes = topo.routesTouchingSection.get(String(id)) || [];
  const liveRoutes = routes.filter((r) => {
    const lr = liveById('routes', r.id);
    return lr && ['RESERVED', 'LOCKED', 'ACTIVE', 'APPROVED'].includes(String(pick(lr, ['state'], '')));
  });

  return {
    title: def ? def.name : String(id),
    subtitle: String(id) + (def && def.single_line ? '  ·  single line' : ''),
    badges: [
      statusBadge('section', state || null),
      def && def.zone ? statusBadge({ label: zoneName(def.zone), tone: 'neutral', icon: '⚿' }) : null,
      def && def.exclusive ? statusBadge({ label: 'Exclusive', tone: 'info', icon: '⚿' }) : null,
    ].filter(Boolean),
    sections: [
      {
        title: 'Live state',
        rows: [
          ['State', statusBadge('section', state || null)],
          ['Occupied by', occupant ? el('span', { class: 'mono', text: String(occupant) }) : DASH],
          ['Reserved for route', live ? pick(live, ['reserved_for', 'route', 'route_id'], DASH) : DASH],
          ['Last change', live ? fmtTime(pick(live, ['last_change', 'ts', 'updated_at'], null)) : DASH],
        ],
        note: live ? null : noLiveNote('section'),
      },
      {
        title: 'Topology',
        rows: def ? [
          ['Length', fmtDistance(def.length_m)],
          ['From node', el('span', { class: 'mono', text: String(def.from) })],
          ['To node', el('span', { class: 'mono', text: String(def.to) })],
          ['Station', station ? station.name : DASH],
          ['Platform', def.platform ? String(def.platform) : DASH],
          ['Bidirectional', def.bidirectional ? 'yes' : 'no'],
          ['Zone', def.zone ? zoneName(def.zone) : DASH],
        ] : [['Topology', 'not in GET /api/v1/topology']],
      },
      {
        title: 'Protection',
        rows: [
          ['Signals guarding it', signals.length ? fmtList(signals.map((s) => s.id), 6) : DASH],
          ['Points protecting it', points.length ? fmtList(points.map((p) => p.id), 6) : DASH],
          ['Routes over it', routes.length ? fmtList(routes.map((r) => r.id), 6) : DASH],
          ['Routes live now', liveRoutes.length ? fmtList(liveRoutes.map((r) => r.id), 6) : 'none'],
        ],
      },
    ],
    actions: routes.length ? [{
      label: 'Highlight routes over this section',
      tone: 'info',
      onClick: () => {
        map.highlightRoute(routes[0].id);
        toast('Highlighting ' + routes[0].id + ' (' + routes[0].name + ')', { tone: 'info' });
      },
    }] : [],
  };
}

function signalPanel(id) {
  const def = topo.signals.get(String(id));
  const live = liveById('signals', id);
  const aspect = live ? pick(live, ['aspect', 'current_aspect'], null) : null;
  const op = live ? pick(live, ['op_state', 'operational_state', 'state'], null) : null;
  return {
    title: def ? def.name : String(id),
    subtitle: String(id) + (def ? '  ·  ' + def.type : ''),
    badges: [statusBadge('aspect', aspect), statusBadge('signal_op', op)],
    sections: [
      {
        title: 'Live state',
        rows: [
          ['Aspect', statusBadge('aspect', aspect)],
          ['Operational state', statusBadge('signal_op', op)],
          ['Commanded aspect', live ? pick(live, ['commanded_aspect', 'requested_aspect'], DASH) : DASH],
          ['Last change', live ? fmtTime(pick(live, ['last_change', 'ts'], null)) : DASH],
        ],
        note: live ? null : noLiveNote('signal'),
      },
      {
        title: 'Topology',
        rows: def ? [
          ['Type', def.type],
          ['Guards section', el('span', { class: 'mono', text: String(def.guards_section) })],
          ['Approach from', el('span', { class: 'mono', text: String(def.from_section) })],
          ['Direction', statusBadge('direction', def.direction)],
          ['Zone', zoneName(def.zone)],
          ['Diagram position', def.at ? def.at.join(', ') : DASH],
        ] : [['Topology', 'not in GET /api/v1/topology']],
      },
    ],
  };
}

function pointPanel(id) {
  const def = topo.points.get(String(id));
  const live = liveById('points', id);
  const pos = live ? pick(live, ['position', 'detected_position'], null) : null;
  const lock = live ? pick(live, ['lock', 'lock_state'], null) : null;
  return {
    title: def ? def.name : String(id),
    subtitle: String(id),
    badges: [statusBadge('point_position', pos), statusBadge('point_lock', lock)],
    sections: [
      {
        title: 'Live state',
        rows: [
          ['Detected position', statusBadge('point_position', pos)],
          ['Lock', statusBadge('point_lock', lock)],
          ['Commanded position', live ? pick(live, ['commanded_position', 'demanded'], DASH) : DASH],
          ['Locked by route', live ? pick(live, ['locked_by', 'route', 'route_id'], DASH) : DASH],
          ['Ticks remaining', live && !missing(pick(live, ['ticks_remaining'], null))
            ? fmtNumber(pick(live, ['ticks_remaining'], null)) : DASH],
        ],
        note: live ? null : noLiveNote('point'),
      },
      {
        title: 'Topology',
        rows: def ? [
          ['Common end', el('span', { class: 'mono', text: String(def.common) })],
          ['Normal leads to', el('span', { class: 'mono', text: String(def.normal_to) })],
          ['Reverse leads to', el('span', { class: 'mono', text: String(def.reverse_to) })],
          ['Protects', fmtList(def.protects, 6)],
          ['Transition ticks', fmtNumber(def.transition_ticks)],
          ['Zone', zoneName(def.zone)],
        ] : [['Topology', 'not in GET /api/v1/topology']],
      },
    ],
  };
}

function trainPanel(id) {
  const live = liveById('trains', id);
  const def = topo.trains.get(String(id));
  const secId = live ? pick(live, ['section', 'section_id', 'current_section'], null) : null;
  const sec = secId ? topo.sections.get(String(secId)) : null;
  const offset = live ? pick(live, ['offset_m', 'position_m'], null) : null;
  return {
    title: live ? String(pick(live, ['number', 'id'], id)) : String(id),
    subtitle: String(id) + (def ? '  ·  ' + def.type : ''),
    badges: [
      statusBadge('train_status', live ? pick(live, ['status'], null) : null),
      statusBadge('direction', live ? pick(live, ['direction'], null) : null),
    ],
    sections: [
      {
        title: 'Live state',
        rows: [
          ['Status', statusBadge('train_status', live ? pick(live, ['status'], null) : null)],
          ['Section', sec ? el('span', { class: 'mono', text: secId + ' · ' + sec.name }) : (secId || DASH)],
          ['Offset in section', offset === null
            ? el('span', { class: 'faint', text: DASH + ' not reported' })
            : fmtDistance(offset)],
          ['Speed', fmtSpeed(live ? pick(live, ['speed_kmh', 'speed'], null) : null)],
          ['Delay', fmtDelay(live ? pick(live, ['delay_s', 'delay'], null) : null)],
          ['Destination', live ? pick(live, ['destination'], DASH) : DASH],
          ['Next stop', live ? pick(live, ['next_stop', 'next_station'], DASH) : DASH],
          ['Route', live ? pick(live, ['route', 'route_id'], DASH) : DASH],
          ['Last comms', fmtTime(live ? pick(live, ['last_comms', 'last_contact'], null) : null)],
        ],
        note: live ? null : noLiveNote('train'),
      },
      {
        title: 'Timetable (topology)',
        rows: def ? [
          ['Number', def.number],
          ['Type', def.type],
          ['Max speed', fmtSpeed(def.max_speed_kmh)],
          ['Start section', el('span', { class: 'mono', text: String(def.start_section) })],
          ['Initial status', statusBadge('train_status', def.initial_status)],
        ] : [['Timetable', 'this train is not in the topology list']],
      },
    ],
  };
}

function stationPanel(id) {
  const def = topo.stations.get(String(id));
  const sections = topo.sectionsOfStation.get(String(id)) || [];
  const trains = (lastState && Array.isArray(lastState.trains) ? lastState.trains : [])
    .filter((t) => sections.some((s) => String(s.id) === String(pick(t, ['section', 'section_id', 'current_section'], ''))));
  const rows = sections.map((s) => {
    const live = liveById('sections', s.id);
    return [
      s.id + (s.platform ? ' (' + s.platform + ')' : ''),
      statusBadge('section', live ? pick(live, ['state'], null) : null),
    ];
  });
  return {
    title: def ? def.name : String(id),
    subtitle: String(id) + (def ? '  ·  ' + def.code : ''),
    badges: [
      statusBadge({ label: sections.length + ' sections', tone: 'neutral', icon: '═' }),
      statusBadge({
        label: trains.length + ' train' + (trains.length === 1 ? '' : 's') + ' present',
        tone: trains.length ? 'active' : 'neutral', icon: '▶',
      }),
    ],
    sections: [
      { title: 'Sections and platforms', body: kvList(rows) },
      {
        title: 'Trains here now',
        body: trains.length
          ? kvList(trains.map((t) => [
            String(pick(t, ['number', 'id'], '')),
            statusBadge('train_status', pick(t, ['status'], null)),
          ]))
          : emptyState('No train is on a section of this station in the current snapshot.'),
      },
      {
        title: 'Routes',
        rows: [
          ['Outgoing', fmtList((topo.routesFromStation.get(String(id)) || []).map((r) => r.id), 8)],
          ['Incoming', fmtList((topo.routesToStation.get(String(id)) || []).map((r) => r.id), 8)],
        ],
      },
    ],
    actions: [{ label: 'Open the Stations page', tone: 'info', onClick: () => {
      window.location.hash = '#/stations?id=' + encodeURIComponent(id);
    } }],
  };
}

function platformPanel(id) {
  const hit = topo.platformById.get(String(id));
  if (!hit) return { title: String(id), sections: [{ body: emptyState('Unknown platform id.') }] };
  const { platform, station } = hit;
  const live = liveById('sections', platform.section);
  return {
    title: platform.name || String(id),
    subtitle: String(id) + '  ·  ' + station.name,
    badges: [statusBadge('section', live ? pick(live, ['state'], null) : null)],
    sections: [{
      title: 'Platform',
      rows: [
        ['Station', station.name],
        ['Track section', el('span', { class: 'mono', text: String(platform.section) })],
        ['Section state', statusBadge('section', live ? pick(live, ['state'], null) : null)],
        ['Length', fmtDistance(platform.length_m)],
        ['Occupied by', live ? pick(live, ['occupied_by', 'train_id'], DASH) : DASH],
      ],
      note: live ? null : noLiveNote('platform section'),
    }],
  };
}

function routePanel(id) {
  const def = topo.routes.get(String(id));
  const live = liveById('routes', id);
  return {
    title: def ? def.name : String(id),
    subtitle: String(id),
    badges: [statusBadge('route_state', live ? pick(live, ['state'], null) : null)],
    sections: [
      {
        title: 'Live state',
        rows: [
          ['State', statusBadge('route_state', live ? pick(live, ['state'], null) : null)],
          ['Train', live ? pick(live, ['train_id', 'train'], DASH) : DASH],
          ['Conflicts', live ? fmtList(pick(live, ['conflicts'], []) || [], 6) : DASH],
          ['Last change', fmtTime(live ? pick(live, ['ts', 'last_change'], null) : null)],
        ],
        note: live ? null : 'This route is not in the current snapshot’s route list.',
      },
      {
        title: 'Definition',
        rows: def ? [
          ['Origin', el('span', { class: 'mono', text: String(def.origin) })],
          ['Destination', el('span', { class: 'mono', text: String(def.destination) })],
          ['Direction', statusBadge('direction', def.direction)],
          ['Sections', fmtList(def.sections, 8)],
          ['Points demanded', Object.entries(def.points || {}).map(([k, v]) => k + '=' + v).join(', ') || DASH],
          ['Entry signal', def.entry_signal ? String(def.entry_signal) : DASH],
        ] : [['Definition', 'not in GET /api/v1/topology']],
      },
    ],
    actions: [{
      label: 'Highlight on the diagram', tone: 'info',
      onClick: () => map.highlightRoute(id),
    }],
  };
}

function nodePanel(id) {
  const def = topo.nodes.get(String(id));
  return {
    title: String(id),
    subtitle: def ? 'topology node · ' + def.kind : 'unknown node',
    sections: [{
      title: 'Node',
      rows: def ? [
        ['Kind', def.kind],
        ['Diagram position', def.at ? def.at.join(', ') : DASH],
        ['Point', def.point ? String(def.point) : DASH],
      ] : [['Node', 'not in GET /api/v1/topology']],
    }],
  };
}

function zoneName(zoneId) {
  const z = topo && topo.zones.get(String(zoneId));
  return z ? z.name : String(zoneId || DASH);
}

const PANEL_BUILDERS = {
  section: sectionPanel,
  signal: signalPanel,
  point: pointPanel,
  train: trainPanel,
  station: stationPanel,
  platform: platformPanel,
  route: routePanel,
  node: nodePanel,
};

function renderPanel() {
  if (!panel) return;
  if (!selection || !PANEL_BUILDERS[selection.type]) {
    panel.update(null);
    setSubCrumb(null);
    return;
  }
  try {
    const cfg = PANEL_BUILDERS[selection.type](selection.id);
    panel.update(cfg);
    setSubCrumb(selection.type + ' ' + selection.id);
  } catch (err) {
    console.error('[network] panel build failed:', err);
    panel.update({
      title: String(selection.id),
      sections: [{ body: errorState(err, { title: 'Could not build this detail panel' }) }],
    });
  }
}

// --------------------------------------------------------------- asset search
function allAssets() {
  if (!topo) return [];
  const out = [];
  const add = (type, map, nameOf) => {
    for (const [id, def] of map) out.push({ type, id, name: nameOf(def), def });
  };
  add('section', topo.sections, (d) => d.name);
  add('signal', topo.signals, (d) => d.name);
  add('point', topo.points, (d) => d.name);
  add('station', topo.stations, (d) => d.name);
  add('route', topo.routes, (d) => d.name);
  for (const [id, hit] of topo.platformById) {
    out.push({ type: 'platform', id, name: (hit.platform.name || id) + ' · ' + hit.station.name, def: hit.platform });
  }
  if (lastState && Array.isArray(lastState.trains)) {
    for (const t of lastState.trains) {
      out.push({ type: 'train', id: String(pick(t, ['id'], '')), name: String(pick(t, ['number'], '')), def: t });
    }
  }
  return out;
}

function runSearch() {
  if (!searchResults) return;
  const values = bar.values();
  const q = String(values.q || '').trim().toLowerCase();
  const type = values.type || '';
  clear(searchResults);
  if (!q && !type) {
    searchResults.appendChild(el('p', { class: 'panel__note', text:
      'Type an id or a name, or pick an asset class, to jump to it on the diagram.' }));
    return;
  }
  const hits = allAssets().filter((a) => {
    if (type && a.type !== type) return false;
    if (!q) return true;
    return (a.id + ' ' + (a.name || '')).toLowerCase().includes(q);
  }).slice(0, 40);
  if (!hits.length) {
    searchResults.appendChild(emptyState('Nothing in the topology or the live state matches.'));
    return;
  }
  const list = el('div', { class: 'assetlist' });
  for (const a of hits) {
    list.appendChild(el('button', {
      class: 'assetlist__item', type: 'button',
      on: { click: () => {
        selection = { type: a.type, id: a.id };
        map.setSelection(selection, { silent: true });
        map.focusOn(a.type, a.id);
        renderPanel();
      } },
    }, [
      el('span', { class: 'assetlist__type', text: a.type }),
      el('span', { class: 'mono', text: a.id }),
      el('span', { class: 'assetlist__name faint', text: a.name || '' }),
    ]));
  }
  searchResults.appendChild(list);
}

// -------------------------------------------------------------------- update
function onState(state) {
  lastState = state;
  if (map) map.update(state);
  if (selection) renderPanel();
}

async function buildPage() {
  clear(host);
  const mapHost = el('div', { class: 'sch-host' });

  bar = filterBar({
    compact: true,
    fields: [
      { id: 'q', label: 'Find asset', type: 'search', placeholder: 'id or name…' },
      { id: 'type', label: 'Class', placeholder: 'Any class', options: [
        { value: 'section', label: 'Track section' },
        { value: 'signal', label: 'Signal' },
        { value: 'point', label: 'Point' },
        { value: 'station', label: 'Station' },
        { value: 'platform', label: 'Platform' },
        { value: 'route', label: 'Route' },
        { value: 'train', label: 'Train' },
      ] },
    ],
    onChange: runSearch,
  });
  searchResults = el('div', { class: 'stack' });

  panel = detailPanel({
    title: 'Asset details',
    onClose: () => {
      selection = null;
      if (map) map.setSelection(null, { silent: true });
      renderPanel();
    },
    empty: emptyState(
      'Click a section, signal, point, train, station or platform on the diagram.',
      { hint: 'Or search for it above. The diagram stays on screen while you read.' },
    ),
  });

  const mapCard = card({
    title: 'Schematic network',
    subtitle: 'Full detail. Drag to pan, wheel to zoom, Fit to reset. Layer toggles and '
            + 'fault isolation are on the diagram toolbar.',
    actions: [
      button({ label: 'Clear route highlight', size: 'sm', tone: 'neutral',
        onClick: () => map && map.highlightRoute(null) }),
      button({ label: 'Fit', size: 'sm', tone: 'info', onClick: () => map && map.fit() }),
    ],
  });
  mapCard.el.classList.add('card--map');
  mapCard.body.classList.add('card__body--flush');
  mapCard.body.appendChild(mapHost);

  const searchCard = card({
    title: 'Asset search',
    body: el('div', { class: 'stack' }, [bar.el, searchResults]),
  });

  host.appendChild(el('div', { class: 'workspace' }, [
    el('div', { class: 'workspace__main' }, [mapCard.el, searchCard.el]),
    el('div', { class: 'workspace__side' }, panel.el),
  ]));

  mapHost.appendChild(loadingState('Loading GET /api/v1/topology for the schematic…'));
  try {
    topo = await topologyIndex();
    clear(mapHost);
    map = createSchematic(mapHost, {
      topology: topo.raw,
      detail: 'full',
      showToolbar: true,
      showLegend: true,
    });
    map.el.classList.add('sch-wrap--tall');
    map.on('select', (sel) => {
      selection = (sel && sel.type !== 'background') ? { type: sel.type, id: sel.id } : null;
      renderPanel();
    });
    if (lastState) map.update(lastState);
    runSearch();
    return true;
  } catch (err) {
    clear(mapHost);
    mapHost.appendChild(errorState(err, {
      title: 'The schematic cannot be drawn',
      hint: 'GET /api/v1/topology supplies the geometry. Nothing is drawn without it.',
      onRetry: () => buildPage(),
    }));
    return false;
  }
}

registerPage('network', {
  title: 'Network & Schematic Map',
  async mount(hostEl, ctx) {
    host = hostEl;
    lastState = getState();
    await buildPage();

    // Deep link: #/network?select=section:T_VIA
    const want = ctx && ctx.params && ctx.params.select;
    if (want && map) {
      const [type, ...rest] = String(want).split(':');
      const id = rest.join(':');
      if (type && id && PANEL_BUILDERS[type]) {
        selection = { type, id };
        map.setSelection(selection, { silent: true });
        map.focusOn(type, id);
        renderPanel();
      }
    }

    unsubs.push(subscribe('state', onState));
    const snap = getState();
    if (snap) onState(snap);
    else refreshState().catch((err) => {
      host.insertBefore(errorState(err, {
        title: 'No live state from the SEC',
        hint: 'The diagram geometry comes from the topology, but every state colour and '
            + 'every train position comes from GET /api/v1/state.',
        onRetry: () => refreshState().catch(() => {}),
      }), host.firstChild);
    });
  },
  unmount() {
    unsubs.forEach((fn) => { try { fn(); } catch (e) { /* gone */ } });
    unsubs = [];
    if (map) { map.destroy(); map = null; }
    if (panel) { panel.destroy(); panel = null; }
    setSubCrumb(null);
    selection = null;
    host = null;
  },
});
