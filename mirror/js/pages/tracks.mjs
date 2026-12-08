// infra/railway/occ/js/pages/tracks.js (owner: WS4) — Page 5: track sections, occupancy overview and points/switches.
//
// WHY this page is built the way it is
// -----------------------------------------------------------------------------
// 1. Two sections on one page because an operator reads them together: a point
//    is only safe to move because of what the sections around it say. The
//    occupancy strip above the table is the same data as the table, grouped by
//    the lines declared in network.json, so "where is the railway busy?" is one
//    glance instead of a scan down 16 rows.
// 2. Occupancy and reservation are NEVER inferred here. SectionState comes
//    straight from the engine; a section missing from the snapshot renders as
//    UNKNOWN, which invariant I7 says is unsafe and never equivalent to CLEAR.
// 3. The point position request is a simulation-only field request: it is one
//    POST /api/v1/points/{id}/position and the engine answers with a verdict.
//    I5 (no movement while LOCKED_BY_ROUTE or while the protected section is
//    occupied) is enforced in the SEC, not here; the pre-check shown next to the
//    buttons is advisory and labelled as such, and there is no override control.
// 4. The strip uses statusBadge for every segment, so status always carries a
//    text label and all colour comes from WS3's CSS. The only styling this file
//    sets is flex layout — no colours, no new visual language, no CSS file.
// 5. Adapters (safeTable/safeBadge/...) exist because WS3's js/core/** is being
//    written in parallel: the contract fixes module paths and export names but
//    not argument shapes, so each core call is funnelled through one place with
//    a plain-HTML fallback that still shows real API data.

import { get, post } from '../core/api.mjs';
import { bus } from '../core/bus.mjs';
import { dataTable, detailPanel, statusBadge, kpiCard, toast, confirmDialog,
         loadingState, emptyState, errorState } from '../core/ui.mjs';
import { fmtTime, fmtDist, enumLabel } from '../core/fmt.mjs';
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

