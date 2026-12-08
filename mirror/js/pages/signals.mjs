// infra/railway/occ/js/pages/signals.js (owner: WS4) — Page 4: signal monitoring, aspect commands and I4 refusals.
//
// WHY this page is built the way it is
// -----------------------------------------------------------------------------
// 1. A signalling control room never lets an operator "just set green". Every
//    aspect request here goes through POST /api/v1/signals/{id}/aspect so the
//    SEC's interlocking is the only thing that decides. There is deliberately no
//    local optimistic update, no "force" switch and no second code path: if the
//    engine answers 409 we render the verdict (invariant I4 + its reasons) and
//    the signal on screen stays exactly as the engine reports it.
// 2. The I4 block in the detail panel is an ADVISORY pre-check computed in the
//    browser from /api/v1/state, so the operator can see why a request will
//    probably be refused before sending it. It is labelled as advisory in the UI
//    because the browser is not the safety authority — the SEC is.
// 3. Defensive adapters (node/safeTable/safeBadge/...): WS3 owns js/core/** and
//    is writing it in parallel. The contract freezes the module paths and the
//    exported names but not the argument shapes, so every core UI call is
//    funnelled through one local adapter with a plain-HTML fallback. If a
//    signature differs, one adapter changes — not 300 lines of page code. The
//    fallbacks exist so the page still renders real API data instead of blowing
//    up; they are not a second visual language (colour only ever comes from
//    statusBadge).
// 4. pick(): the contract freezes the enums (§4) and the endpoints (§6) but not
//    the field names inside a signal object, so field reads are tolerant and
//    anything genuinely absent renders as an em dash, never as an invented value.
// 5. No polling: live data arrives on bus.subscribe('state'). The only fetches
//    are the one-shot topology load and the on-demand per-signal history.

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
  try { toast(message, tone); } catch (e) { /* a toast is cosmetic; the panel below is the record */ }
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

const ASPECT_TONE = { GREEN: 'ok', YELLOW: 'warn', RED: 'crit', DARK: 'idle', FAULT: 'crit' };
const OPSTATE_TONE = { NORMAL: 'ok', DEGRADED: 'warn', FAILED: 'crit', COMMS_LOST: 'crit' };
const SECTION_TONE = { CLEAR: 'ok', OCCUPIED: 'warn', RESERVED: 'info', BLOCKED: 'crit', FAULT: 'crit', UNKNOWN: 'crit' };
const DECISION_TONE = { APPROVED: 'ok', LOCKED: 'info', PENDING: 'warn', RELEASED: 'info', REJECTED: 'crit' };
// SignalAspect values an operator may request. FAULT is a reported state, not a
// command, so it is not offered — drawing it would be a button that cannot work.
const ASPECT_COMMANDS = ['RED', 'YELLOW', 'GREEN', 'DARK'];

/* ------------------------------------------------------------------- state */

let root = null;
let offs = [];
let topo = null;
let snap = null;
let selectedId = null;
let search = '';
let opFilter = '';
const lastCmd = Object.create(null);   // signal id -> last command + the engine's answer
const history = Object.create(null);   // signal id -> { loading | rows | error }
let elTable = null;
let elDetail = null;

function sub(kind, fn) {
  let off = null;
  try { off = bus.subscribe(kind, fn); } catch (e) { return; }
  if (typeof off === 'function') offs.push(off);
  else offs.push(() => { try { if (bus.unsubscribe) bus.unsubscribe(kind, fn); } catch (e) { /* noop */ } });
}

/* -------------------------------------------------------- topology lookups */

const topoSignals = () => (topo && topo.signals) || [];
const topoRoutes = () => (topo && topo.routes) || [];
const topoZones = () => (topo && topo.zones) || [];

function topoSignal(id) { return topoSignals().find((s) => s.id === id) || null; }

function zoneName(zid) {
  const z = topoZones().find((x) => x.id === zid);
  return z ? z.name : null;
}

function routesForSignal(id) {
  return topoRoutes().filter((r) => (r.signals || []).indexOf(id) >= 0 || r.entry_signal === id);
}

/* ------------------------------------------------------------ live lookups */

const liveSignals = () => (snap && snap.signals) || [];
const liveSections = () => (snap && snap.sections) || [];
const liveRoutes = () => (snap && snap.routes) || [];
const livePoints = () => (snap && snap.points) || [];
const liveAlarms = () => (snap && snap.alarms_recent) || [];

