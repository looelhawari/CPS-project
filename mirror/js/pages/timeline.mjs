// infra/railway/occ/js/pages/timeline.js (owner: WS4) — Page 9: one chronological log of everything the railway did.
//
// WHY this page is built the way it is
// -----------------------------------------------------------------------------
// 1. Incident review needs one ordering, not nine tabs. Train movements, station
//    arrivals and departures, route creation and release, signal transitions,
//    point moves, occupancy changes, interlocking decisions, alarms and comms
//    events all arrive from GET /api/v1/events and are shown in one stream,
//    newest first, with the invariant ID attached when the event was a safety
//    decision.
// 2. The event-type and asset filters are passed to the API (type=, asset=,
//    since=, limit=) so the server does the narrowing. Severity, station and
//    train filters are applied in the browser and are labelled as such, because
//    the contract's /events query does not take them.
// 3. The type dropdown is populated from the event types actually present in the
//    engine's answers, never from a guessed enum: contract §4 does not define an
//    EventType enum, so inventing one here would be inventing data.
// 4. Live tail: new events come in on the SSE state snapshot (events_recent) and
//    are merged by identity, so the page never polls and never shows an event
//    twice. "Follow live" can be turned off while you read.
// 5. Adapters and pick(): WS3's js/core/** is written in parallel, so core UI
//    calls go through one adapter each with a plain-HTML fallback, and event
//    field names are read tolerantly. Missing values render as em dashes.

import { get } from '../core/api.mjs';
import { bus } from '../core/bus.mjs';
import { dataTable, statusBadge, toast, loadingState, emptyState, errorState } from '../core/ui.mjs';
import { fmtTime, enumLabel } from '../core/fmt.mjs';
import { registerPage } from '../core/router.mjs';

/* ---------------------------------------------------------------- adapters */

