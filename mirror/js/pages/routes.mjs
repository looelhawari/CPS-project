// infra/railway/occ/js/pages/routes.js (owner: WS4) — Page 6: route setting, interlocking view and the safety decision log.
//
// WHY this page is built the way it is
// -----------------------------------------------------------------------------
// 1. Route setting is the one operator action that can cause a collision, so the
//    flow here is deliberately two-stage: GET /api/v1/routes/available
//    pre-validates and shows the proposed path, the sections and points it needs
//    and what currently conflicts with it; only then does POST
//    /api/v1/routes/request send it. The pre-validation is advisory and says so
//    — the SEC's verdict is the only decision, and a 409 is rendered as a
//    successful safety refusal with its invariant ID (I1/I2/I3/I7) and reasons.
// 2. There is exactly one way to set a route in this UI. No "force", no local
//    state mutation, no retry-until-approved loop.
// 3. The interlocking visualisation prefers WS3's js/map/schematic.js: it is
//    loaded with a guarded dynamic import and used if it exposes a render entry
//    point. If the module is absent or shaped differently, this page draws its
//    own zone/section/point diagram from network.json + /api/v1/state rather
//    than failing. One map, two renderers, no duplicated geometry maths.
// 4. The safety event log is unfiltered on purpose: every decision the engine
//    made, approvals included, with the invariant ID and the exact reason text.
//    A log that only showed refusals would hide the approvals that matter when
//    you are arguing about why something was allowed.
// 5. Adapters (safeTable/safeBadge/...) and pick() exist because WS3's
//    js/core/** is being written in parallel and the contract freezes endpoints
//    and enums but not UI argument shapes or per-object field names. Missing
//    data renders as an em dash; nothing here invents a value.

import { get, post } from '../core/api.mjs';
import { bus } from '../core/bus.mjs';
import { dataTable, detailPanel, statusBadge, toast, confirmDialog,
         loadingState, emptyState, errorState } from '../core/ui.mjs';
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

function fallbackTable(columns, rows, onRowClick) {
  const tbl = h('table', { class: 'table' });
  tbl.appendChild(h('thead', {}, [h('tr', {}, columns.map((c) => h('th', {}, [c.label])))]));
  const body = h('tbody');
  if (!rows.length) {
    body.appendChild(h('tr', {}, [h('td', { colspan: String(columns.length), class: 'muted' }, ['no rows'])]));
  }
  for (const r of rows) {
    const tr = h('tr');
    if (onRowClick) {
      tr.tabIndex = 0;
      tr.addEventListener('click', () => onRowClick(r));
      tr.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') onRowClick(r); });
    }
    for (const c of columns) {
      const v = c.render ? c.render(r) : r[c.key];
      tr.appendChild(h('td', {}, [v === null || v === undefined || v === '' ? '—' : v]));
    }
    body.appendChild(tr);
  }
  tbl.appendChild(body);
  return tbl;
}

function safeTable(columns, rows, onRowClick) {
  try {
    const t = node(dataTable({ columns: columns, rows: rows, onRowClick: onRowClick }));
    if (t.nodeType === 1) return t;
  } catch (e) { /* fall through */ }
  return fallbackTable(columns, rows, onRowClick);
}