function liveSignal(id) { return liveSignals().find((s) => s.id === id) || null; }
function liveSection(id) { return liveSections().find((s) => s.id === id) || null; }
function livePoint(id) { return livePoints().find((p) => p.id === id) || null; }

function sectionState(id) {
  const s = liveSection(id);
  // I7: a section we have no reading for is UNKNOWN, never CLEAR.
  return s ? pick(s, ['state', 'occupancy', 'status'], 'UNKNOWN') : 'UNKNOWN';
}

// The route currently bound to this signal, as the engine reports it.
function activeRouteFor(id) {
  const ids = routesForSignal(id).map((r) => r.id);
  const live = liveRoutes().filter((r) => ids.indexOf(r.id) >= 0);
  const ranked = ['LOCKED', 'ACTIVE', 'APPROVED', 'PENDING', 'REQUESTED', 'RELEASED', 'REJECTED'];
  live.sort((a, b) => ranked.indexOf(pick(a, ['state'], 'REQUESTED')) - ranked.indexOf(pick(b, ['state'], 'REQUESTED')));
  return live[0] || null;
}

function aspectOf(s) { return pick(s, ['aspect', 'current_aspect'], 'FAULT'); }
function opStateOf(s) { return pick(s, ['op_state', 'operational_status', 'opstate', 'status'], 'FAILED'); }

// Comms: the contract carries COMMS_LOST inside SignalOpState (§4). If the engine
// also ships an explicit comms field we show that; otherwise the value is derived
// and the column header says so.
function commsOf(s) {
  const explicit = pick(s, ['comms', 'comms_status', 'comms_state'], null);
  if (explicit) return { value: explicit, derived: false };
  const op = opStateOf(s);
  return { value: op === 'COMMS_LOST' ? 'COMMS_LOST' : 'OK', derived: true };
}

function alarmsForSignal(id) {
  const sig = topoSignal(id);
  const track = sig ? sig.guards_section : null;
  return liveAlarms().filter((a) => {
    const asset = pick(a, ['asset', 'affected_asset', 'source'], '');
    return asset === id || (track && asset === track);
  });
}

/* --------------------------------------------------------------- the table */

function rows() {
  const live = liveSignals();
  const base = live.length ? live : topoSignals().map((s) => ({ id: s.id }));
  const out = base.map((s) => {
    const t = topoSignal(s.id) || {};
    const comms = commsOf(s);
    const route = activeRouteFor(s.id);
    return {
      id: s.id,
      name: pick(s, ['name'], t.name),
      track: t.guards_section || pick(s, ['guards_section', 'section'], null),
      aspect: aspectOf(s),
      op: opStateOf(s),
      zone: t.zone || pick(s, ['zone'], null),
      routeId: route ? route.id : null,
      routeState: route ? pick(route, ['state'], null) : null,
      last: pick(s, ['last_change', 'last_change_ts', 'last_changed', 'updated_at', 'ts'], null),
      comms: comms,
      raw: s
    };
  });
  const q = search.trim().toUpperCase();
  return out.filter((r) => {
    if (opFilter && r.op !== opFilter) return false;
    if (!q) return true;
    return [r.id, r.name, r.track, r.aspect, r.op, r.zone, r.routeId]
      .some((v) => v && String(v).toUpperCase().indexOf(q) >= 0);
  });
}

const COLUMNS = [
  { key: 'id', label: 'Signal ID', render: (r) => h('span', { class: 'mono', text: r.id }) },
  { key: 'name', label: 'Name' },
  { key: 'track', label: 'Associated Track', render: (r) => h('span', { class: 'mono', text: r.track || '—' }) },
  { key: 'aspect', label: 'Current Aspect', render: (r) => safeBadge(lbl(r.aspect), ASPECT_TONE[r.aspect] || 'idle') },
  { key: 'op', label: 'Operational Status', render: (r) => safeBadge(lbl(r.op), OPSTATE_TONE[r.op] || 'idle') },
  { key: 'zone', label: 'Controlling Zone', render: (r) => (r.zone ? (zoneName(r.zone) || r.zone) : '—') },
  {
    key: 'routeId', label: 'Associated Route',
    render: (r) => (r.routeId
      ? h('span', {}, [h('span', { class: 'mono', text: r.routeId }), ' ', safeBadge(lbl(r.routeState), 'info')])
      : '—')
  },
  { key: 'last', label: 'Last Change', render: (r) => tms(r.last) },
  {
    key: 'comms', label: 'Comms Status (derived where the engine sends no field)',
    render: (r) => safeBadge(lbl(r.comms.value) + (r.comms.derived ? ' (derived)' : ''),
      r.comms.value === 'OK' ? 'ok' : 'crit')
  }
];