function h(tag, attrs, kids) {
  const e = document.createElement(tag);
  if (attrs) {
    for (const k of Object.keys(attrs)) {
      const v = attrs[k];
      if (v === null || v === undefined) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = String(v);
      else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, String(v));
    }
  }
  for (const kid of (kids || [])) {
    if (kid === null || kid === undefined || kid === false) continue;
    e.appendChild(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return e;
}

function node(x) {
  if (x && x.nodeType) return x;
  if (x && x.el && x.el.nodeType) return x.el;
  return document.createTextNode('');
}

function safeBadge(label, tone) {
  try {
    const b = node(statusBadge(label, tone));
    if (b.nodeType === 1) return b;
  } catch (e) { /* fall through to a plain labelled span */ }
  return h('span', { class: 'badge badge-' + (tone || 'idle') }, [label]);
}

function fallbackTable(columns, rows) {
  const tbl = h('table', { class: 'table' });
  tbl.appendChild(h('thead', {}, [h('tr', {}, columns.map((c) => h('th', {}, [c.label])))]));
  const body = h('tbody');
  if (!rows.length) {
    body.appendChild(h('tr', {}, [h('td', { colspan: String(columns.length), class: 'muted' }, ['no rows'])]));
  }
  for (const r of rows) {
    const tr = h('tr');
    for (const c of columns) {
      const v = c.render ? c.render(r) : r[c.key];
      tr.appendChild(h('td', {}, [v === null || v === undefined || v === '' ? '—' : v]));
    }
    body.appendChild(tr);
  }
  tbl.appendChild(body);
  return tbl;
}

function safeTable(columns, rows) {
  try {
    const t = node(dataTable({ columns: columns, rows: rows }));
    if (t.nodeType === 1) return t;
  } catch (e) { /* fall through */ }
  return fallbackTable(columns, rows);
}

function safeState(kind, message) {
  try {
    const f = kind === 'loading' ? loadingState : kind === 'empty' ? emptyState : errorState;
    const s = node(f(message));
    if (s.nodeType === 1) return s;
  } catch (e) { /* fall through */ }
  return h('p', { class: 'state state-' + kind, text: message });
}

function say(message, tone) {
  try { toast(message, tone); } catch (e) { /* cosmetic only */ }
}

function lbl(v) {
  if (v === null || v === undefined || v === '') return '—';
  try { return enumLabel(v) || String(v); } catch (e) { return String(v); }
}

function tms(v) {
  if (!v) return '—';
  try { return fmtTime(v) || String(v); } catch (e) { return String(v); }
}

function pick(o, keys, dflt) {
  if (!o) return dflt === undefined ? null : dflt;
  for (const k of keys) {
    if (o[k] !== undefined && o[k] !== null) return o[k];
  }
  return dflt === undefined ? null : dflt;
}

function errInfo(err) {
  const status = Number(pick(err, ['status', 'code', 'statusCode'], 0)) || 0;
  return { status: status, message: (err && err.message) || String(err) };
}

/* ------------------------------------------------------------------- tones */

const SEV_TONE = { CRITICAL: 'crit', HIGH: 'crit', MEDIUM: 'warn', LOW: 'info', INFORMATIONAL: 'idle' };
const DECISION_TONE = { APPROVED: 'ok', LOCKED: 'info', PENDING: 'warn', RELEASED: 'idle', REJECTED: 'crit' };
const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFORMATIONAL'];
const RANGES = [
  { id: '', label: 'All events the engine still holds' },
  { id: '60', label: 'Last 1 minute of simulated time' },
  { id: '300', label: 'Last 5 minutes of simulated time' },
  { id: '900', label: 'Last 15 minutes of simulated time' },
  { id: '3600', label: 'Last 60 minutes of simulated time' }
];

/* ------------------------------------------------------------------- state */

let root = null;
let offs = [];
let topo = null;
let events = [];
let load = { loading: true, error: null, query: '' };
let fType = '';
let fAsset = '';
let fSeverity = '';
let fStation = '';
let fTrain = '';
let rangeS = '';
let limit = 300;
let follow = true;
let search = '';
let elBar = null;
let elList = null;

function sub(kind, fn) {
  let off = null;
  try { off = bus.subscribe(kind, fn); } catch (e) { return; }
  if (typeof off === 'function') offs.push(off);
  else offs.push(() => { try { if (bus.unsubscribe) bus.unsubscribe(kind, fn); } catch (e) { /* noop */ } });
}

/* ------------------------------------------------------------ event fields */

const eId = (e) => pick(e, ['id', 'event_id', 'seq'], null);
const eTs = (e) => pick(e, ['ts', 'sim_time', 'time', 'timestamp'], null);
const eType = (e) => pick(e, ['type', 'event_type', 'kind'], null);
const eSeverity = (e) => pick(e, ['severity', 'level'], null);
const eAsset = (e) => pick(e, ['asset', 'asset_id', 'subject', 'target'], null);
const eTrain = (e) => pick(e, ['train_id', 'train'], null);
const eStation = (e) => pick(e, ['station_id', 'station'], null);
const eText = (e) => pick(e, ['description', 'message', 'text', 'detail'], null);
const eInvariant = (e) => pick(e, ['invariant'], null);
const eDecision = (e) => pick(e, ['decision'], null);

function key(e) {
  const id = eId(e);
  if (id !== null && id !== undefined) return 'id:' + id;
  return [eTs(e), eType(e), eAsset(e), eText(e)].join('|');
}

function millis(e) {
  const t = eTs(e);
  if (!t) return null;
  const n = Date.parse(t);
  return Number.isNaN(n) ? null : n;
}

function sortNewestFirst(list) {
  return list.slice().sort((a, b) => {
    const ma = millis(a);
    const mb = millis(b);
    if (ma !== null && mb !== null && ma !== mb) return mb - ma;
    const ia = Number(eId(a));
    const ib = Number(eId(b));
    if (!Number.isNaN(ia) && !Number.isNaN(ib)) return ib - ia;
    return 0;
  });
}

/* ---------------------------------------------------------------- fetching */

// "since" is derived from the engine's own simulated clock, not the wall clock:
// the engine is tick-based, so the browser's clock is meaningless here.
function sinceParam() {
  if (!rangeS) return null;
  const simTime = bus && bus.state ? bus.state.sim_time : null;
  if (!simTime) return null;
  const base = Date.parse(simTime);
  if (Number.isNaN(base)) return null;
  return new Date(base - Number(rangeS) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function query() {
  const parts = [];
  if (fType) parts.push('type=' + encodeURIComponent(fType));
  if (fAsset) parts.push('asset=' + encodeURIComponent(fAsset));
  const since = sinceParam();
  if (since) parts.push('since=' + encodeURIComponent(since));
  parts.push('limit=' + encodeURIComponent(String(limit)));
  return '?' + parts.join('&');
}

async function loadEvents() {
  const q = query();
  load = { loading: true, error: null, query: q };
  renderList();
  try {
    const res = await get('/api/v1/events' + q);
    const rows = Array.isArray(res) ? res : (pick(res, ['events', 'items', 'entries'], []) || []);
    events = sortNewestFirst(rows);
    load = { loading: false, error: null, query: q };
  } catch (err) {
    events = [];
    load = { loading: false, error: errInfo(err).message, query: q };
  }
  renderBar();
  renderList();
}

// Merge the live tail from the SSE snapshot without re-fetching and without
// duplicating anything already on screen.
function mergeLive(recent) {
  if (!follow || !Array.isArray(recent) || !recent.length) return;
  const seen = Object.create(null);
  for (const e of events) seen[key(e)] = true;
  let added = 0;
  for (const e of recent) {
    if (seen[key(e)]) continue;
    events.push(e);
    added += 1;
  }
  if (!added) return;
  events = sortNewestFirst(events).slice(0, Math.max(limit, 1000));
  // Only the list is redrawn: rebuilding the filter bar on every tick would
  // steal focus from the search box while someone is typing in it.
  renderList();
}

/* ------------------------------------------------------------ filter inputs */

function typeOptions() {
  const set = Object.create(null);
  for (const e of events) {
    const t = eType(e);
    if (t) set[t] = true;
  }
  if (fType) set[fType] = true;
  return Object.keys(set).sort();
}

function assetOptions() {
  const set = Object.create(null);
  if (topo) {
    for (const s of (topo.sections || [])) set[s.id] = true;
    for (const s of (topo.signals || [])) set[s.id] = true;
    for (const p of (topo.points || [])) set[p.id] = true;
    for (const r of (topo.routes || [])) set[r.id] = true;
    for (const t of (topo.trains || [])) set[t.id] = true;
  }
  for (const e of events) {
    const a = eAsset(e);
    if (a) set[a] = true;
  }
  return Object.keys(set).sort();
}

function stationOptions() {
  const set = Object.create(null);
  if (topo) for (const s of (topo.stations || [])) set[s.id] = true;
  for (const e of events) {
    const s = eStation(e);
    if (s) set[s] = true;
  }
  return Object.keys(set).sort();
}

function trainOptions() {
  const set = Object.create(null);
  if (topo) for (const t of (topo.trains || [])) set[t.id] = true;
  for (const e of events) {
    const t = eTrain(e);
    if (t) set[t] = true;
  }
  if (bus && bus.state) for (const t of (bus.state.trains || [])) if (t && t.id) set[t.id] = true;
  return Object.keys(set).sort();
}

/* --------------------------------------------------------------- rendering */

function visible() {
  const q = search.trim().toUpperCase();
  return events.filter((e) => {
    if (fSeverity && eSeverity(e) !== fSeverity) return false;
    if (fStation && eStation(e) !== fStation) return false;
    if (fTrain && eTrain(e) !== fTrain) return false;
    if (!q) return true;
    return [eId(e), eType(e), eAsset(e), eText(e), eTrain(e), eStation(e), eInvariant(e), eDecision(e)]
      .some((v) => v && String(v).toUpperCase().indexOf(q) >= 0);
  });
}

const COLUMNS = [
  { key: 'ts', label: 'Sim time', render: (e) => tms(eTs(e)) },
  { key: 'type', label: 'Event type', render: (e) => (eType(e) ? safeBadge(lbl(eType(e)), 'info') : '—') },
  {
    key: 'severity', label: 'Severity',
    render: (e) => (eSeverity(e) ? safeBadge(lbl(eSeverity(e)), SEV_TONE[eSeverity(e)] || 'idle')
      : h('span', { class: 'muted', text: 'not published' }))
  },
  { key: 'asset', label: 'Asset', render: (e) => (eAsset(e) ? h('span', { class: 'mono', text: eAsset(e) }) : '—') },
  { key: 'train', label: 'Train', render: (e) => (eTrain(e) ? h('span', { class: 'mono', text: eTrain(e) }) : '—') },
  { key: 'station', label: 'Station', render: (e) => (eStation(e) ? h('span', { class: 'mono', text: eStation(e) }) : '—') },
  {
    key: 'decision', label: 'Decision / invariant',
    render: (e) => {
      const d = eDecision(e);
      const i = eInvariant(e);
      if (!d && !i) return '—';
      return h('span', {}, [
        d ? safeBadge(lbl(d), DECISION_TONE[d] || 'idle') : null,
        i ? h('strong', { class: 'mono', text: ' ' + i }) : null
      ].filter(Boolean));
    }
  },
  { key: 'text', label: 'Description, as the engine wrote it', render: (e) => eText(e) || '—' }
];

function renderBar() {
  if (!elBar) return;
  elBar.replaceChildren();

  const mk = (label, values, current, onset) => {
    const s = h('select', { class: 'select' },
      [h('option', { value: '', text: label })].concat(values.map((v) => h('option', { value: v, text: v }))));
    s.value = current;
    s.addEventListener('change', () => onset(s.value));
    return s;
  };

  const r = h('select', { class: 'select' }, RANGES.map((x) => h('option', { value: x.id, text: x.label })));
  r.value = rangeS;
  r.addEventListener('change', () => { rangeS = r.value; loadEvents(); });
  elBar.appendChild(r);

  elBar.appendChild(mk('All event types (from the engine’s own answers)', typeOptions(), fType,
    (v) => { fType = v; loadEvents(); }));
  elBar.appendChild(mk('All assets', assetOptions(), fAsset, (v) => { fAsset = v; loadEvents(); }));
  elBar.appendChild(mk('All severities (filtered in browser)', SEVERITIES, fSeverity,
    (v) => { fSeverity = v; renderList(); }));
  elBar.appendChild(mk('All stations (filtered in browser)', stationOptions(), fStation,
    (v) => { fStation = v; renderList(); }));
  elBar.appendChild(mk('All trains (filtered in browser)', trainOptions(), fTrain,
    (v) => { fTrain = v; renderList(); }));

  const lim = h('select', { class: 'select' }, ['100', '300', '1000'].map((n) => h('option', { value: n, text: n + ' events' })));
  lim.value = String(limit);
  lim.addEventListener('change', () => { limit = Number(lim.value); loadEvents(); });
  elBar.appendChild(lim);

  const q = h('input', { class: 'input', type: 'search', placeholder: 'Search text, asset, invariant', value: search });
  q.addEventListener('input', () => { search = q.value; renderList(); });
  elBar.appendChild(q);

  const fl = h('label', { class: 'muted', style: { display: 'inline-flex', gap: '4px', alignItems: 'center' } });
  const cb = h('input', { type: 'checkbox' });
  cb.checked = follow;
  cb.addEventListener('change', () => {
    follow = cb.checked;
    say(follow ? 'Following the live event tail.' : 'Live tail paused — the list is frozen for reading.', 'info');
  });
  fl.appendChild(cb);
  fl.appendChild(document.createTextNode('Follow live'));
  elBar.appendChild(fl);

  elBar.appendChild(h('button', { class: 'btn', text: 'Reload', onclick: () => loadEvents() }));
}

function renderList() {
  if (!elList) return;
  elList.replaceChildren();
  elList.appendChild(h('p', { class: 'muted' }, [
    'Source: GET /api/v1/events' + (load.query || '')
    + ' · live tail merged from /api/v1/state.events_recent (SSE). '
    + 'Time ranges are measured against the engine’s simulated clock, not your workstation clock.'
  ]));
  if (rangeS && !sinceParam()) {
    elList.appendChild(safeState('error',
      'A time range is selected but no simulated clock has arrived yet, so no since= could be computed. '
      + 'The range will apply once /api/v1/state has been received.'));
  }
  if (load.loading && !events.length) {
    elList.appendChild(safeState('loading', 'Loading GET /api/v1/events' + (load.query || '') + ' …'));
    return;
  }
  if (load.error) {
    elList.appendChild(safeState('error', 'GET /api/v1/events' + (load.query || '') + ' failed: ' + load.error));
    return;
  }
  const rows = visible();
  elList.appendChild(h('p', { class: 'muted' }, [
    rows.length + ' of ' + events.length + ' events shown, newest first'
    + (follow ? ' · following live' : ' · live tail paused')
  ]));
  if (!rows.length) {
    elList.appendChild(safeState('empty', 'No event matches these filters.'));
    return;
  }
  elList.appendChild(safeTable(COLUMNS, rows));
}

/* ------------------------------------------------------------------- mount */

async function loadTopology() {
  try {
    topo = await get('/api/v1/topology');
  } catch (e) {
    topo = null;   // the asset/station/train dropdowns then come from the events alone
  }
  renderBar();
}

registerPage('timeline', {
  title: 'Event timeline',
  mount(el) {
    root = el;
    root.replaceChildren();
    root.appendChild(h('header', { class: 'page-head' }, [
      h('h2', { text: 'Operational event timeline' }),
      h('p', { class: 'muted' }, [
        'Every operational event in one chronological stream: train movements, station stops, route creation and '
        + 'release, signal and point changes, occupancy transitions, interlocking decisions, alarms and comms events.'
      ])
    ]));

    elBar = h('div', { class: 'filter-bar', style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } });
    elList = h('section', { class: 'panel' });
    root.appendChild(elBar);
    root.appendChild(elList);

    renderBar();
    renderList();

    if (bus && bus.state) mergeLive(bus.state.events_recent);
    sub('state', (s) => { if (s) mergeLive(s.events_recent); });

    loadTopology();
    loadEvents();
  },
  unmount() {
    for (const off of offs) { try { off(); } catch (e) { /* noop */ } }
    offs = [];
    if (root) root.replaceChildren();
    root = null; elBar = null; elList = null;
  }
});
