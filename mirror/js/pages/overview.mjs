// infra/railway/occ/js/pages/overview.js (owner: WS3) — PAGE 1, the operations overview.
//
// WHY THIS PAGE EXISTS: it is the one screen an operator leaves up. Everything on it
// answers "is the railway behaving, and if not, where". So it carries the global
// operational header, the twelve KPIs, the live schematic, the train activity table, the
// infrastructure health split and the active alarms/events — and nothing else.
//
// WHERE EVERY NUMBER COMES FROM (contract §9, no exceptions):
//  * The twelve KPI cards read state.kpis ONLY. A key the engine does not send shows
//    "—", never a zero: a missing KPI and a KPI of zero are different facts. Any extra
//    key state.kpis grows later is rendered automatically as a thirteenth-plus card, so
//    the page cannot quietly hide engine data.
//  * The train table reads state.trains. Columns the engine does not populate show "—".
//  * Infrastructure health is COUNTED from state.sections / signals / points / trains
//    through fmt.healthOf(). It is a derivation of live values, not a separate metric.
//  * Alarms and events come from state.alarms_recent / state.events_recent, which is
//    what the stream pushes. The full history lives on the Alarms and Timeline pages and
//    this card says so rather than pretending to be complete.
//  * No trend, sparkline or delta is drawn anywhere: GET /api/v1/state carries no
//    history, so a trend here would be invented.

import { subscribe, getState, getStatus, refreshState } from '../core/bus.mjs';
import { registerPage, navigate } from '../core/router.mjs';
import { topologyIndex } from '../core/topology.mjs';
import { createOpHeader } from '../core/opheader.mjs';
import { createSchematic } from '../map/schematic.mjs';
import {
  el, card, kpiCard, dataTable, statusBadge, loadingState, errorState,
  tabs, filterBar, button, clear,
} from '../core/ui.mjs';
import {
  fmtSpeed, fmtDelay, fmtTime, fmtNumber, enumInfo, healthOf, DASH, missing,
} from '../core/fmt.mjs';

// --------------------------------------------------------------- KPI catalog
// The twelve cards, in reading order. `key` is the exact state.kpis field; `tone` is a
// function of the live value so a faulted count turns the card without a second source.
const KPI_CARDS = [
  { key: 'trains_total',     label: 'Trains',            icon: '▶', tone: () => 'info' },
  { key: 'trains_moving',    label: 'Trains moving',     icon: '→', tone: () => 'active' },
  { key: 'trains_stopped',   label: 'Trains stopped',    icon: '■', tone: () => 'neutral' },
  { key: 'sections_occupied', label: 'Sections occupied', icon: '●', tone: () => 'active' },
  { key: 'sections_clear',   label: 'Sections clear',    icon: '○', tone: () => 'ok' },
  { key: 'sections_faulted', label: 'Sections faulted',  icon: '⚠', tone: (v) => (v > 0 ? 'critical' : 'ok') },
  { key: 'routes_active',    label: 'Routes active',     icon: '⇄', tone: () => 'active' },
  { key: 'routes_reserved',  label: 'Routes reserved',   icon: '⚿', tone: () => 'info' },
  { key: 'signals_total',    label: 'Signals',           icon: '●', tone: () => 'neutral' },
  { key: 'signals_faulted',  label: 'Signals faulted',   icon: '⚠', tone: (v) => (v > 0 ? 'critical' : 'ok') },
  { key: 'points_faulted',   label: 'Points faulted',    icon: '⚠', tone: (v) => (v > 0 ? 'critical' : 'ok'),
    sub: (kpis) => (missing(kpis.points_total) ? '' : 'of ' + kpis.points_total + ' points') },
  { key: 'alarms_active',    label: 'Alarms active',     icon: '⚠', tone: (v) => (v > 0 ? 'danger' : 'ok') },
];
const KPI_KEYS_SHOWN = new Set(KPI_CARDS.map((c) => c.key).concat(['points_total']));