function safeKpi(label, value, hint) {
  try {
    const k = node(kpiCard({ label: label, value: value, hint: hint, title: label }));
    if (k.nodeType === 1) return k;
  } catch (e) { /* fall through */ }
  return h('div', { class: 'kpi' }, [
    h('div', { class: 'kpi-value', text: String(value) }),
    h('div', { class: 'kpi-label', text: label }),
    hint ? h('div', { class: 'kpi-hint muted', text: hint }) : null
  ]);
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

function dist(m) {
  if (m === null || m === undefined) return '—';
  try { return fmtDist(m) || String(m) + ' m'; } catch (e) { return String(m) + ' m'; }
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
const POS_TONE = { NORMAL: 'ok', REVERSE: 'info', TRANSITIONING: 'warn', UNKNOWN: 'crit' };
const LOCK_TONE = { UNLOCKED: 'ok', LOCKED_BY_ROUTE: 'info', LOCKED_MAINTENANCE: 'warn' };
const DECISION_TONE = { APPROVED: 'ok', LOCKED: 'info', PENDING: 'warn', RELEASED: 'info', REJECTED: 'crit' };
// PointPosition values an operator may request. TRANSITIONING and UNKNOWN are
// reported states, never commands, so they are not offered as buttons.
const POSITION_COMMANDS = ['NORMAL', 'REVERSE'];

/* ------------------------------------------------------------------- state */

let root = null;
let offs = [];
let topo = null;
let snap = null;
let search = '';
let stateFilter = '';
let selectedPoint = null;
const lastCmd = Object.create(null);   // point id -> last position request + the engine's answer
let elKpis = null;
let elStrip = null;
let elTracks = null;
let elPoints = null;
let elPointDetail = null;
let loadError = null;

function sub(kind, fn) {
  let off = null;
  try { off = bus.subscribe(kind, fn); } catch (e) { return; }
  if (typeof off === 'function') offs.push(off);
  else offs.push(() => { try { if (bus.unsubscribe) bus.unsubscribe(kind, fn); } catch (e) { /* noop */ } });
}

/* ----------------------------------------------------------------- lookups */

const topoSections = () => (topo && topo.sections) || [];
const topoPoints = () => (topo && topo.points) || [];
const topoRoutes = () => (topo && topo.routes) || [];
const topoStations = () => (topo && topo.stations) || [];
const topoLines = () => (topo && topo.lines) || [];

const liveSections = () => (snap && snap.sections) || [];
const livePoints = () => (snap && snap.points) || [];
const liveRoutes = () => (snap && snap.routes) || [];
const liveTrains = () => (snap && snap.trains) || [];

function topoSection(id) { return topoSections().find((s) => s.id === id) || null; }
function liveSection(id) { return liveSections().find((s) => s.id === id) || null; }
function livePoint(id) { return livePoints().find((p) => p.id === id) || null; }

function stationName(sid) {
  const st = topoStations().find((s) => s.id === sid);
  return st ? st.name + ' (' + st.code + ')' : null;
}

function sectionState(id) {
  const s = liveSection(id);
  // I7: no reading means UNKNOWN, which is never read as CLEAR.
  return s ? pick(s, ['state', 'occupancy', 'status'], 'UNKNOWN') : 'UNKNOWN';
}

// Which train the engine says is in the section. Falls back to matching the
// train list's own section field — still engine data, never a guess.
function trainIn(id) {
  const s = liveSection(id);
  const direct = pick(s, ['train', 'train_id', 'occupied_by', 'occupant'], null);
  if (direct) return direct;
  const t = liveTrains().find((x) => pick(x, ['section', 'current_section', 'section_id'], null) === id);
  return t ? pick(t, ['id'], null) : null;
}

function reservedBy(id) {
  const s = liveSection(id);
  const explicit = pick(s, ['reserved_by', 'reserved_for', 'reservation', 'route'], null);
  if (explicit) return { value: explicit, derived: false };
  // Otherwise: which live route holds this section, per the topology route plan.
  const r = liveRoutes().find((rt) => {
    const st = pick(rt, ['state'], '');
    if (['LOCKED', 'ACTIVE', 'APPROVED'].indexOf(st) < 0) return false;
    const plan = topoRoutes().find((x) => x.id === rt.id);
    const secs = pick(rt, ['sections'], null) || (plan && plan.sections) || [];
    return secs.indexOf(id) >= 0;
  });
  return r ? { value: r.id, derived: true } : { value: null, derived: false };
}

/* ------------------------------------------------- occupancy overview strip */

// Grouped by the lines declared in network.json, then the station/other sections
// that no line lists, so every section in the topology appears exactly once.
function stripGroups() {
  const seen = Object.create(null);
  const groups = [];
  for (const line of topoLines()) {
    const ids = (line.sections || []).filter((id) => topoSection(id));
    ids.forEach((id) => { seen[id] = true; });
    groups.push({ label: line.name + ' (' + line.id + ')', ids: ids });
  }
  const rest = topoSections().map((s) => s.id).filter((id) => !seen[id]);
  if (rest.length) groups.push({ label: 'Station and throat sections not listed on a line', ids: rest });
  return groups;
}

function renderStrip() {
  if (!elStrip) return;
  elStrip.replaceChildren();
  if (!topo) {
    elStrip.appendChild(safeState('loading', 'Waiting for GET /api/v1/topology to draw the occupancy overview…'));
    return;
  }
  elStrip.appendChild(h('p', { class: 'muted' }, [
    'Occupancy overview · one segment per section, grouped by the lines in network.json. '
    + 'State and train come from GET /api/v1/state; a section absent from the snapshot shows UNKNOWN (I7).'
  ]));
  for (const g of stripGroups()) {
    const row = h('div', { class: 'strip-row', style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', margin: '4px 0' } });
    row.appendChild(h('span', { class: 'muted', style: { minWidth: '220px' }, text: g.label }));
    for (const id of g.ids) {
      const st = sectionState(id);
      const tr = trainIn(id);
      row.appendChild(safeBadge(id + ' · ' + lbl(st) + (tr ? ' · ' + tr : ''), SECTION_TONE[st] || 'crit'));
    }
    elStrip.appendChild(row);
  }
}

/* --------------------------------------------------------------- KPI header */

function renderKpis() {
  if (!elKpis) return;
  elKpis.replaceChildren();
  const k = (snap && snap.kpis) || null;
  if (!k) {
    elKpis.appendChild(safeState('loading', 'KPIs come from /api/v1/state.kpis — waiting for the first snapshot…'));
    return;
  }
  const show = [
    ['Sections occupied', pick(k, ['sections_occupied'], null)],
    ['Sections clear', pick(k, ['sections_clear'], null)],
    ['Sections faulted', pick(k, ['sections_faulted'], null)],
    ['Points total', pick(k, ['points_total'], null)],
    ['Points faulted', pick(k, ['points_faulted'], null)]
  ];
  for (const [label, value] of show) {
    if (value === null) continue;   // never invent a KPI the engine did not send
    elKpis.appendChild(safeKpi(label, value, 'GET /api/v1/state.kpis'));
  }
}

/* ------------------------------------------------------- track section table */

function trackRows() {
  const rows = topoSections().map((t) => {
    const live = liveSection(t.id);
    const res = reservedBy(t.id);
    return {
      id: t.id,
      name: t.name,
      station: t.station,
      length_m: t.length_m,
      state: sectionState(t.id),
      reserved: res,
      train: trainIn(t.id),
      sensor: pick(live, ['sensor', 'sensor_state', 'detection', 'detector'], null),
      condition: pick(live, ['condition', 'health', 'equipment_condition'], null),
      zone: t.zone,
      raw: live
    };
  });
  const q = search.trim().toUpperCase();
  return rows.filter((r) => {
    if (stateFilter && r.state !== stateFilter) return false;
    if (!q) return true;
    return [r.id, r.name, r.station, r.state, r.train, r.zone]
      .some((v) => v && String(v).toUpperCase().indexOf(q) >= 0);
  });
}

const TRACK_COLUMNS = [
  { key: 'id', label: 'Track ID', render: (r) => h('span', { class: 'mono', text: r.id }) },
  { key: 'name', label: 'Name' },
  { key: 'station', label: 'Station', render: (r) => (r.station ? (stationName(r.station) || r.station) : '—') },
  { key: 'state', label: 'Occupancy', render: (r) => safeBadge(lbl(r.state), SECTION_TONE[r.state] || 'crit') },
  {
    key: 'reserved', label: 'Reserved',
    render: (r) => (r.reserved.value
      ? safeBadge('by ' + r.reserved.value + (r.reserved.derived ? ' (derived from route plan)' : ''), 'info')
      : safeBadge('not reserved', 'idle'))
  },
  { key: 'train', label: 'Current train', render: (r) => (r.train ? h('span', { class: 'mono', text: r.train }) : '—') },
  {
    key: 'sensor', label: 'Sensor state',
    render: (r) => (r.sensor
      ? safeBadge(lbl(r.sensor), String(r.sensor).toUpperCase().indexOf('FAIL') >= 0 ? 'crit' : 'ok')
      : h('span', { class: 'muted', text: 'not published' }))
  },
  {
    key: 'condition', label: 'Condition',
    render: (r) => (r.condition
      ? safeBadge(lbl(r.condition), String(r.condition).toUpperCase().indexOf('FAULT') >= 0 ? 'crit' : 'ok')
      : h('span', { class: 'muted', text: 'not published' }))
  },
  { key: 'length_m', label: 'Length', render: (r) => dist(r.length_m) }
];

function renderTracks() {
  if (!elTracks) return;
  elTracks.replaceChildren();
  if (loadError) elTracks.appendChild(safeState('error', loadError));
  if (!topo) {
    elTracks.appendChild(safeState('loading', 'Loading GET /api/v1/topology …'));
    return;
  }
  const rs = trackRows();
  elTracks.appendChild(h('p', { class: 'muted' }, [
    rs.length + ' of ' + topoSections().length + ' sections shown · sources: GET /api/v1/topology + GET /api/v1/state'
  ]));
  if (!rs.length) {
    elTracks.appendChild(safeState('empty', 'No section matches this search or filter.'));
    return;
  }
  elTracks.appendChild(safeTable(TRACK_COLUMNS, rs));
}

/* -------------------------------------------------------------- points table */

function requiredByRoutes(pid) {
  // Live routes that demand this point, with the position their plan demands.
  const out = [];
  for (const rt of liveRoutes()) {
    const plan = topoRoutes().find((x) => x.id === rt.id);
    const demanded = (pick(rt, ['points'], null) || (plan && plan.points) || {})[pid];
    if (demanded) out.push({ id: rt.id, state: pick(rt, ['state'], null), demanded: demanded });
  }
  return out;
}

function pointRows() {
  return topoPoints().map((t) => {
    const live = livePoint(t.id);
    const protects = t.protects || [];
    const occupied = protects.filter((sid) => sectionState(sid) === 'OCCUPIED');
    const unknown = protects.filter((sid) => sectionState(sid) === 'UNKNOWN');
    const routes = requiredByRoutes(t.id).filter((r) => ['LOCKED', 'ACTIVE', 'APPROVED'].indexOf(r.state) >= 0);
    return {
      id: t.id,
      name: t.name,
      zone: t.zone,
      position: pick(live, ['position', 'current_position'], 'UNKNOWN'),
      requested: pick(live, ['requested_position', 'requested', 'demanded_position', 'commanded_position'], null),
      lock: pick(live, ['lock', 'lock_state', 'lock_status'], null),
      detected: pick(live, ['detected', 'position_detected', 'in_position'], null),
      occupied: occupied,
      unknown: unknown,
      routes: routes,
      condition: pick(live, ['condition', 'health', 'equipment_condition'], null),
      topo: t,
      raw: live
    };
  });
}

const POINT_COLUMNS = [
  { key: 'id', label: 'Point ID', render: (r) => h('span', { class: 'mono', text: r.id }) },
  { key: 'name', label: 'Name' },
  {
    key: 'position', label: 'Current position',
    render: (r) => h('span', {}, [
      safeBadge(lbl(r.position), POS_TONE[r.position] || 'crit'),
      r.detected === false ? h('span', { class: 'muted', text: ' not detected' }) : null
    ])
  },
  {
    key: 'requested', label: 'Requested position',
    render: (r) => (r.requested ? safeBadge(lbl(r.requested), POS_TONE[r.requested] || 'idle')
      : h('span', { class: 'muted', text: 'none pending' }))
  },
  {
    key: 'lock', label: 'Lock status',
    render: (r) => (r.lock ? safeBadge(lbl(r.lock), LOCK_TONE[r.lock] || 'idle')
      : h('span', { class: 'muted', text: 'not published' }))
  },
  {
    key: 'occupied', label: 'Occupancy of protected sections',
    render: (r) => (r.occupied.length
      ? safeBadge('OCCUPIED: ' + r.occupied.join(', '), 'warn')
      : r.unknown.length
        ? safeBadge('UNKNOWN: ' + r.unknown.join(', '), 'crit')
        : safeBadge('all protected sections clear', 'ok'))
  },
  {
    key: 'routes', label: 'Associated route',
    render: (r) => (r.routes.length
      ? h('span', {}, [h('span', { class: 'mono', text: r.routes.map((x) => x.id + ':' + x.demanded).join(', ') })])
      : '—')
  },
  {
    key: 'condition', label: 'Condition',
    render: (r) => (r.condition
      ? safeBadge(lbl(r.condition), String(r.condition).toUpperCase().indexOf('FAULT') >= 0 ? 'crit' : 'ok')
      : h('span', { class: 'muted', text: 'not published' }))
  }
];

function renderPoints() {
  if (!elPoints) return;
  elPoints.replaceChildren();
  if (!topo) {
    elPoints.appendChild(safeState('loading', 'Loading GET /api/v1/topology …'));
    return;
  }
  const rs = pointRows();
  elPoints.appendChild(h('p', { class: 'muted' }, [
    rs.length + ' points · sources: GET /api/v1/topology + GET /api/v1/state. Select a row to request a position.'
  ]));
  elPoints.appendChild(safeTable(POINT_COLUMNS, rs, (r) => { selectedPoint = r.id; renderPointDetail(); }));
}

/* --------------------------------------------------- point position request */

// Advisory mirror of I5 (contract §5): a point may not move while
// LOCKED_BY_ROUTE, nor while its protected section is occupied.
function i5Checks(row) {
  const checks = [];
  checks.push({
    ok: row.lock === 'UNLOCKED',
    text: row.lock
      ? 'Lock is ' + lbl(row.lock) + ' (I5 needs UNLOCKED)'
      : 'Lock state not published by the engine — treated as unsafe until it is'
  });
  const protects = row.topo.protects || [];
  for (const sid of protects) {
    const st = sectionState(sid);
    checks.push({
      ok: st === 'CLEAR',
      text: 'Protected section ' + sid + ' is ' + lbl(st)
        + (st === 'UNKNOWN' ? ' — I7: UNKNOWN is never read as CLEAR' : '')
    });
  }
  for (const r of row.routes) {
    checks.push({ ok: false, text: 'Route ' + r.id + ' (' + lbl(r.state) + ') demands this point ' + r.demanded });
  }
  return checks;
}

async function sendPosition(pointId, position) {
  const ok = await confirmed(
    'Request ' + position + ' on ' + pointId,
    'Simulation-only field request: POST /api/v1/points/' + pointId + '/position {"position":"' + position
      + '"}. The interlocking may refuse it (invariant I5). This UI has no override.'
  );
  if (!ok) return;

  const stamp = (snap && snap.sim_time) || null;
  lastCmd[pointId] = { position: position, sent_sim_time: stamp, pending: true };
  renderPointDetail();

  try {
    const verdict = await post('/api/v1/points/' + pointId + '/position', { position: position });
    lastCmd[pointId] = { position: position, sent_sim_time: stamp, http: 200, verdict: verdict };
    say(pointId + ': ' + pick(verdict, ['decision'], 'answered'), 'ok');
  } catch (err) {
    const info = errInfo(err);
    lastCmd[pointId] = {
      position: position, sent_sim_time: stamp, http: info.status,
      verdict: info.verdict, error: info.message
    };
    if (info.status === 409) {
      const inv = pick(info.verdict, ['invariant'], null);
      say('Refused by the interlocking' + (inv ? ' (' + inv + ')' : '') + ' — a safety refusal, not a fault.', 'warn');
    } else if (info.status === 403) {
      say('Not permitted for your role (audited, I9).', 'warn');
    } else {
      say('Request failed: ' + info.message, 'error');
    }
  }
  renderPointDetail();
}

function renderCmdResult(rec) {
  if (!rec) return h('p', { class: 'muted' }, ['No position request has been sent from this OCC session.']);
  const box = h('div', { class: 'cmd-result' });
  box.appendChild(h('p', {}, [
    'Last request: ', h('strong', { text: rec.position }),
    ' · sent at sim time ' + tms(rec.sent_sim_time)
  ]));
  if (rec.pending) {
    box.appendChild(safeState('loading', 'Waiting for the interlocking verdict…'));
    return box;
  }
  const v = rec.verdict;
  if (v) {
    const decision = pick(v, ['decision'], 'REJECTED');
    box.appendChild(h('p', {}, [
      'Engine answer: ', safeBadge(lbl(decision), DECISION_TONE[decision] || 'idle'),
      rec.http === 409 ? ' · HTTP 409 — a successful safety refusal' : (rec.http ? ' · HTTP ' + rec.http : '')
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
  } else if (rec.http === 403) {
    box.appendChild(h('p', {}, ['Engine answer: ', safeBadge('HTTP 403 — NOT PERMITTED', 'crit')]));
    box.appendChild(h('p', { class: 'muted' }, [
      'The SEC rejected and audited the request (I9): the app-layer role sent by the OCC proxy may not move points. '
      + 'That role shows least privilege inside the OT app; the security boundary is the gateway.'
    ]));
  } else {
    box.appendChild(h('p', {}, ['Engine answer: ', safeBadge('HTTP ' + (rec.http || 'error'), 'crit')]));
    box.appendChild(h('p', { class: 'muted', text: rec.error || 'no verdict body was returned' }));
  }
  return box;
}

function renderPointDetail() {
  if (!elPointDetail) return;
  elPointDetail.replaceChildren();
  if (!selectedPoint) {
    elPointDetail.appendChild(safeState('empty',
      'Select a point above to see its protected sections, the I5 pre-check and the position request control.'));
    return;
  }
  const row = pointRows().find((r) => r.id === selectedPoint);
  if (!row) {
    elPointDetail.appendChild(safeState('empty', 'Point ' + selectedPoint + ' is not in the topology.'));
    return;
  }
  const body = h('div', { class: 'detail-body' });
  body.appendChild(h('div', { class: 'row', style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, [
    safeBadge('Position ' + lbl(row.position), POS_TONE[row.position] || 'crit'),
    safeBadge('Lock ' + lbl(row.lock), LOCK_TONE[row.lock] || 'idle'),
    row.requested ? safeBadge('Requested ' + lbl(row.requested), POS_TONE[row.requested] || 'idle') : null
  ].filter(Boolean)));

  const dl = h('dl', { class: 'kv' });
  const kv = (k, v) => {
    dl.appendChild(h('dt', { text: k }));
    dl.appendChild(h('dd', {}, [v === null || v === undefined || v === '' ? '—' : v]));
  };
  kv('Point ID', h('span', { class: 'mono', text: row.id }));
  kv('Name', row.name);
  kv('Zone', row.zone);
  kv('Common leg', row.topo.common);
  kv('NORMAL leads to', row.topo.normal_to);
  kv('REVERSE leads to', row.topo.reverse_to);
  kv('Protects sections', (row.topo.protects || []).join(', '));
  kv('Transition ticks', row.topo.transition_ticks);
  kv('Detection', row.detected === null ? h('span', { class: 'muted', text: 'not published' })
    : row.detected ? 'detected in position' : 'NOT detected in position');
  body.appendChild(dl);

  const psec = h('div', {});
  psec.appendChild(h('h4', { text: 'Protected sections now' }));
  const prow = h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } });
  for (const sid of (row.topo.protects || [])) {
    const st = sectionState(sid);
    const tr = trainIn(sid);
    prow.appendChild(safeBadge(sid + ' · ' + lbl(st) + (tr ? ' · ' + tr : ''), SECTION_TONE[st] || 'crit'));
  }
  psec.appendChild(prow);
  body.appendChild(psec);

  const ibox = h('div', {});
  ibox.appendChild(h('h4', { text: 'Interlocking pre-check — invariant I5 (advisory)' }));
  ibox.appendChild(h('p', { class: 'muted' }, [
    'Computed in this browser from the latest /api/v1/state snapshot. The SEC decides; its verdict appears below.'
  ]));
  const ul = h('ul', { class: 'checks' });
  for (const c of i5Checks(row)) {
    ul.appendChild(h('li', {}, [safeBadge(c.ok ? 'satisfied' : 'not satisfied', c.ok ? 'ok' : 'crit'), ' ', c.text]));
  }
  ibox.appendChild(ul);
  body.appendChild(ibox);

  const cbox = h('div', {});
  cbox.appendChild(h('h4', { text: 'Position request (simulation only)' }));
  cbox.appendChild(h('p', { class: 'muted' }, [
    'This is a simulated field request to the SEC, not a command to real point machinery. '
    + 'Each button is one POST /api/v1/points/' + row.id + '/position.'
  ]));
  const btns = h('div', { class: 'row', style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } });
  for (const p of POSITION_COMMANDS) {
    btns.appendChild(h('button', { class: 'btn', text: 'Request ' + p, onclick: () => sendPosition(row.id, p) }));
  }
  cbox.appendChild(btns);
  cbox.appendChild(renderCmdResult(lastCmd[row.id]));
  body.appendChild(cbox);

  elPointDetail.appendChild(safePanel('Point ' + row.id + ' — ' + (row.name || ''), body));
}

/* ------------------------------------------------------------------- render */

function renderAll() {
  renderKpis();
  renderStrip();
  renderTracks();
  renderPoints();
  renderPointDetail();
}

async function loadTopology() {
  try {
    topo = await get('/api/v1/topology');
    loadError = null;
  } catch (err) {
    topo = null;
    loadError = 'GET /api/v1/topology failed: ' + errInfo(err).message
      + ' — this page lists sections and points from the topology, so nothing can be shown until it succeeds.';
  }
  renderAll();
}

registerPage('tracks', {
  title: 'Tracks & Points',
  mount(el) {
    root = el;
    root.replaceChildren();
    root.appendChild(h('header', { class: 'page-head' }, [
      h('h2', { text: 'Track sections and points' }),
      h('p', { class: 'muted' }, [
        'Section occupancy and point/switch state, live from GET /api/v1/state. '
        + 'Position requests go to the interlocking and may be refused (I5).'
      ])
    ]));

    elKpis = h('div', { class: 'kpi-row', style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } });
    root.appendChild(elKpis);

    elStrip = h('section', { class: 'panel' });
    root.appendChild(elStrip);

    const bar = h('div', {
      class: 'filter-bar',
      style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }
    });
    const q = h('input', {
      class: 'input', type: 'search',
      placeholder: 'Search section id, name, station, train, zone', value: search
    });
    q.addEventListener('input', () => { search = q.value; renderTracks(); });
    const sel = h('select', { class: 'select' },
      [h('option', { value: '', text: 'All section states' })].concat(
        ['CLEAR', 'OCCUPIED', 'RESERVED', 'BLOCKED', 'FAULT', 'UNKNOWN'].map((v) => h('option', { value: v, text: v }))));
    sel.value = stateFilter;
    sel.addEventListener('change', () => { stateFilter = sel.value; renderTracks(); });
    bar.appendChild(q);
    bar.appendChild(sel);

    root.appendChild(h('h3', { text: 'Track management' }));
    root.appendChild(bar);
    elTracks = h('section', { class: 'panel' });
    root.appendChild(elTracks);

    root.appendChild(h('h3', { text: 'Switch / points management' }));
    elPoints = h('section', { class: 'panel' });
    elPointDetail = h('div', { class: 'detail' });
    root.appendChild(elPoints);
    root.appendChild(elPointDetail);

    snap = bus && bus.state ? bus.state : null;
    renderAll();
    sub('state', (s) => { snap = s || snap; renderAll(); });
    loadTopology();
  },
  unmount() {
    for (const off of offs) { try { off(); } catch (e) { /* noop */ } }
    offs = [];
    if (root) root.replaceChildren();
    root = null; elKpis = null; elStrip = null; elTracks = null; elPoints = null; elPointDetail = null;
  }
});