function renderTable() {
  if (!elTable) return;
  elTable.replaceChildren();
  if (!snap && !topo) {
    elTable.appendChild(safeState('loading', 'Waiting for the first /api/v1/state snapshot…'));
    return;
  }
  const rs = rows();
  elTable.appendChild(h('p', { class: 'muted' }, [
    rs.length + ' of ' + (liveSignals().length || topoSignals().length)
    + ' signals shown · source: GET /api/v1/state (live via SSE) + GET /api/v1/topology'
  ]));
  if (!rs.length) {
    elTable.appendChild(safeState('empty', 'No signal matches this search or filter.'));
    return;
  }
  elTable.appendChild(safeTable(COLUMNS, rs, (r) => { selectedId = r.id; renderDetail(); }));
}

/* -------------------------------------------------- I4 advisory pre-check */

// Mirrors invariant I4 (contract §5) using only values the engine published.
// It authorises nothing: it explains, in advance, what the engine will see.
function i4Checks(signalId) {
  const t = topoSignal(signalId) || {};
  const route = activeRouteFor(signalId);
  const topoRoute = route ? topoRoutes().find((r) => r.id === route.id) : null;
  const checks = [];

  const rState = route ? pick(route, ['state'], 'UNKNOWN') : null;
  checks.push({
    ok: rState === 'LOCKED',
    text: route
      ? 'Route ' + route.id + ' is ' + lbl(rState) + ' (I4 needs LOCKED)'
      : 'No route is bound to this signal (I4 needs a LOCKED route)'
  });

  const required = (topoRoute && topoRoute.points) || {};
  const pids = Object.keys(required);
  if (!pids.length) {
    checks.push({ ok: null, text: 'No point is required by this route' });
  }
  for (const pid of pids) {
    const p = livePoint(pid);
    const pos = p ? pick(p, ['position', 'current_position'], 'UNKNOWN') : 'UNKNOWN';
    const detected = p ? pick(p, ['detected', 'position_detected', 'in_position'], null) : null;
    checks.push({
      ok: pos === required[pid] && detected !== false,
      text: pid + ' demanded ' + required[pid] + ', reported ' + lbl(pos)
        + (detected === null ? ' (no detection field published)' : detected ? ' and detected' : ' and NOT detected')
    });
  }

  const secs = (topoRoute && topoRoute.sections) || (t.guards_section ? [t.guards_section] : []);
  for (const sid of secs) {
    const st = sectionState(sid);
    checks.push({
      ok: st === 'CLEAR' || (st === 'RESERVED' && route && pick(route, ['state'], '') === 'LOCKED'),
      text: 'Section ' + sid + ' is ' + lbl(st) + (st === 'UNKNOWN' ? ' — I7: UNKNOWN is never read as CLEAR' : '')
    });
  }
  return checks;
}

/* --------------------------------------------------------------- commands */

async function sendAspect(signalId, aspect) {
  const ok = await confirmed(
    'Request ' + aspect + ' on ' + signalId,
    'This is sent to the interlocking as POST /api/v1/signals/' + signalId + '/aspect {"aspect":"' + aspect
      + '"}. The engine may refuse it (invariant I4). The OCC has no way to override a refusal.'
  );
  if (!ok) return;

  const stamp = (snap && snap.sim_time) || null;
  lastCmd[signalId] = { aspect: aspect, sent_sim_time: stamp, pending: true };
  renderDetail();

  try {
    const verdict = await post('/api/v1/signals/' + signalId + '/aspect', { aspect: aspect });
    lastCmd[signalId] = { aspect: aspect, sent_sim_time: stamp, http: 200, verdict: verdict };
    say(signalId + ': ' + pick(verdict, ['decision'], 'answered'), 'ok');
  } catch (err) {
    const info = errInfo(err);
    lastCmd[signalId] = {
      aspect: aspect, sent_sim_time: stamp, http: info.status,
      verdict: info.verdict, error: info.message
    };
    if (info.status === 409) {
      const inv = pick(info.verdict, ['invariant'], null);
      say('Refused by the interlocking' + (inv ? ' (' + inv + ')' : '') + ' — a safety refusal, not a fault.', 'warn');
    } else if (info.status === 403) {
      say('Not permitted for your role (audited, I9). The gateway, not this page, is the security boundary.', 'warn');
    } else {
      say('Command failed: ' + info.message, 'error');
    }
  }
  renderDetail();
}