const HEALTH_CLASSES = [
  { id: 'sections', label: 'Track sections', kind: 'section', field: 'sections', page: 'tracks',
    value: (a) => a.state },
  { id: 'signals', label: 'Signals', kind: 'signal_op', field: 'signals', page: 'signals',
    value: (a) => (a.op_state || a.operational_state || a.state) },
  { id: 'points', label: 'Points', kind: 'point_position', field: 'points', page: 'tracks',
    value: (a) => (a.position || a.detected_position) },
  { id: 'trains', label: 'Trains', kind: 'train_status', field: 'trains', page: 'trains',
    value: (a) => a.status },
];
const HEALTH_BUCKETS = ['normal', 'degraded', 'faulty', 'unknown'];

function pick(obj, keys, fallback = null) {
  if (!obj) return fallback;
  for (const k of keys) {
    const v = obj[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return fallback;
}

// ---------------------------------------------------------------- page state
let host = null;
let unsubs = [];
let header = null;
let map = null;
let kpiEls = new Map();
let kpiHost = null;
let trainTable = null;
let healthHost = null;
let alarmTable = null;
let eventTable = null;
let feedTabs = null;
let feedFilters = null;
let feedHost = null;
let topo = null;
let lastState = null;
let feedView = 'alarms';
let mapNotice = null;

function clearPage() {
  unsubs.forEach((fn) => { try { fn(); } catch (e) { /* already gone */ } });
  unsubs = [];
  if (header) { header.destroy(); header = null; }
  if (map) { map.destroy(); map = null; }
  kpiEls = new Map();
  trainTable = null;
  alarmTable = null;
  eventTable = null;
  feedTabs = null;
  feedFilters = null;
  lastState = null;
}

// ------------------------------------------------------------------ the KPIs
// `kpis` is null until the first snapshot arrives. The twelve cards are still drawn,
// each showing the placeholder and saying WHY it is empty — "waiting for the SEC" and
// "the engine did not report this key" are different facts and the card distinguishes
// them. Drawing nothing would look like a broken page; drawing a 0 would be a lie.
function renderKpis(kpis) {
  if (!kpiHost) return;
  const waiting = !kpis;
  const data = kpis || {};
  for (const spec of KPI_CARDS) {
    let inst = kpiEls.get(spec.key);
    if (!inst) {
      inst = kpiCard({
        label: spec.label,
        icon: spec.icon,
        hint: 'state.kpis.' + spec.key + ' from GET /api/v1/state',
        onClick: spec.page ? () => navigate(spec.page) : undefined,
      });
      kpiEls.set(spec.key, inst);
      kpiHost.appendChild(inst.el);
    }
    const raw = data[spec.key];
    inst.update({
      value: missing(raw) ? DASH : fmtNumber(raw),
      tone: missing(raw) ? 'unknown' : spec.tone(Number(raw)),
      sub: missing(raw)
        ? (waiting ? 'waiting for the first state from the SEC' : 'not reported by the engine')
        : (spec.sub ? spec.sub(data) : ''),
    });
  }
  // Anything the engine adds later appears instead of being swallowed.
  for (const [key, value] of Object.entries(data)) {
    if (KPI_KEYS_SHOWN.has(key)) continue;
    let inst = kpiEls.get(key);
    if (!inst) {
      inst = kpiCard({
        label: key.replace(/_/g, ' '),
        icon: '◇',
        hint: 'state.kpis.' + key + ' — not one of the twelve headline KPIs, shown so no '
            + 'engine metric is hidden',
      });
      kpiEls.set(key, inst);
      kpiHost.appendChild(inst.el);
    }
    inst.update({ value: typeof value === 'number' ? fmtNumber(value) : String(value), tone: 'neutral' });
  }
}

// ----------------------------------------------------------- the train table
function sectionLabel(train) {
  const id = pick(train, ['section', 'section_id', 'current_section'], null);
  if (!id) return DASH;
  const def = topo && topo.sections.get(String(id));
  const offset = pick(train, ['offset_m', 'position_m', 'section_offset_m'], null);
  const text = def ? id + ' · ' + def.name : String(id);
  return offset === null ? text : text + ' (+' + fmtNumber(offset) + ' m)';
}

const TRAIN_COLUMNS = [
  {
    id: 'train', label: 'Train', width: 150,
    get: (t) => String(pick(t, ['number', 'id'], '')),
    render: (t) => el('span', {}, [
      el('span', { class: 'mono', text: String(pick(t, ['number', 'id'], DASH)) }),
      el('span', { class: 'faint', text: '  ' + String(pick(t, ['id'], '')) }),
    ]),
  },
  {
    id: 'type', label: 'Type', width: 110,
    get: (t) => pick(t, ['type', 'train_type'], null),
    render: (t) => {
      const v = pick(t, ['type', 'train_type'], null);
      return v ? statusBadge('train_type', v) : DASH;
    },
  },
  {
    id: 'status', label: 'Status', width: 140,
    get: (t) => pick(t, ['status'], null),
    render: (t) => statusBadge('train_status', pick(t, ['status'], null)),
  },
  {
    id: 'section', label: 'Current section', width: 210,
    get: (t) => pick(t, ['section', 'section_id', 'current_section'], null),
    render: (t) => el('span', { class: 'mono', text: sectionLabel(t) }),
  },
  {
    id: 'speed', label: 'Speed', align: 'right', width: 92,
    get: (t) => { const v = pick(t, ['speed_kmh', 'speed'], null); return v === null ? null : Number(v); },
    render: (t) => fmtSpeed(pick(t, ['speed_kmh', 'speed'], null)),
  },
  {
    id: 'direction', label: 'Direction', width: 104,
    get: (t) => pick(t, ['direction'], null),
    render: (t) => {
      const v = pick(t, ['direction'], null);
      return v ? statusBadge('direction', v) : DASH;
    },
  },
  {
    id: 'destination', label: 'Destination', width: 130,
    get: (t) => pick(t, ['destination', 'destination_station'], null),
    render: (t) => stationText(pick(t, ['destination', 'destination_station'], null)),
  },
  {
    id: 'next_stop', label: 'Next station', width: 130,
    get: (t) => pick(t, ['next_stop', 'next_station'], null),
    render: (t) => stationText(pick(t, ['next_stop', 'next_station'], null)),
  },
  {
    id: 'delay', label: 'Delay', align: 'right', width: 96,
    get: (t) => { const v = pick(t, ['delay_s', 'delay_seconds', 'delay'], null); return v === null ? null : Number(v); },
    render: (t) => {
      const v = pick(t, ['delay_s', 'delay_seconds', 'delay'], null);
      if (v === null) return DASH;
      const n = Number(v);
      return el('span', { class: n > 0 ? 'mono' : 'mono muted', text: fmtDelay(n) });
    },
  },
  {
    id: 'last_comms', label: 'Last comms', width: 120,
    get: (t) => pick(t, ['last_comms', 'last_contact', 'last_seen', 'last_comms_ts'], null),
    render: (t) => {
      const v = pick(t, ['last_comms', 'last_contact', 'last_seen', 'last_comms_ts'], null);
      if (!v) return DASH;
      return el('span', { title: String(v), text: fmtTime(v) });
    },
  },
];

function stationText(id) {
  if (!id) return DASH;
  const st = topo && topo.stations.get(String(id));
  return st ? (st.code || st.id) + ' · ' + st.name : String(id);
}

function optionsFrom(rows, getter) {
  const seen = new Set();
  for (const r of rows) {
    const v = getter(r);
    if (v !== null && v !== undefined && v !== '') seen.add(String(v));
  }
  return Array.from(seen).sort().map((v) => ({ value: v, label: enumLabelSafe(v) }));
}

function enumLabelSafe(v) {
  const info = enumInfo(v);
  return info.known ? info.label : String(v);
}

// --------------------------------------------------- infrastructure health
function renderHealth(state) {
  if (!healthHost) return;
  clear(healthHost);
  const rows = [];
  for (const cls of HEALTH_CLASSES) {
    const assets = Array.isArray(state[cls.field]) ? state[cls.field] : null;
    if (!assets) {
      rows.push({ cls, missingField: true, counts: {}, total: 0 });
      continue;
    }
    const counts = { normal: 0, degraded: 0, faulty: 0, unknown: 0 };
    for (const a of assets) counts[healthOf(cls.kind, cls.value(a))] += 1;
    rows.push({ cls, counts, total: assets.length });
  }

  const table = el('table', { class: 'table table--dense health' });
  table.appendChild(el('thead', {}, el('tr', {}, [
    el('th', { class: 'th th--left', scope: 'col', text: 'Asset class' }),
    ...HEALTH_BUCKETS.map((b) => el('th', { class: 'th th--right', scope: 'col', text: b })),
    el('th', { class: 'th th--right', scope: 'col', text: 'total' }),
  ])));
  const body = el('tbody');
  for (const r of rows) {
    const tr = el('tr', { class: 'is-clickable', tabIndex: 0 });
    const go = () => navigate(r.cls.page);
    tr.addEventListener('click', go);
    tr.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') go(); });
    tr.appendChild(el('td', { class: 'td td--left', text: r.cls.label }));
    if (r.missingField) {
      tr.appendChild(el('td', {
        class: 'td td--left faint', colspan: String(HEALTH_BUCKETS.length + 1),
        text: 'state.' + r.cls.field + ' not present in this snapshot',
      }));
    } else {
      for (const b of HEALTH_BUCKETS) {
        const n = r.counts[b];
        // The bucket is named in the column header and repeated in the legend below, so
        // the cell itself only needs the count — colour here is reinforcement, not the
        // only carrier of meaning.
        tr.appendChild(el('td', { class: 'td td--right' }, el('span', {
          class: n === 0 ? 'faint mono' : 'mono health__n health__n--' + b,
          text: String(n),
          title: r.cls.label + ' with health bucket "' + b + '"',
        })));
      }
      tr.appendChild(el('td', { class: 'td td--right mono', text: String(r.total) }));
    }
    body.appendChild(tr);
  }
  table.appendChild(body);
  healthHost.appendChild(table);

  const legend = el('div', { class: 'row row--tight health__legend' },
    HEALTH_BUCKETS.map((b) => statusBadge('health', b)));
  healthHost.appendChild(legend);
  healthHost.appendChild(el('p', { class: 'panel__note', text:
    'Buckets are derived from each asset’s live enum value: '
    + 'FAULT / FAILED / COMMS_LOST count as faulty, BLOCKED / DEGRADED / TRANSITIONING as '
    + 'degraded, and anything UNKNOWN or absent stays UNKNOWN — never CLEAR (invariant I7).' }));
}

// ----------------------------------------------------- alarms + events feed
const ALARM_COLUMNS = [
  { id: 'ts', label: 'Time', width: 86,
    get: (a) => pick(a, ['ts', 'sim_time', 'time', 'raised_at'], null),
    render: (a) => fmtTime(pick(a, ['ts', 'sim_time', 'time', 'raised_at'], null)) },
  { id: 'severity', label: 'Severity', width: 124,
    get: (a) => pick(a, ['severity'], null),
    render: (a) => statusBadge('alarm_severity', pick(a, ['severity'], null)) },
  { id: 'status', label: 'Status', width: 124,
    get: (a) => pick(a, ['status'], null),
    render: (a) => statusBadge('alarm_status', pick(a, ['status'], null)) },
  { id: 'category', label: 'Category', width: 170,
    get: (a) => pick(a, ['category'], null),
    render: (a) => statusBadge('alarm_category', pick(a, ['category'], null)) },
  { id: 'asset', label: 'Asset', width: 130,
    get: (a) => pick(a, ['asset', 'asset_id', 'source', 'object'], null),
    render: (a) => el('span', { class: 'mono', text: String(pick(a, ['asset', 'asset_id', 'source', 'object'], DASH)) }) },
  { id: 'message', label: 'Message',
    get: (a) => pick(a, ['message', 'text', 'description'], null) },
];

const EVENT_COLUMNS = [
  { id: 'ts', label: 'Time', width: 86,
    get: (e) => pick(e, ['ts', 'sim_time', 'time'], null),
    render: (e) => fmtTime(pick(e, ['ts', 'sim_time', 'time'], null)) },
  { id: 'type', label: 'Type', width: 180,
    get: (e) => pick(e, ['type', 'event_type', 'kind'], null),
    render: (e) => el('span', { class: 'mono', text: String(pick(e, ['type', 'event_type', 'kind'], DASH)) }) },
  { id: 'asset', label: 'Asset', width: 130,
    get: (e) => pick(e, ['asset', 'asset_id', 'object', 'source'], null),
    render: (e) => el('span', { class: 'mono', text: String(pick(e, ['asset', 'asset_id', 'object', 'source'], DASH)) }) },
  { id: 'message', label: 'Detail',
    get: (e) => pick(e, ['message', 'detail', 'text', 'description'], null) },
];

function assetOf(row) {
  return pick(row, ['asset', 'asset_id', 'object', 'source'], null);
}

function renderFeed(state) {
  if (!feedHost) return;
  const alarms = Array.isArray(state.alarms_recent) ? state.alarms_recent : [];
  const events = Array.isArray(state.events_recent) ? state.events_recent : [];
  const filters = feedFilters ? feedFilters.values() : { severity: '', asset: '' };

  if (feedFilters) {
    feedFilters.setOptions('asset', optionsFrom(
      feedView === 'alarms' ? alarms : events,
      assetOf,
    ).map((o) => ({ value: o.value, label: o.value })));
  }

  const matchAsset = (row) => !filters.asset || String(assetOf(row)) === filters.asset;
  const matchSeverity = (row) => !filters.severity
    || String(pick(row, ['severity'], '')) === filters.severity;

  if (feedTabs) {
    feedTabs.setBadge('alarms', alarms.length ? String(alarms.length) : '');
    feedTabs.setBadge('events', events.length ? String(events.length) : '');
  }

  if (feedView === 'alarms') {
    const rows = alarms.filter((a) => matchAsset(a) && matchSeverity(a));
    if (!alarmTable) {
      alarmTable = dataTable({
        columns: ALARM_COLUMNS,
        rows,
        rowKey: (a) => pick(a, ['id', 'alarm_id'], JSON.stringify(a)),
        searchPlaceholder: 'Search alarms…',
        maxHeight: 290,
        dense: true,
        onRowClick: () => navigate('alarms'),
        emptyMessage: 'state.alarms_recent is empty — no alarms in the engine’s recent window.',
      });
    } else {
      alarmTable.update(rows);
    }
    if (feedHost.firstChild !== alarmTable.el) { clear(feedHost); feedHost.appendChild(alarmTable.el); }
  } else {
    const rows = events.filter((e) => matchAsset(e));
    if (!eventTable) {
      eventTable = dataTable({
        columns: EVENT_COLUMNS,
        rows,
        rowKey: (e) => pick(e, ['id', 'event_id'], JSON.stringify(e)),
        searchPlaceholder: 'Search events…',
        maxHeight: 290,
        dense: true,
        onRowClick: () => navigate('timeline'),
        emptyMessage: 'state.events_recent is empty in this snapshot.',
      });
    } else {
      eventTable.update(rows);
    }
    if (feedHost.firstChild !== eventTable.el) { clear(feedHost); feedHost.appendChild(eventTable.el); }
  }
}

// ------------------------------------------------------------------- update
function onState(state) {
  lastState = state;
  renderKpis(state.kpis);
  if (trainTable) trainTable.update(Array.isArray(state.trains) ? state.trains : []);
  renderHealth(state);
  renderFeed(state);
  if (map) map.update(state);
  if (header) header.update(state, getStatus());
}

// -------------------------------------------------------------------- mount
async function buildPage() {
  clear(host);

  header = createOpHeader({ mode: 'full' });

  kpiHost = el('div', { class: 'grid grid--kpis' });
  renderKpis(lastState ? lastState.kpis : null);

  const mapCard = card({
    title: 'Live network',
    subtitle: 'Schematic line diagram from the topology geometry, driven by the live state '
            + 'stream. Click any asset to open it on the Network page.',
    actions: [button({
      label: 'Open full map', tone: 'info', size: 'sm',
      onClick: () => navigate('network'),
    })],
  });
  mapNotice = el('div', { class: 'card__body card__body--flush' });
  mapCard.body.appendChild(mapNotice);

  trainTable = dataTable({
    columns: TRAIN_COLUMNS,
    rows: [],
    rowKey: (t) => pick(t, ['id'], ''),
    searchPlaceholder: 'Search trains, sections, destinations…',
    filters: [
      { id: 'status', label: 'Status', get: (t) => pick(t, ['status'], ''), options: [
        'RUNNING', 'STOPPED', 'APPROACHING', 'DWELLING', 'DELAYED', 'EMERGENCY_STOP',
        'COMMUNICATION_LOST',
      ].map((v) => ({ value: v, label: enumInfo('train_status', v).label })) },
      { id: 'type', label: 'Type', get: (t) => pick(t, ['type', 'train_type'], ''), options: [
        'INTERCITY', 'REGIONAL', 'FREIGHT', 'MAINTENANCE',
      ].map((v) => ({ value: v, label: enumInfo('train_type', v).label })) },
      { id: 'direction', label: 'Direction', get: (t) => pick(t, ['direction'], ''), options: [
        { value: 'EAST', label: 'Eastbound' }, { value: 'WEST', label: 'Westbound' },
      ] },
    ],
    sort: { col: 'train', dir: 'asc' },
    maxHeight: 330,
    onRowClick: (t) => navigate('trains', { id: pick(t, ['id'], '') }),
    emptyMessage: 'state.trains is empty — the engine reported no trains.',
  });

  const trainCard = card({
    title: 'Live train activity',
    subtitle: 'state.trains, every tick. Searchable, sortable and filterable; a row opens '
            + 'the train detail page.',
    body: trainTable.el,
  });

  healthHost = el('div');
  const healthCard = card({
    title: 'Infrastructure health',
    subtitle: 'Counted from the live asset lists, split normal / degraded / faulty / unknown.',
    body: healthHost,
  });

  feedHost = el('div');
  feedTabs = tabs({
    tabs: [{ id: 'alarms', label: 'Active alarms' }, { id: 'events', label: 'Recent events' }],
    active: feedView,
    onChange: (id) => {
      feedView = id;
      clear(feedHost);
      if (lastState) renderFeed(lastState);
    },
  });
  feedFilters = filterBar({
    compact: true,
    fields: [
      { id: 'severity', label: 'Severity', placeholder: 'All severities', options: [
        'CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFORMATIONAL',
      ].map((v) => ({ value: v, label: enumInfo('alarm_severity', v).label })) },
      { id: 'asset', label: 'Asset', placeholder: 'All assets', options: [] },
    ],
    onChange: () => { if (lastState) renderFeed(lastState); },
  });
  const feedCard = card({
    title: 'Active events and alarms',
    subtitle: 'The engine’s recent window from the state stream. Full history: Alarms '
            + 'and Timeline pages.',
    body: el('div', { class: 'stack' }, [feedTabs.el, feedFilters.el, feedHost]),
  });

  host.appendChild(el('div', { class: 'stack' }, [
    header.el,
    kpiHost,
    mapCard.el,
    trainCard.el,
    el('div', { class: 'grid grid--2' }, [healthCard.el, feedCard.el]),
  ]));

  // The map needs the topology before it can draw anything.
  mapNotice.appendChild(loadingState('Loading GET /api/v1/topology for the schematic…'));
  try {
    topo = await topologyIndex();
    clear(mapNotice);
    map = createSchematic(mapNotice, {
      topology: topo.raw,
      detail: 'overview',
      showToolbar: true,
      showLegend: true,
    });
    map.on('select', (sel) => {
      if (!sel || sel.type === 'background') return;
      if (sel.type === 'train') navigate('trains', { id: sel.id });
      else if (sel.type === 'station' || sel.type === 'platform') navigate('stations', { id: sel.id });
      else navigate('network', { select: sel.type + ':' + sel.id });
    });
    if (lastState) map.update(lastState);
  } catch (err) {
    clear(mapNotice);
    mapNotice.appendChild(errorState(err, {
      title: 'The schematic cannot be drawn',
      hint: 'The diagram is built from GET /api/v1/topology. Until that answers there is '
          + 'no geometry to draw, and nothing is drawn from memory.',
      onRetry: () => { buildPage(); },
    }));
  }
}

registerPage('overview', {
  title: 'Operations Overview',
  async mount(hostEl) {
    host = hostEl;
    host.appendChild(loadingState('Starting the operations overview…'));
    await buildPage();

    unsubs.push(subscribe('state', onState));
    unsubs.push(subscribe('status', (status) => {
      if (header) header.update(getState(), status);
    }));

    const snap = getState();
    if (snap) onState(snap);
    else {
      // No snapshot yet: the tables show their own loading/empty text. Ask once, and if
      // the API is unreachable put the real error on the page rather than spinning.
      refreshState().catch((err) => {
        const banner = errorState(err, {
          title: 'No live state from the SEC',
          hint: 'Every figure on this page comes from GET /api/v1/state. Nothing is shown '
              + 'until that call succeeds.',
          onRetry: () => { refreshState().catch(() => {}); },
        });
        host.insertBefore(banner, host.firstChild);
      });
    }
  },
  unmount() {
    clearPage();
    host = null;
  },
});