function safePanel(title, bodyEl) {
  try {
    const p = node(detailPanel({ title: title, body: bodyEl, content: bodyEl }));
    if (p.nodeType === 1) return p;
  } catch (e) { /* fall through */ }
  return h('section', { class: 'panel' }, [h('h3', { class: 'panel-head', text: title }), bodyEl]);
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

async function confirmed(title, body) {
  try {
    const r = await confirmDialog({ title: title, body: body, message: body, confirmLabel: 'Send to interlocking' });
    return r !== false;
  } catch (e) {
    return window.confirm(title + '\n\n' + body);
  }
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
  const verdict = pick(err, ['verdict', 'body', 'payload'], null);
  return { status: status, verdict: verdict, message: (err && err.message) || String(err) };
}

/* ------------------------------------------------------------------- tones */

const SECTION_TONE = { CLEAR: 'ok', OCCUPIED: 'warn', RESERVED: 'info', BLOCKED: 'crit', FAULT: 'crit', UNKNOWN: 'crit' };
const ROUTE_TONE = {
  REQUESTED: 'info', APPROVED: 'ok', REJECTED: 'crit', PENDING: 'warn',
  LOCKED: 'info', ACTIVE: 'ok', RELEASED: 'idle'
};
const DECISION_TONE = { APPROVED: 'ok', LOCKED: 'info', PENDING: 'warn', RELEASED: 'idle', REJECTED: 'crit' };
const POS_TONE = { NORMAL: 'ok', REVERSE: 'info', TRANSITIONING: 'warn', UNKNOWN: 'crit' };
const ASPECT_TONE = { GREEN: 'ok', YELLOW: 'warn', RED: 'crit', DARK: 'idle', FAULT: 'crit' };

/* ------------------------------------------------------------------- state */

let root = null;
let offs = [];
let topo = null;
let snap = null;
let schematic = null;        // WS3's js/map/schematic.js, if it loads and fits
let schematicTried = false;
let reqOrigin = '';
let reqDest = '';
let reqTrain = '';
let avail = null;            // { loading | error | data } from /routes/available
let lastRequest = null;      // the engine's answer to our POST
let safety = { loading: true, rows: [], error: null };
let cancelResult = null;
let elActive = null;
let elRequest = null;
let elIlk = null;
let elSafety = null;

function sub(kind, fn) {
  let off = null;
  try { off = bus.subscribe(kind, fn); } catch (e) { return; }
  if (typeof off === 'function') offs.push(off);
  else offs.push(() => { try { if (bus.unsubscribe) bus.unsubscribe(kind, fn); } catch (e) { /* noop */ } });
}

/* ----------------------------------------------------------------- lookups */

const topoRoutes = () => (topo && topo.routes) || [];
const topoSections = () => (topo && topo.sections) || [];
const topoPoints = () => (topo && topo.points) || [];
const topoZones = () => (topo && topo.zones) || [];

const liveRoutes = () => (snap && snap.routes) || [];
const liveSections = () => (snap && snap.sections) || [];
const livePoints = () => (snap && snap.points) || [];
const liveSignals = () => (snap && snap.signals) || [];
const liveTrains = () => (snap && snap.trains) || [];
const liveZones = () => (snap && snap.zones) || [];

function topoRoute(id) { return topoRoutes().find((r) => r.id === id) || null; }
function sectionName(id) {
  const s = topoSections().find((x) => x.id === id);
  return s ? s.name : null;
}
function sectionState(id) {
  const s = liveSections().find((x) => x.id === id);
  // I7: no reading means UNKNOWN, never CLEAR.
  return s ? pick(s, ['state', 'occupancy', 'status'], 'UNKNOWN') : 'UNKNOWN';
}
function trainIn(id) {
  const s = liveSections().find((x) => x.id === id);
  const direct = pick(s, ['train', 'train_id', 'occupied_by'], null);
  if (direct) return direct;
  const t = liveTrains().find((x) => pick(x, ['section', 'current_section', 'section_id'], null) === id);
  return t ? pick(t, ['id'], null) : null;
}
function pointPos(id) {
  const p = livePoints().find((x) => x.id === id);
  return p ? pick(p, ['position', 'current_position'], 'UNKNOWN') : 'UNKNOWN';
}
function pointLock(id) {
  const p = livePoints().find((x) => x.id === id);
  return p ? pick(p, ['lock', 'lock_state', 'lock_status'], null) : null;
}
function signalAspect(id) {
  const s = liveSignals().find((x) => x.id === id);
  return s ? pick(s, ['aspect', 'current_aspect'], 'UNKNOWN') : 'UNKNOWN';
}

function routePlanOf(liveRoute) {
  const plan = topoRoute(liveRoute.id) || {};
  return {
    sections: pick(liveRoute, ['sections', 'reserved_sections'], null) || plan.sections || [],
    points: pick(liveRoute, ['points', 'required_points'], null) || plan.points || {},
    signals: pick(liveRoute, ['signals'], null) || plan.signals || [],
    name: plan.name || pick(liveRoute, ['name'], null),
    origin: pick(liveRoute, ['origin'], plan.origin),
    destination: pick(liveRoute, ['destination'], plan.destination)
  };
}

const HELD = ['LOCKED', 'ACTIVE', 'APPROVED'];

// I2-shaped conflict detection, advisory: shared exclusive section, or the same
// point demanded in opposing positions.
function conflictsWith(sections, points, exceptRouteId) {
  const out = [];
  for (const rt of liveRoutes()) {
    if (exceptRouteId && rt.id === exceptRouteId) continue;
    const st = pick(rt, ['state'], '');
    if (HELD.indexOf(st) < 0) continue;
    const plan = routePlanOf(rt);
    const shared = (plan.sections || []).filter((s) => sections.indexOf(s) >= 0);
    const opposed = Object.keys(points || {}).filter((pid) => plan.points[pid] && plan.points[pid] !== points[pid]);
    if (shared.length || opposed.length) {
      out.push({ id: rt.id, state: st, shared: shared, opposed: opposed });
    }
  }
  return out;
}

/* ------------------------------------------------------- active routes table */

const ACTIVE_COLUMNS = [
  { key: 'id', label: 'Route ID', render: (r) => h('span', { class: 'mono', text: r.id }) },
  { key: 'name', label: 'Name' },
  { key: 'origin', label: 'Origin', render: (r) => h('span', { class: 'mono', text: r.origin || '—' }) },
  { key: 'destination', label: 'Destination', render: (r) => h('span', { class: 'mono', text: r.destination || '—' }) },
  { key: 'train', label: 'Assigned train', render: (r) => (r.train ? h('span', { class: 'mono', text: r.train }) : '—') },
  {
    key: 'sections', label: 'Reserved sections',
    render: (r) => h('span', { style: { display: 'inline-flex', gap: '4px', flexWrap: 'wrap' } },
      (r.sections || []).map((s) => safeBadge(s + ' · ' + lbl(sectionState(s)), SECTION_TONE[sectionState(s)] || 'crit')))
  },
  {
    key: 'points', label: 'Required point positions',
    render: (r) => h('span', { style: { display: 'inline-flex', gap: '4px', flexWrap: 'wrap' } },
      Object.keys(r.points || {}).map((pid) => {
        const want = r.points[pid];
        const has = pointPos(pid);
        return safeBadge(pid + ' wants ' + want + ', is ' + lbl(has), has === want ? 'ok' : 'crit');
      }))
  },
  {
    key: 'signals', label: 'Associated signals',
    render: (r) => h('span', { style: { display: 'inline-flex', gap: '4px', flexWrap: 'wrap' } },
      (r.signals || []).map((sid) => safeBadge(sid + ' · ' + lbl(signalAspect(sid)), ASPECT_TONE[signalAspect(sid)] || 'idle')))
  },
  { key: 'state', label: 'State', render: (r) => safeBadge(lbl(r.state), ROUTE_TONE[r.state] || 'idle') },
  {
    key: 'cancel', label: 'Release',
    render: (r) => (HELD.indexOf(r.state) >= 0
      ? h('button', { class: 'btn', text: 'Cancel route', onclick: (ev) => { ev.stopPropagation(); cancelRoute(r.id); } })
      : h('span', { class: 'muted', text: 'n/a' }))
  }
];

function activeRows() {
  return liveRoutes().map((rt) => {
    const plan = routePlanOf(rt);
    return {
      id: rt.id,
      name: plan.name,
      origin: plan.origin,
      destination: plan.destination,
      train: pick(rt, ['train_id', 'train', 'assigned_train'], null),
      sections: plan.sections,
      points: plan.points,
      signals: plan.signals,
      state: pick(rt, ['state'], 'UNKNOWN')
    };
  });
}

async function cancelRoute(id) {
  const ok = await confirmed('Cancel route ' + id,
    'This sends POST /api/v1/routes/' + id + '/cancel. The engine decides whether the route can be released '
    + '(I6: a route releases only section-by-section behind the train).');
  if (!ok) return;
  try {
    const verdict = await post('/api/v1/routes/' + id + '/cancel', {});
    cancelResult = { id: id, http: 200, verdict: verdict };
    say(id + ': ' + pick(verdict, ['decision'], 'answered'), 'ok');
  } catch (err) {
    const info = errInfo(err);
    cancelResult = { id: id, http: info.status, verdict: info.verdict, error: info.message };
    say('Cancel refused' + (pick(info.verdict, ['invariant'], null) ? ' (' + info.verdict.invariant + ')' : '')
      + ' — see the panel for the engine’s reasons.', 'warn');
  }
  renderActive();
}

function renderActive() {
  if (!elActive) return;
  elActive.replaceChildren();
  elActive.appendChild(h('h3', { text: 'Routes known to the engine' }));
  if (!snap) {
    elActive.appendChild(safeState('loading', 'Waiting for the first /api/v1/state snapshot…'));
    return;
  }
  const rows = activeRows();
  elActive.appendChild(h('p', { class: 'muted' }, [
    rows.length + ' routes in /api/v1/state.routes · point and signal columns are cross-checked against '
    + 'the live point/signal state so a route whose points are not where it needs them is visible at a glance.'
  ]));
  if (!rows.length) {
    elActive.appendChild(safeState('empty', 'The engine currently reports no routes. Request one below.'));
  } else {
    elActive.appendChild(safeTable(ACTIVE_COLUMNS, rows));
  }
  if (cancelResult) {
    elActive.appendChild(renderVerdict('Cancel ' + cancelResult.id, cancelResult));
  }
}

/* ------------------------------------------------------- verdict rendering */

function renderVerdict(title, rec) {
  const box = h('div', { class: 'cmd-result' });
  box.appendChild(h('h4', { text: title }));
  const v = rec.verdict;
  if (v) {
    const decision = pick(v, ['decision'], 'REJECTED');
    box.appendChild(h('p', {}, [
      'Outcome: ', safeBadge(lbl(decision), DECISION_TONE[decision] || 'idle'),
      rec.http === 409 ? ' · HTTP 409 — a successful safety refusal, not a server error'
        : (rec.http ? ' · HTTP ' + rec.http : '')
    ]));
    const inv = pick(v, ['invariant'], null);
    box.appendChild(h('p', {}, [
      'Invariant: ',
      inv ? h('strong', { class: 'mono', text: inv }) : h('span', { class: 'muted', text: 'none (nothing was violated)' })
    ]));
    const reasons = pick(v, ['reasons'], []) || [];
    if (reasons.length) {
      box.appendChild(h('p', { class: 'muted', text: 'Reasons, exactly as the engine returned them:' }));
      box.appendChild(h('ul', {}, reasons.map((r) => h('li', { text: String(r) }))));
    }
    const checked = pick(v, ['checked'], []) || [];
    if (checked.length) box.appendChild(h('p', { class: 'muted', text: 'Invariants checked: ' + checked.join(', ') }));
    const rq = pick(v, ['request_id'], null);
    if (rq) box.appendChild(h('p', { class: 'muted mono', text: 'request_id ' + rq }));
    if (pick(v, ['ts'], null)) box.appendChild(h('p', { class: 'muted', text: 'verdict ts ' + tms(v.ts) }));
    const rid = pick(v, ['route_id', 'route'], null);
    if (rid) box.appendChild(h('p', { class: 'mono', text: 'route ' + rid }));
  } else if (rec.http === 403) {
    box.appendChild(h('p', {}, ['Outcome: ', safeBadge('HTTP 403 — NOT PERMITTED', 'crit')]));
    box.appendChild(h('p', { class: 'muted' }, [
      'The SEC rejected and audited the request (I9): the app-layer role sent by the OCC proxy may not do this. '
      + 'That role shows least privilege inside the OT app; the security boundary is the gateway.'
    ]));
  } else {
    box.appendChild(h('p', {}, ['Outcome: ', safeBadge('HTTP ' + (rec.http || 'error'), 'crit')]));
    box.appendChild(h('p', { class: 'muted', text: rec.error || 'no verdict body was returned' }));
  }
  return box;
}

/* ---------------------------------------------------------- request panel */

function originOptions() {
  const set = Object.create(null);
  for (const r of topoRoutes()) if (r.origin) set[r.origin] = true;
  return Object.keys(set).sort();
}

function destOptions(origin) {
  const set = Object.create(null);
  for (const r of topoRoutes()) {
    if (origin && r.origin !== origin) continue;
    if (r.destination) set[r.destination] = true;
  }
  return Object.keys(set).sort();
}

async function loadAvailable() {
  if (!reqOrigin || !reqDest) {
    avail = null;
    renderRequest();
    return;
  }
  avail = { loading: true };
  renderRequest();
  const qs = '?origin=' + encodeURIComponent(reqOrigin) + '&destination=' + encodeURIComponent(reqDest);
  try {
    const res = await get('/api/v1/routes/available' + qs);
    avail = { data: res, query: qs };
  } catch (err) {
    const info = errInfo(err);
    avail = { error: info.message, status: info.status, verdict: info.verdict, query: qs };
  }
  renderRequest();
}

// Candidates may arrive as a bare array or wrapped; both are accepted and
// nothing is synthesised when the engine returns none.
function candidatesOf(data) {
  if (Array.isArray(data)) return data;
  const c = pick(data, ['routes', 'candidates', 'available', 'items'], null);
  return Array.isArray(c) ? c : [];
}

function renderCandidate(c) {
  const id = pick(c, ['id', 'route_id'], null);
  const plan = id ? (topoRoute(id) || {}) : {};
  const sections = pick(c, ['sections', 'required_sections', 'path'], null) || plan.sections || [];
  const points = pick(c, ['points', 'required_points'], null) || plan.points || {};
  const signals = pick(c, ['signals', 'required_signals'], null) || plan.signals || [];
  const verdict = pick(c, ['verdict', 'validation', 'prevalidation'], null);

  const box = h('div', { class: 'detail-body' });

  // proposed path
  box.appendChild(h('p', { class: 'muted', text: 'Proposed path (in order):' }));
  const path = h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } });
  sections.forEach((s, i) => {
    if (i) path.appendChild(h('span', { class: 'muted', text: '→' }));
    const st = sectionState(s);
    const tr = trainIn(s);
    path.appendChild(safeBadge(s + ' · ' + lbl(st) + (tr ? ' · ' + tr : ''), SECTION_TONE[st] || 'crit'));
  });
  if (!sections.length) path.appendChild(h('span', { class: 'muted', text: 'the engine returned no section list' }));
  box.appendChild(path);

  // required sections with current occupancy
  box.appendChild(h('p', { class: 'muted', text: 'Required sections and their current occupancy (live from /api/v1/state):' }));
  box.appendChild(safeTable([
    { key: 'id', label: 'Section', render: (r) => h('span', { class: 'mono', text: r.id }) },
    { key: 'name', label: 'Name', render: (r) => sectionName(r.id) || '—' },
    { key: 'state', label: 'State', render: (r) => safeBadge(lbl(sectionState(r.id)), SECTION_TONE[sectionState(r.id)] || 'crit') },
    { key: 'train', label: 'Train', render: (r) => trainIn(r.id) || '—' },
    {
      key: 'i3', label: 'I3 (not OCCUPIED/BLOCKED/FAULT)',
      render: (r) => {
        const st = sectionState(r.id);
        const bad = ['OCCUPIED', 'BLOCKED', 'FAULT', 'UNKNOWN'].indexOf(st) >= 0;
        return safeBadge(bad ? 'blocks the route' : 'satisfied', bad ? 'crit' : 'ok');
      }
    }
  ], sections.map((s) => ({ id: s }))));

  // required point positions
  const pids = Object.keys(points);
  box.appendChild(h('p', { class: 'muted', text: 'Required point positions:' }));
  if (!pids.length) {
    box.appendChild(h('p', { class: 'muted', text: 'none' }));
  } else {
    box.appendChild(safeTable([
      { key: 'id', label: 'Point', render: (r) => h('span', { class: 'mono', text: r.id }) },
      { key: 'want', label: 'Demanded', render: (r) => safeBadge(lbl(r.want), POS_TONE[r.want] || 'idle') },
      { key: 'has', label: 'Reported now', render: (r) => safeBadge(lbl(pointPos(r.id)), POS_TONE[pointPos(r.id)] || 'crit') },
      {
        key: 'lock', label: 'Lock',
        render: (r) => (pointLock(r.id) ? safeBadge(lbl(pointLock(r.id)), 'info') : h('span', { class: 'muted', text: 'not published' }))
      }
    ], pids.map((p) => ({ id: p, want: points[p] }))));
  }

  // required signal states
  box.appendChild(h('p', { class: 'muted' }, [
    'Signals on this route and their current aspect. I4 governs what they may show; '
    + 'the engine, not this page, decides when any of them may clear.'
  ]));
  if (!signals.length) {
    box.appendChild(h('p', { class: 'muted', text: 'none' }));
  } else {
    const sg = h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } });
    for (const sid of signals) {
      sg.appendChild(safeBadge(sid + ' · ' + lbl(signalAspect(sid)), ASPECT_TONE[signalAspect(sid)] || 'idle'));
    }
    box.appendChild(sg);
  }

  // conflicting reservations
  const conf = conflictsWith(sections, points, id);
  box.appendChild(h('p', { class: 'muted', text: 'Conflicting reservations (advisory, I2-shaped, computed from /api/v1/state):' }));
  if (!conf.length) {
    box.appendChild(h('p', {}, [safeBadge('no conflicting reservation found', 'ok')]));
  } else {
    const ul = h('ul', {});
    for (const c2 of conf) {
      ul.appendChild(h('li', {}, [
        safeBadge('conflict', 'crit'), ' ',
        h('span', { class: 'mono', text: c2.id }), ' (' + lbl(c2.state) + ')',
        c2.shared.length ? ' shares ' + c2.shared.join(', ') : '',
        c2.opposed.length ? ' demands ' + c2.opposed.join(', ') + ' in the opposite position' : ''
      ]));
    }
    box.appendChild(ul);
  }

  // engine's own pre-validation, if it sent one
  if (verdict) {
    box.appendChild(renderVerdict('Engine pre-validation for this candidate', { verdict: verdict, http: 200 }));
  } else {
    box.appendChild(h('p', { class: 'muted' }, [
      'The engine returned no pre-validation verdict for this candidate; only the live state above is shown.'
    ]));
  }

  box.appendChild(h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, [
    h('button', {
      class: 'btn', text: 'Request this route',
      onclick: () => sendRequest()
    }),
    h('span', { class: 'muted', text: 'POST /api/v1/routes/request {origin, destination' + (reqTrain ? ', train_id' : '') + '}' })
  ]));
  return safePanel('Candidate ' + (id || '(unnamed)')
    + ((plan.name || pick(c, ['name'], null)) ? ' — ' + (plan.name || pick(c, ['name'], '')) : ''), box);
}

