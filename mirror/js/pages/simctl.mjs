// infra/railway/occ/js/pages/simctl.js (owner: WS4) — Page 10: engineer-only simulation control and scenario library.
//
// WHY this page is built the way it is
// -----------------------------------------------------------------------------
// 1. These controls change the whole exercise, so the page is explicit that they
//    are engineer-only. A 403 is rendered as an authorisation refusal with an
//    explanation — the app-layer role is least privilege INSIDE the OT app, and
//    the real control is the gateway (PermitOpen, firewall, certificates). It is
//    never shown as a crash or retried behind the operator's back.
// 2. Only the actions the contract defines are drawn: START, PAUSE, RESUME,
//    RESET and SPEED on POST /api/v1/simulation/control, and scenario loading on
//    POST /api/v1/simulation/scenario. The master prompt also asks for
//    enable/disable of injected events; contract §6 defines no endpoint for
//    that, so instead of a button that cannot work this page states plainly that
//    scenario loading is the only injection path the API exposes. A drawn
//    control that does nothing is worse than an honest gap.
// 3. The scenario table shows exactly the fields the engine publishes per
//    scenario, including its last result. Fields the engine does not send are
//    shown as "not published" rather than filled in with plausible text — a
//    fabricated "expected safety response" would be the worst kind of lie in a
//    safety demo.
// 4. RESET is confirmed twice over (confirm dialog text spells out what is lost)
//    because it discards the run an operator may be in the middle of reviewing.
// 5. Adapters and pick(): WS3's js/core/** is written in parallel; core UI calls
//    go through one adapter each with a plain-HTML fallback, and response fields
//    are read tolerantly.