function renderCmdResult(rec) {
  if (!rec) return h('p', { class: 'muted' }, ['No aspect command has been sent from this OCC session.']);
  const box = h('div', { class: 'cmd-result' });
  box.appendChild(h('p', {}, [
    'Last command: ', h('strong', { text: rec.aspect }),
    ' · requested at sim time ' + tms(rec.sent_sim_time)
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
    if (pick(v, ['ts'], null)) box.appendChild(h('p', { class: 'muted', text: 'verdict ts ' + tms(v.ts) }));
  } else if (rec.http === 403) {
    box.appendChild(h('p', {}, ['Engine answer: ', safeBadge('HTTP 403 — NOT PERMITTED', 'crit')]));
    box.appendChild(h('p', { class: 'muted' }, [
      'The SEC rejected and audited the command (I9) because the app-layer role sent by the OCC proxy may not command signals. '
      + 'That role demonstrates least privilege inside the OT app; the real control is the gateway '
      + '(PermitOpen, firewall, certificates).'
    ]));
  } else {
    box.appendChild(h('p', {}, ['Engine answer: ', safeBadge('HTTP ' + (rec.http || 'error'), 'crit')]));
    box.appendChild(h('p', { class: 'muted', text: rec.error || 'no verdict body was returned' }));
  }
  return box;
}

/* ---------------------------------------------------------- history fetch */

async function loadHistory(id) {
  history[id] = { loading: true };
  renderDetail();
  try {
    const res = await get('/api/v1/signals/' + encodeURIComponent(id) + '/history');
    history[id] = { rows: Array.isArray(res) ? res : (pick(res, ['history', 'items', 'events'], []) || []) };
  } catch (err) {
    history[id] = { error: errInfo(err).message };
  }
  renderDetail();
}

function renderHistory(id) {
  const hs = history[id];
  if (!hs) {
    return h('p', {}, [
      h('button', { class: 'btn', text: 'Load state history', onclick: () => loadHistory(id) }),
      ' ',
      h('span', { class: 'muted', text: 'GET /api/v1/signals/' + id + '/history' })
    ]);
  }
  if (hs.loading) return safeState('loading', 'Loading GET /api/v1/signals/' + id + '/history …');
  if (hs.error) return safeState('error', 'History unavailable: ' + hs.error);
  if (!hs.rows.length) return safeState('empty', 'The engine returned no history entries for this signal.');
  return safeTable([
    { key: 'ts', label: 'Sim time', render: (r) => tms(pick(r, ['ts', 'sim_time', 'time'], null)) },
    {
      key: 'aspect', label: 'Aspect',
      render: (r) => { const a = pick(r, ['aspect', 'to', 'new'], null); return a ? safeBadge(lbl(a), ASPECT_TONE[a] || 'idle') : '—'; }
    },
    { key: 'from', label: 'Previous', render: (r) => lbl(pick(r, ['from', 'previous', 'old'], null)) },
    { key: 'op_state', label: 'Op state', render: (r) => lbl(pick(r, ['op_state', 'operational_status'], null)) },
    { key: 'cause', label: 'Cause / source', render: (r) => pick(r, ['cause', 'reason', 'source', 'by'], '—') }
  ], hs.rows);
}

/* -------------------------------------------------------------- detail UI */

function renderDetail() {
  if (!elDetail) return;
  elDetail.replaceChildren();
  if (!selectedId) {
    elDetail.appendChild(safeState('empty',
      'Select a signal to see its state, history, interlocking pre-check and command record.'));
    return;
  }
  const id = selectedId;
  const s = liveSignal(id);
  const t = topoSignal(id) || {};
  const body = h('div', { class: 'detail-body' });

  // current state
  const aspect = s ? aspectOf(s) : 'UNKNOWN';
  const op = s ? opStateOf(s) : null;
  const comms = s ? commsOf(s) : { value: 'UNKNOWN', derived: true };
  body.appendChild(h('div', { class: 'row', style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, [
    safeBadge('Aspect ' + lbl(aspect), ASPECT_TONE[aspect] || 'idle'),
    safeBadge('Op ' + lbl(op), OPSTATE_TONE[op] || 'idle'),
    safeBadge('Comms ' + lbl(comms.value) + (comms.derived ? ' (derived)' : ''), comms.value === 'OK' ? 'ok' : 'crit')
  ]));
  const dl = h('dl', { class: 'kv' });
  const kv = (k, v) => {
    dl.appendChild(h('dt', { text: k }));
    dl.appendChild(h('dd', {}, [v === null || v === undefined || v === '' ? '—' : v]));
  };
  kv('Signal ID', h('span', { class: 'mono', text: id }));
  kv('Name', pick(s, ['name'], t.name));
  kv('Type', t.type || pick(s, ['type'], null));
  kv('Controlling zone', t.zone ? (zoneName(t.zone) || t.zone) + ' (' + t.zone + ')' : null);
  kv('Guards section', t.guards_section);
  kv('Approach from section', t.from_section);
  kv('Direction', lbl(t.direction));
  kv('Last change', tms(pick(s, ['last_change', 'last_change_ts', 'last_changed', 'updated_at'], null)));
  if (!s) {
    dl.appendChild(h('dd', { class: 'muted', text: 'This signal is in the topology but absent from the live snapshot.' }));
  }
  body.appendChild(dl);

  // associated route + track
  const route = activeRouteFor(id);
  const rsec = h('div', {});
  rsec.appendChild(h('h4', { text: 'Associated route and track' }));
  if (route) {
    const tr = topoRoutes().find((r) => r.id === route.id) || {};
    rsec.appendChild(h('p', {}, [
      h('span', { class: 'mono', text: route.id }), ' ', (tr.name || ''), ' ',
      safeBadge(lbl(pick(route, ['state'], null)), 'info')
    ]));
    rsec.appendChild(h('p', { class: 'muted', text: 'Sections: ' + ((tr.sections || []).join(' → ') || '—') }));
  } else {
    const cands = routesForSignal(id);
    rsec.appendChild(h('p', { class: 'muted' }, [
      'No route is currently bound to this signal. Routes in the topology that use it: '
      + (cands.length ? cands.map((r) => r.id).join(', ') : 'none')
    ]));
  }
  const track = t.guards_section;
  if (track) {
    const st = sectionState(track);
    rsec.appendChild(h('p', {}, [
      'Guarded track ', h('span', { class: 'mono', text: track }), ' ',
      safeBadge(lbl(st), SECTION_TONE[st] || 'crit')
    ]));
  }
  body.appendChild(rsec);

  // I4 advisory
  const ibox = h('div', {});
  ibox.appendChild(h('h4', { text: 'Interlocking pre-check — invariant I4 (advisory)' }));
  ibox.appendChild(h('p', { class: 'muted' }, [
    'Computed in this browser from the latest /api/v1/state snapshot so you can see what the engine will see. '
    + 'It is not a decision: only the SEC decides, and its verdict appears under “Aspect command”.'
  ]));
  const ul = h('ul', { class: 'checks' });
  for (const c of i4Checks(id)) {
    ul.appendChild(h('li', {}, [
      safeBadge(c.ok === null ? 'n/a' : c.ok ? 'satisfied' : 'not satisfied',
        c.ok === null ? 'idle' : c.ok ? 'ok' : 'crit'),
      ' ', c.text
    ]));
  }
  ibox.appendChild(ul);
  body.appendChild(ibox);

  // commands
  const cbox = h('div', {});
  cbox.appendChild(h('h4', { text: 'Aspect command' }));
  cbox.appendChild(h('p', { class: 'muted' }, [
    'Every button below is one POST /api/v1/signals/' + id + '/aspect. There is no bypass path in this UI.'
  ]));
  const btns = h('div', { class: 'row', style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } });
  for (const a of ASPECT_COMMANDS) {
    btns.appendChild(h('button', { class: 'btn', text: 'Request ' + a, onclick: () => sendAspect(id, a) }));
  }
  cbox.appendChild(btns);
  cbox.appendChild(renderCmdResult(lastCmd[id]));
  body.appendChild(cbox);

  // history
  const hbox = h('div', {});
  hbox.appendChild(h('h4', { text: 'State history' }));
  hbox.appendChild(renderHistory(id));
  body.appendChild(hbox);

  // related alarms
  const abox = h('div', {});
  abox.appendChild(h('h4', { text: 'Related alarms' }));
  const al = alarmsForSignal(id);
  if (!al.length) {
    abox.appendChild(safeState('empty',
      'No recent alarm in /api/v1/state names this signal or its guarded section. Full history is on the Alarms page.'));
  } else {
    abox.appendChild(safeTable([
      { key: 'id', label: 'ID', render: (r) => h('span', { class: 'mono', text: pick(r, ['id'], '—') }) },
      { key: 'severity', label: 'Severity', render: (r) => safeBadge(lbl(pick(r, ['severity'], null)), 'warn') },
      { key: 'category', label: 'Category', render: (r) => lbl(pick(r, ['category'], null)) },
      { key: 'status', label: 'Status', render: (r) => lbl(pick(r, ['status'], null)) },
      { key: 'ts', label: 'Raised', render: (r) => tms(pick(r, ['ts', 'raised_at', 'time'], null)) },
      { key: 'description', label: 'Description', render: (r) => pick(r, ['description', 'message'], '—') }
    ], al));
  }
  body.appendChild(abox);

  elDetail.appendChild(safePanel('Signal ' + id + ' — ' + (pick(s, ['name'], t.name) || ''), body));
}

/* ------------------------------------------------------------------ mount */

async function loadTopology() {
  try {
    topo = await get('/api/v1/topology');
  } catch (err) {
    topo = null;
    if (elTable) {
      elTable.appendChild(safeState('error', 'GET /api/v1/topology failed: ' + errInfo(err).message
        + ' — names, zones and route bindings stay blank until it succeeds.'));
    }
  }
  renderTable();
  renderDetail();
}

async function loadSignalsOnce() {
  if (snap) return;
  try {
    const res = await get('/api/v1/signals');
    const list = Array.isArray(res) ? res : (pick(res, ['signals', 'items'], []) || []);
    if (!snap) snap = { signals: list, sections: [], points: [], routes: [], alarms_recent: [] };
  } catch (e) { /* the SSE snapshot is the primary source; the loading state covers silence */ }
  renderTable();
}

registerPage('signals', {
  title: 'Signals',
  mount(el) {
    root = el;
    root.replaceChildren();
    root.appendChild(h('header', { class: 'page-head' }, [
      h('h2', { text: 'Signals' }),
      h('p', { class: 'muted' }, [
        'All signals in the topology, live from GET /api/v1/state. Aspect requests go to the interlocking; '
        + 'a refusal is rendered with its invariant ID and the engine’s own reasons.'
      ])
    ]));

    const bar = h('div', {
      class: 'filter-bar',
      style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }
    });
    const q = h('input', {
      class: 'input', type: 'search',
      placeholder: 'Search id, name, track, aspect, zone, route', value: search
    });
    q.addEventListener('input', () => { search = q.value; renderTable(); });
    const sel = h('select', { class: 'select' },
      [h('option', { value: '', text: 'All operational statuses' })].concat(
        ['NORMAL', 'DEGRADED', 'FAILED', 'COMMS_LOST'].map((v) => h('option', { value: v, text: v }))));
    sel.value = opFilter;
    sel.addEventListener('change', () => { opFilter = sel.value; renderTable(); });
    bar.appendChild(q);
    bar.appendChild(sel);
    root.appendChild(bar);

    elTable = h('div', { class: 'panel' });
    elDetail = h('div', { class: 'detail' });
    root.appendChild(elTable);
    root.appendChild(elDetail);

    snap = bus && bus.state ? bus.state : null;
    renderTable();
    renderDetail();

    sub('state', (s) => { snap = s || snap; renderTable(); renderDetail(); });
    sub('alarm', () => { renderDetail(); });
    sub('safety', () => { renderDetail(); });

    loadTopology();
    loadSignalsOnce();
  },
  unmount() {
    for (const off of offs) { try { off(); } catch (e) { /* noop */ } }
    offs = [];
    if (root) root.replaceChildren();
    root = null; elTable = null; elDetail = null;
  }
});