async function sendRequest() {
  if (!reqOrigin || !reqDest) { say('Pick an origin and a destination first.', 'warn'); return; }
  const body = { origin: reqOrigin, destination: reqDest };
  if (reqTrain) body.train_id = reqTrain;
  const ok = await confirmed('Request route ' + reqOrigin + ' → ' + reqDest,
    'POST /api/v1/routes/request ' + JSON.stringify(body)
    + '. The interlocking may refuse it (I1, I2, I3 or I7). This UI cannot override a refusal.');
  if (!ok) return;

  lastRequest = { pending: true, body: body };
  renderRequest();
  try {
    const verdict = await post('/api/v1/routes/request', body);
    lastRequest = { http: 200, verdict: verdict, body: body };
    say('Route request: ' + pick(verdict, ['decision'], 'answered'), 'ok');
  } catch (err) {
    const info = errInfo(err);
    lastRequest = { http: info.status, verdict: info.verdict, error: info.message, body: body };
    if (info.status === 409) {
      say('Refused by the interlocking' + (pick(info.verdict, ['invariant'], null) ? ' (' + info.verdict.invariant + ')' : '')
        + ' — a safety refusal, not a fault.', 'warn');
    } else if (info.status === 403) {
      say('Not permitted for your role (audited, I9).', 'warn');
    } else {
      say('Request failed: ' + info.message, 'error');
    }
  }
  renderRequest();
  loadSafety();
}