import { get, post } from '../core/api.mjs';
import { bus } from '../core/bus.mjs';
import { dataTable, detailPanel, statusBadge, kpiCard, toast, confirmDialog,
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

async function confirmed(title, body, label) {
  try {
    const r = await confirmDialog({ title: title, body: body, message: body, confirmLabel: label || 'Send' });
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

const MODE_TONE = {
  NORMAL: 'ok', DEGRADED: 'warn', MAINTENANCE: 'info',
  SIMULATION_PAUSED: 'warn', EMERGENCY_SIMULATION: 'crit'
};
// Exactly the actions contract §6 defines for POST /api/v1/simulation/control.
const ACTIONS = ['START', 'PAUSE', 'RESUME', 'RESET'];
const SPEEDS = ['0.5', '1', '2', '5', '10'];

/* ------------------------------------------------------------------- state */

let root = null;
let offs = [];
let sim = { loading: true, data: null, error: null };
let scenarios = { loading: true, rows: [], error: null };
let selectedScenario = null;
let speed = '1';
let lastAction = null;
let elStatus = null;
let elControls = null;
let elScenarios = null;
let elDetail = null;

function sub(kind, fn) {
  let off = null;
  try { off = bus.subscribe(kind, fn); } catch (e) { return; }
  if (typeof off === 'function') offs.push(off);
  else offs.push(() => { try { if (bus.unsubscribe) bus.unsubscribe(kind, fn); } catch (e) { /* noop */ } });
}

function currentRole() {
  try {
    return new URLSearchParams(window.location.search).get('role') || 'operator';
  } catch (e) {
    return 'operator';
  }
}

/* ---------------------------------------------------------------- fetching */

async function loadSim() {
  sim = { loading: true, data: sim.data, error: null };
  renderStatus();
  try {
    sim = { loading: false, data: await get('/api/v1/simulation'), error: null };
  } catch (err) {
    sim = { loading: false, data: null, error: errInfo(err).message };
  }
  renderStatus();
}

async function loadScenarios() {
  scenarios = { loading: true, rows: [], error: null };
  renderScenarios();
  try {
    const res = await get('/api/v1/scenarios');
    const rows = Array.isArray(res) ? res : (pick(res, ['scenarios', 'items'], []) || []);
    scenarios = { loading: false, rows: rows, error: null };
  } catch (err) {
    scenarios = { loading: false, rows: [], error: errInfo(err).message };
  }
  renderScenarios();
  renderDetail();
}

/* ---------------------------------------------------------------- commands */

function renderOutcome(rec) {
  const box = h('div', { class: 'cmd-result' });
  box.appendChild(h('h4', { text: 'Last control request: ' + rec.label }));
  if (rec.pending) {
    box.appendChild(safeState('loading', 'Waiting for the engine…'));
    return box;
  }
  if (rec.http === 200) {
    box.appendChild(h('p', {}, [safeBadge('accepted (HTTP 200)', 'ok')]));
    if (rec.body) {
      box.appendChild(h('pre', { class: 'mono', text: JSON.stringify(rec.body, null, 2) }));
    }
    return box;
  }
  if (rec.http === 403) {
    box.appendChild(h('p', {}, [safeBadge('HTTP 403 — AUTHORISATION REFUSED', 'crit')]));
    box.appendChild(h('p', {}, [
      'The SEC refused this request and audited it (invariant I9). Simulation control is reserved for the '
      + 'engineer role; the OCC proxy sent the role ', h('strong', { text: currentRole() }), '.'
    ]));
    box.appendChild(h('p', { class: 'muted' }, [
      'This is the application-layer role inside the OT app — it demonstrates least privilege, and it is '
      + 'deliberately NOT the security boundary. The boundary is the gateway: certificates, TOTP, per-user '
      + 'PermitOpen and the firewall policy. Nothing you can do in this browser changes that.'
    ]));
    return box;
  }
  if (rec.http === 422 || rec.http === 400) {
    box.appendChild(h('p', {}, [safeBadge('HTTP ' + rec.http + ' — request rejected', 'crit')]));
    box.appendChild(h('p', { class: 'muted', text: rec.error || 'the engine rejected the body or an enum value' }));
    return box;
  }
  const v = rec.verdict;
  box.appendChild(h('p', {}, [safeBadge('HTTP ' + (rec.http || 'error'), 'crit')]));
  if (v) {
    const inv = pick(v, ['invariant'], null);
    if (inv) box.appendChild(h('p', { class: 'mono', text: 'invariant ' + inv }));
    const reasons = pick(v, ['reasons'], []) || [];
    if (reasons.length) box.appendChild(h('ul', {}, reasons.map((r) => h('li', { text: String(r) }))));
  } else {
    box.appendChild(h('p', { class: 'muted', text: rec.error || '' }));
  }
  return box;
}

async function sendControl(action, extra, confirmText) {
  const body = Object.assign({ action: action }, extra || {});
  const ok = await confirmed('Simulation control: ' + action,
    confirmText || ('POST /api/v1/simulation/control ' + JSON.stringify(body)
      + '. Engineer role only; anything else is refused with HTTP 403.'),
    action);
  if (!ok) return;

  lastAction = { label: action + ' ' + JSON.stringify(body), pending: true };
  renderControls();
  try {
    const res = await post('/api/v1/simulation/control', body);
    lastAction = { label: action, http: 200, body: res };
    say('Simulation ' + action + ' accepted.', 'ok');
  } catch (err) {
    const info = errInfo(err);
    lastAction = { label: action, http: info.status, verdict: info.verdict, error: info.message };
    if (info.status === 403) say('Authorisation refused: simulation control is engineer-only.', 'warn');
    else say(action + ' failed: ' + info.message, 'error');
  }
  renderControls();
  loadSim();
}

async function loadScenario(id) {
  const ok = await confirmed('Load scenario ' + id,
    'POST /api/v1/simulation/scenario {"scenario_id":"' + id + '"}. This replaces the running exercise with the '
    + 'scenario’s initial conditions. Engineer role only.',
    'Load scenario');
  if (!ok) return;

  lastAction = { label: 'scenario ' + id, pending: true };
  renderControls();
  try {
    const res = await post('/api/v1/simulation/scenario', { scenario_id: id });
    lastAction = { label: 'scenario ' + id, http: 200, body: res };
    say('Scenario ' + id + ' loaded.', 'ok');
  } catch (err) {
    const info = errInfo(err);
    lastAction = { label: 'scenario ' + id, http: info.status, verdict: info.verdict, error: info.message };
    if (info.status === 403) say('Authorisation refused: loading a scenario is engineer-only.', 'warn');
    else say('Loading scenario ' + id + ' failed: ' + info.message, 'error');
  }
  renderControls();
  loadSim();
  loadScenarios();
}

/* ----------------------------------------------------------------- status */

function renderStatus() {
  if (!elStatus) return;
  elStatus.replaceChildren();
  elStatus.appendChild(h('h3', { text: 'Simulation status' }));
  const live = bus && bus.state ? bus.state : null;
  const d = sim.data;
  if (!d && !live) {
    if (sim.loading) elStatus.appendChild(safeState('loading', 'Loading GET /api/v1/simulation …'));
    else if (sim.error) elStatus.appendChild(safeState('error', 'GET /api/v1/simulation failed: ' + sim.error));
    else elStatus.appendChild(safeState('empty', 'The engine published no simulation status.'));
    return;
  }
  const mode = pick(d, ['mode'], live ? live.mode : null);
  const tick = pick(d, ['tick'], live ? live.tick : null);
  const spd = pick(d, ['speed'], live ? live.speed : null);
  const paused = pick(d, ['paused'], live ? live.paused : null);
  const scn = pick(d, ['scenario', 'scenario_id'], live ? live.scenario : null);
  const simTime = pick(d, ['sim_time'], live ? live.sim_time : null);

  const row = h('div', { class: 'kpi-row', style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } });
  row.appendChild(safeKpi('Operating mode', lbl(mode), 'OperatingMode, contract §4'));
  if (tick !== null && tick !== undefined) row.appendChild(safeKpi('Tick', tick, '500 ms of simulated time per tick'));
  if (spd !== null && spd !== undefined) row.appendChild(safeKpi('Speed', spd + '×', 'engine speed multiplier'));
  if (paused !== null && paused !== undefined) row.appendChild(safeKpi('Paused', paused ? 'YES' : 'no', '/api/v1/simulation.paused'));
  row.appendChild(safeKpi('Scenario', scn || 'none', 'currently loaded'));
  elStatus.appendChild(row);
  elStatus.appendChild(h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } }, [
    safeBadge('Mode ' + lbl(mode), MODE_TONE[mode] || 'idle'),
    paused ? safeBadge('SIMULATION PAUSED', 'warn') : safeBadge('ticking', 'ok'),
    h('span', { class: 'muted', text: 'sim time ' + tms(simTime) })
  ]));
  elStatus.appendChild(h('p', { class: 'muted' }, [
    'Sources: GET /api/v1/simulation (on load and after every command) and the live /api/v1/state snapshot. ',
    h('button', { class: 'btn', text: 'Refresh', onclick: () => loadSim() })
  ]));
}

/* --------------------------------------------------------------- controls */

function renderControls() {
  if (!elControls) return;
  elControls.replaceChildren();
  elControls.appendChild(h('h3', { text: 'Simulation control (engineer only)' }));
  elControls.appendChild(h('p', { class: 'note' }, [
    'The OCC proxy is currently sending the app-layer role ', h('strong', { text: currentRole() }),
    '. If that role is not engineer, every button below will come back as HTTP 403 and be audited (I9). '
    + 'That refusal is the demonstration, not a bug.'
  ]));

  const row = h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } });
  for (const a of ACTIONS) {
    const text = a === 'RESET'
      ? 'POST /api/v1/simulation/control {"action":"RESET"}. This discards the current run — trains, routes, '
        + 'alarms and the event log go back to the scenario’s initial conditions. Anything you were reviewing is lost.'
      : null;
    row.appendChild(h('button', { class: 'btn', text: a, onclick: () => sendControl(a, null, text) }));
  }
  elControls.appendChild(row);

  const srow = h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } });
  const sel = h('select', { class: 'select' }, SPEEDS.map((s) => h('option', { value: s, text: s + '×' })));
  sel.value = speed;
  sel.addEventListener('change', () => { speed = sel.value; });
  srow.appendChild(h('label', { class: 'muted', text: 'Speed multiplier:' }));
  srow.appendChild(sel);
  srow.appendChild(h('button', {
    class: 'btn', text: 'Apply speed',
    onclick: () => sendControl('SPEED', { speed: Number(speed) })
  }));
  elControls.appendChild(srow);

  elControls.appendChild(h('p', { class: 'muted' }, [
    'Injected events: contract §6 defines no endpoint for enabling or disabling individual injected events — '
    + 'POST /api/v1/simulation/control takes START, PAUSE, RESUME, RESET and SPEED only. Loading a scenario below is '
    + 'therefore the only injection path this API exposes, so no enable/disable control is drawn here. '
    + 'Per-train fault injection (COMMS_LOSS / COMMS_RESTORE) lives on POST /api/v1/trains/{id}/command, which is the '
    + 'Trains page.'
  ]));

  if (lastAction) elControls.appendChild(renderOutcome(lastAction));
}