function renderRequest() {
  if (!elRequest) return;
  elRequest.replaceChildren();
  elRequest.appendChild(h('h3', { text: 'Route request' }));
  if (!topo) {
    elRequest.appendChild(safeState('loading', 'Loading GET /api/v1/topology for the origin/destination lists…'));
    return;
  }

  const form = h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } });

  const oSel = h('select', { class: 'select' },
    [h('option', { value: '', text: 'Origin section…' })].concat(
      originOptions().map((o) => h('option', { value: o, text: o + ' — ' + (sectionName(o) || '') }))));
  oSel.value = reqOrigin;
  oSel.addEventListener('change', () => {
    reqOrigin = oSel.value;
    if (destOptions(reqOrigin).indexOf(reqDest) < 0) reqDest = '';
    avail = null;
    renderRequest();
  });

  const dSel = h('select', { class: 'select' },
    [h('option', { value: '', text: 'Destination section…' })].concat(
      destOptions(reqOrigin).map((d) => h('option', { value: d, text: d + ' — ' + (sectionName(d) || '') }))));
  dSel.value = reqDest;
  dSel.addEventListener('change', () => { reqDest = dSel.value; avail = null; renderRequest(); });

  const tSel = h('select', { class: 'select' },
    [h('option', { value: '', text: 'No train assigned (optional)' })].concat(
      liveTrains().map((t) => h('option', {
        value: pick(t, ['id'], ''),
        text: pick(t, ['id'], '') + ' ' + (pick(t, ['number'], '') || '') + ' · ' + lbl(pick(t, ['status'], null))
      }))));
  tSel.value = reqTrain;
  tSel.addEventListener('change', () => { reqTrain = tSel.value; renderRequest(); });

  form.appendChild(oSel);
  form.appendChild(dSel);
  form.appendChild(tSel);
  form.appendChild(h('button', {
    class: 'btn', text: 'Pre-validate',
    onclick: () => loadAvailable()
  }));
  elRequest.appendChild(form);
  elRequest.appendChild(h('p', { class: 'muted' }, [
    'Origins and destinations come from the routes declared in network.json via GET /api/v1/topology, '
    + 'so only paths the railway actually has can be requested. Pre-validation calls '
    + 'GET /api/v1/routes/available?origin=&destination=.'
  ]));

  if (avail && avail.loading) {
    elRequest.appendChild(safeState('loading', 'GET /api/v1/routes/available' + (avail.query || '') + ' …'));
  } else if (avail && avail.error) {
    if (avail.status === 409 && avail.verdict) {
      elRequest.appendChild(renderVerdict('Pre-validation refused', avail));
    } else {
      elRequest.appendChild(safeState('error', 'GET /api/v1/routes/available' + (avail.query || '') + ' failed: ' + avail.error));
    }
  } else if (avail && avail.data) {
    const cands = candidatesOf(avail.data);
    if (!cands.length) {
      elRequest.appendChild(safeState('empty',
        'The engine returned no candidate route for ' + reqOrigin + ' → ' + reqDest + '.'));
      const v = pick(avail.data, ['verdict'], null);
      if (v) elRequest.appendChild(renderVerdict('Engine pre-validation', { verdict: v, http: 200 }));
    } else {
      for (const c of cands) elRequest.appendChild(renderCandidate(c));
    }
  }

  if (lastRequest) {
    if (lastRequest.pending) {
      elRequest.appendChild(safeState('loading', 'Waiting for the interlocking verdict on POST /api/v1/routes/request…'));
    } else {
      elRequest.appendChild(renderVerdict('Route request outcome — ' + lastRequest.body.origin
        + ' → ' + lastRequest.body.destination, lastRequest));
    }
  }
}

/* ------------------------------------------- interlocking visualisation */

// Prefer WS3's schematic if it exists and exposes something we can call.
async function tryLoadSchematic() {
  if (schematicTried) return;
  schematicTried = true;
  try {
    const mod = await import('../map/schematic.mjs');
    const fn = mod && (mod.renderSchematic || mod.createSchematic || mod.mountSchematic || mod.default);
    if (typeof fn === 'function') schematic = fn;
  } catch (e) {
    schematic = null;   // absent or incompatible: this page draws its own diagram
  }
  renderIlk();
}

function zoneDiagram() {
  // Own diagram: one block per interlocking zone, listing its sections, points,
  // signals, the routes holding it and anything failing. All values live.
  const wrap = h('div', { style: { display: 'flex', gap: '12px', flexWrap: 'wrap' } });
  for (const z of topoZones()) {
    const lz = liveZones().find((x) => x.id === z.id) || null;
    const card = h('div', { class: 'panel', style: { minWidth: '320px', flex: '1 1 320px' } });
    const lockState = pick(lz, ['lock_state', 'state', 'status'], null);
    card.appendChild(h('h4', {}, [
      z.name, ' ', h('span', { class: 'mono muted', text: z.id }), ' ',
      lockState ? safeBadge(lbl(lockState), 'info') : h('span', { class: 'muted', text: '(no zone state published)' })
    ]));

    card.appendChild(h('p', { class: 'muted', text: 'Sections' }));
    const srow = h('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } });
    for (const sid of (z.sections || [])) {
      const st = sectionState(sid);
      const tr = trainIn(sid);
      srow.appendChild(safeBadge(sid + ' · ' + lbl(st) + (tr ? ' · ' + tr : ''), SECTION_TONE[st] || 'crit'));
    }
    card.appendChild(srow);

    if ((z.points || []).length) {
      card.appendChild(h('p', { class: 'muted', text: 'Points (position · lock)' }));
      const prow = h('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } });
      for (const pid of z.points) {
        const lk = pointLock(pid);
        prow.appendChild(safeBadge(pid + ' · ' + lbl(pointPos(pid)) + ' · ' + (lk ? lbl(lk) : 'lock n/p'),
          lk === 'LOCKED_BY_ROUTE' ? 'info' : POS_TONE[pointPos(pid)] || 'crit'));
      }
      card.appendChild(prow);
    }

    if ((z.signals || []).length) {
      card.appendChild(h('p', { class: 'muted', text: 'Signals' }));
      const grow = h('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } });
      for (const sid of z.signals) {
        grow.appendChild(safeBadge(sid + ' · ' + lbl(signalAspect(sid)), ASPECT_TONE[signalAspect(sid)] || 'idle'));
      }
      card.appendChild(grow);
    }

    // routes holding anything in this zone + their conflicts
    const held = liveRoutes().filter((rt) => {
      if (HELD.indexOf(pick(rt, ['state'], '')) < 0) return false;
      const plan = routePlanOf(rt);
      return (plan.sections || []).some((s) => (z.sections || []).indexOf(s) >= 0);
    });
    card.appendChild(h('p', { class: 'muted', text: 'Reserved / locked routes in this zone' }));
    if (!held.length) {
      card.appendChild(h('p', {}, [safeBadge('none', 'idle')]));
    } else {
      const ul = h('ul', {});
      for (const rt of held) {
        const plan = routePlanOf(rt);
        const conf = conflictsWith(plan.sections || [], plan.points || {}, rt.id);
        ul.appendChild(h('li', {}, [
          h('span', { class: 'mono', text: rt.id }), ' ',
          safeBadge(lbl(pick(rt, ['state'], null)), ROUTE_TONE[pick(rt, ['state'], '')] || 'idle'),
          conf.length ? h('span', {}, [' ', safeBadge('conflicts with ' + conf.map((c) => c.id).join(', '), 'crit')]) : null
        ].filter(Boolean)));
      }
      card.appendChild(ul);
    }

    // failed conditions in this zone, from live state only
    const failed = [];
    for (const sid of (z.sections || [])) {
      const st = sectionState(sid);
      if (['FAULT', 'BLOCKED', 'UNKNOWN'].indexOf(st) >= 0) failed.push('section ' + sid + ' is ' + st);
    }
    for (const pid of (z.points || [])) {
      const p = livePoints().find((x) => x.id === pid);
      if (!p) { failed.push('point ' + pid + ' is absent from the snapshot (treated as UNKNOWN, I7)'); continue; }
      if (pointPos(pid) === 'UNKNOWN') failed.push('point ' + pid + ' position UNKNOWN');
      if (pick(p, ['detected', 'position_detected', 'in_position'], null) === false) failed.push('point ' + pid + ' not detected in position');
      const cond = pick(p, ['condition', 'health'], null);
      if (cond && String(cond).toUpperCase().indexOf('FAULT') >= 0) failed.push('point ' + pid + ' condition ' + cond);
    }
    for (const sid of (z.signals || [])) {
      const s = liveSignals().find((x) => x.id === sid);
      const op = pick(s, ['op_state', 'operational_status', 'status'], null);
      if (op && op !== 'NORMAL') failed.push('signal ' + sid + ' is ' + op);
      if (signalAspect(sid) === 'FAULT') failed.push('signal ' + sid + ' aspect FAULT');
    }
    card.appendChild(h('p', { class: 'muted', text: 'Failed conditions' }));
    if (!failed.length) {
      card.appendChild(h('p', {}, [safeBadge('none reported', 'ok')]));
    } else {
      card.appendChild(h('ul', {}, failed.map((f) => h('li', {}, [safeBadge('failed', 'crit'), ' ', f]))));
    }

    wrap.appendChild(card);
  }
  return wrap;
}

function renderIlk() {
  if (!elIlk) return;
  elIlk.replaceChildren();
  elIlk.appendChild(h('h3', { text: 'Interlocking view' }));
  if (!topo) {
    elIlk.appendChild(safeState('loading', 'Loading GET /api/v1/topology …'));
    return;
  }
  // If WS3's schematic loaded it is drawn first, for geometry; the zone cards
  // below it stay either way, because the locks, conflicts and failed
  // conditions are text an operator has to read, not shapes.
  if (schematic) {
    const host = h('div', { class: 'schematic-host' });
    elIlk.appendChild(h('p', { class: 'muted', text: 'Rendered by WS3’s js/map/schematic.js with this page’s interlocking highlights.' }));
    elIlk.appendChild(host);
    try {
      schematic(host, {
        topology: topo,
        state: snap,
        highlight: {
          lockedPoints: topoPoints().map((p) => p.id).filter((pid) => pointLock(pid) === 'LOCKED_BY_ROUTE'),
          reservedRoutes: liveRoutes().filter((r) => HELD.indexOf(pick(r, ['state'], '')) >= 0).map((r) => r.id),
          occupiedSections: topoSections().map((s) => s.id).filter((sid) => sectionState(sid) === 'OCCUPIED')
        }
      });
    } catch (e) {
      host.replaceChildren();
      elIlk.appendChild(h('p', { class: 'muted', text: 'schematic.js refused these arguments; falling back to this page’s own diagram.' }));
      schematic = null;
      elIlk.appendChild(zoneDiagram());
      return;
    }
  }
  elIlk.appendChild(h('p', { class: 'muted' }, [
    'Zones, locked points, reserved and conflicting routes, occupied sections and failed conditions. '
    + 'Every value here is from GET /api/v1/state and GET /api/v1/topology; conflict pairs are computed in the '
    + 'browser from those two sources and are advisory — the engine’s own decisions are in the log below.'
  ]));
  elIlk.appendChild(zoneDiagram());
}

/* --------------------------------------------------------- safety event log */

const SAFETY_COLUMNS = [
  { key: 'ts', label: 'Sim time', render: (r) => tms(pick(r, ['ts', 'sim_time', 'time'], null)) },
  { key: 'request_id', label: 'Request', render: (r) => h('span', { class: 'mono', text: pick(r, ['request_id', 'rq'], '—') }) },
  {
    key: 'what', label: 'Command / subject',
    render: (r) => h('span', { class: 'mono', text: [pick(r, ['command', 'action', 'kind', 'type'], null),
      pick(r, ['asset', 'subject', 'target', 'route_id', 'signal_id', 'point_id', 'train_id'], null)]
      .filter(Boolean).join(' ') || '—' })
  },
  {
    key: 'decision', label: 'Decision',
    render: (r) => {
      const d = pick(r, ['decision'], null);
      return d ? safeBadge(lbl(d), DECISION_TONE[d] || 'idle') : '—';
    }
  },
  {
    key: 'invariant', label: 'Invariant',
    render: (r) => {
      const i = pick(r, ['invariant'], null);
      return i ? h('strong', { class: 'mono', text: i }) : h('span', { class: 'muted', text: 'none' });
    }
  },
  {
    key: 'reasons', label: 'Reason, exactly as the engine wrote it',
    render: (r) => {
      const rs = pick(r, ['reasons'], null);
      if (Array.isArray(rs) && rs.length) return h('ul', { class: 'reasons' }, rs.map((x) => h('li', { text: String(x) })));
      const one = pick(r, ['reason', 'message'], null);
      return one ? String(one) : '—';
    }
  },
  {
    key: 'checked', label: 'Checked',
    render: (r) => {
      const c = pick(r, ['checked'], null);
      return Array.isArray(c) ? c.join(', ') : '—';
    }
  }
];

async function loadSafety() {
  safety = { loading: true, rows: safety.rows || [], error: null };
  renderSafety();
  try {
    const res = await get('/api/v1/safety-log?limit=200');
    const rows = Array.isArray(res) ? res : (pick(res, ['decisions', 'log', 'items', 'entries'], []) || []);
    safety = { loading: false, rows: rows, error: null };
  } catch (err) {
    safety = { loading: false, rows: [], error: errInfo(err).message };
  }
  renderSafety();
}

function renderSafety() {
  if (!elSafety) return;
  elSafety.replaceChildren();
  elSafety.appendChild(h('h3', { text: 'Safety event log — every interlocking decision' }));
  elSafety.appendChild(h('p', { class: 'muted' }, [
    'GET /api/v1/safety-log?limit=200, plus decisions pushed live on the SSE “safety” event. '
    + 'Approvals are shown as well as refusals: this is the record of what the interlocking decided and why.'
  ]));
  elSafety.appendChild(h('p', {}, [
    h('button', { class: 'btn', text: 'Reload safety log', onclick: () => loadSafety() })
  ]));
  if (safety.loading && !safety.rows.length) {
    elSafety.appendChild(safeState('loading', 'Loading GET /api/v1/safety-log …'));
    return;
  }
  if (safety.error) {
    elSafety.appendChild(safeState('error', 'GET /api/v1/safety-log failed: ' + safety.error));
    return;
  }
  if (!safety.rows.length) {
    elSafety.appendChild(safeState('empty', 'The engine has recorded no interlocking decision yet.'));
    return;
  }
  elSafety.appendChild(h('p', { class: 'muted', text: safety.rows.length + ' decisions' }));
  elSafety.appendChild(safeTable(SAFETY_COLUMNS, safety.rows));
}

/* ------------------------------------------------------------------- mount */

async function loadTopology() {
  try {
    topo = await get('/api/v1/topology');
  } catch (err) {
    topo = null;
    say('GET /api/v1/topology failed: ' + errInfo(err).message, 'error');
  }
  renderActive();
  renderRequest();
  renderIlk();
}

registerPage('routes', {
  title: 'Routes & Interlocking',
  mount(el) {
    root = el;
    root.replaceChildren();
    root.appendChild(h('header', { class: 'page-head' }, [
      h('h2', { text: 'Routes and interlocking' }),
      h('p', { class: 'muted' }, [
        'Request a route, see what the interlocking will check, and read every decision it has made. '
        + 'A refusal arrives as HTTP 409 with an invariant ID — that is the safety model working, not an error.'
      ])
    ]));

    elActive = h('section', { class: 'panel' });
    elRequest = h('section', { class: 'panel' });
    elIlk = h('section', { class: 'panel' });
    elSafety = h('section', { class: 'panel' });
    root.appendChild(elActive);
    root.appendChild(elRequest);
    root.appendChild(elIlk);
    root.appendChild(elSafety);

    snap = bus && bus.state ? bus.state : null;
    renderActive();
    renderRequest();
    renderIlk();
    renderSafety();

    sub('state', (s) => { snap = s || snap; renderActive(); renderIlk(); });
    sub('safety', (d) => {
      if (!d) { loadSafety(); return; }
      safety.rows = [d].concat(safety.rows || []).slice(0, 200);
      renderSafety();
    });

    loadTopology();
    tryLoadSchematic();
    loadSafety();
  },
  unmount() {
    for (const off of offs) { try { off(); } catch (e) { /* noop */ } }
    offs = [];
    if (root) root.replaceChildren();
    root = null; elActive = null; elRequest = null; elIlk = null; elSafety = null;
  }
});