/* --------------------------------------------------------------- scenarios */

const sId = (s) => pick(s, ['id', 'scenario_id'], null);
const sName = (s) => pick(s, ['name', 'title'], null);
const sDesc = (s) => pick(s, ['description', 'summary'], null);
const sInitial = (s) => pick(s, ['initial_conditions', 'initial', 'preconditions'], null);
const sExpected = (s) => pick(s, ['expected_behaviour', 'expected_behavior', 'expected'], null);
const sTriggers = (s) => pick(s, ['triggered_events', 'events', 'injects', 'triggers'], null);
const sSafety = (s) => pick(s, ['expected_safety_response', 'safety_response', 'expected_safety'], null);
const sResult = (s) => pick(s, ['last_result', 'result', 'last_run'], null);

function asText(v) {
  if (v === null || v === undefined || v === '') return null;
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join('; ');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function notPublished() {
  return h('span', { class: 'muted', text: 'not published by the engine' });
}

const SCENARIO_COLUMNS = [
  { key: 'id', label: 'ID', render: (s) => h('span', { class: 'mono', text: sId(s) || '—' }) },
  { key: 'name', label: 'Name', render: (s) => sName(s) || '—' },
  { key: 'desc', label: 'Description', render: (s) => asText(sDesc(s)) || notPublished() },
  {
    key: 'result', label: 'Last result',
    render: (s) => {
      const r = asText(sResult(s));
      if (!r) return h('span', { class: 'muted', text: 'never run in this engine instance' });
      const up = r.toUpperCase();
      const tone = up.indexOf('PASS') >= 0 ? 'ok' : up.indexOf('FAIL') >= 0 ? 'crit' : 'info';
      return safeBadge(r, tone);
    }
  },
  {
    key: 'load', label: 'Load',
    render: (s) => (sId(s)
      ? h('button', {
        class: 'btn', text: 'Load',
        onclick: (ev) => { ev.stopPropagation(); loadScenario(sId(s)); }
      })
      : h('span', { class: 'muted', text: 'no id' }))
  }
];

function renderScenarios() {
  if (!elScenarios) return;
  elScenarios.replaceChildren();
  elScenarios.appendChild(h('h3', { text: 'Scenario library' }));
  elScenarios.appendChild(h('p', { class: 'muted' }, [
    'GET /api/v1/scenarios · select a row for its initial conditions, triggered events and expected safety response. ',
    h('button', { class: 'btn', text: 'Reload', onclick: () => loadScenarios() })
  ]));
  if (scenarios.loading) {
    elScenarios.appendChild(safeState('loading', 'Loading GET /api/v1/scenarios …'));
    return;
  }
  if (scenarios.error) {
    elScenarios.appendChild(safeState('error', 'GET /api/v1/scenarios failed: ' + scenarios.error));
    return;
  }
  if (!scenarios.rows.length) {
    elScenarios.appendChild(safeState('empty', 'The engine returned no scenarios.'));
    return;
  }
  elScenarios.appendChild(h('p', { class: 'muted', text: scenarios.rows.length + ' scenarios returned by the engine' }));
  elScenarios.appendChild(safeTable(SCENARIO_COLUMNS, scenarios.rows, (s) => { selectedScenario = sId(s); renderDetail(); }));
}

function renderDetail() {
  if (!elDetail) return;
  elDetail.replaceChildren();
  if (!selectedScenario) {
    elDetail.appendChild(safeState('empty', 'Select a scenario to see its full definition.'));
    return;
  }
  const s = scenarios.rows.find((x) => sId(x) === selectedScenario);
  if (!s) {
    elDetail.appendChild(safeState('empty', 'Scenario ' + selectedScenario + ' is not in the engine’s list.'));
    return;
  }
  const body = h('div', { class: 'detail-body' });
  const dl = h('dl', { class: 'kv' });
  const kv = (k, v) => {
    dl.appendChild(h('dt', { text: k }));
    dl.appendChild(h('dd', {}, [v === null || v === undefined || v === '' ? notPublished() : v]));
  };
  kv('Scenario ID', h('span', { class: 'mono', text: sId(s) }));
  kv('Name', sName(s));
  kv('Description', asText(sDesc(s)));
  kv('Initial conditions', asText(sInitial(s)));
  kv('Expected behaviour', asText(sExpected(s)));
  kv('Triggered events', asText(sTriggers(s)));
  kv('Expected safety response', asText(sSafety(s)));
  kv('Last result', asText(sResult(s)));
  body.appendChild(dl);

  const triggers = sTriggers(s);
  if (Array.isArray(triggers) && triggers.length && typeof triggers[0] === 'object') {
    body.appendChild(h('h4', { text: 'Triggered events, as the engine defines them' }));
    body.appendChild(safeTable([
      { key: 'at', label: 'At', render: (t) => String(pick(t, ['tick', 'at', 'ts', 'time'], '—')) },
      { key: 'type', label: 'Type', render: (t) => lbl(pick(t, ['type', 'event', 'kind', 'action'], null)) },
      { key: 'asset', label: 'Asset', render: (t) => pick(t, ['asset', 'target', 'id'], '—') },
      { key: 'detail', label: 'Detail', render: (t) => asText(pick(t, ['detail', 'description', 'params', 'value'], null)) || '—' }
    ], triggers));
  }

  body.appendChild(h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } }, [
    h('button', { class: 'btn', text: 'Load this scenario', onclick: () => loadScenario(sId(s)) }),
    h('span', { class: 'muted', text: 'POST /api/v1/simulation/scenario {"scenario_id":"' + sId(s) + '"} · engineer only' })
  ]));

  elDetail.appendChild(safePanel('Scenario ' + sId(s) + (sName(s) ? ' — ' + sName(s) : ''), body));
}

/* ------------------------------------------------------------------- mount */

registerPage('simctl', {
  title: 'Simulation control',
  mount(el) {
    root = el;
    root.replaceChildren();
    root.appendChild(h('header', { class: 'page-head' }, [
      h('h2', { text: 'Simulation control' }),
      h('p', { class: 'muted' }, [
        'Start, pause, resume, reset, re-speed and load scenarios. These are engineer-only actions: '
        + 'any other role gets an audited HTTP 403, shown here as an authorisation refusal.'
      ])
    ]));

    elStatus = h('section', { class: 'panel' });
    elControls = h('section', { class: 'panel' });
    elScenarios = h('section', { class: 'panel' });
    elDetail = h('div', { class: 'detail' });
    root.appendChild(elStatus);
    root.appendChild(elControls);
    root.appendChild(elScenarios);
    root.appendChild(elDetail);

    renderStatus();
    renderControls();
    renderScenarios();
    renderDetail();

    sub('state', () => { renderStatus(); });

    loadSim();
    loadScenarios();
  },
  unmount() {
    for (const off of offs) { try { off(); } catch (e) { /* noop */ } }
    offs = [];
    if (root) root.replaceChildren();
    root = null; elStatus = null; elControls = null; elScenarios = null; elDetail = null;
  }
});
