// infra/railway/occ/js/pages/alarms.js (owner: WS4) — Page 8: alarm management, acknowledgement and incident correlation.
//
// WHY this page is built the way it is
// -----------------------------------------------------------------------------
// 1. The single most dangerous habit in a control room is treating "I pressed
//    acknowledge" as "the problem is gone". This page is built to make that
//    impossible to believe: acknowledging changes the AlarmStatus to
//    ACKNOWLEDGED and nothing else, and after an ack the row keeps a standing
//    "condition still present" marker plus a banner naming who acknowledged it
//    and when. CLEARED only ever comes from the engine, never from this UI.
// 2. Filtering is done by the API (GET /api/v1/alarms?severity=&category=&status=)
//    so what you see is a server answer, not a client-side slice of a stale
//    list. Free-text search is client-side on top of that and is labelled.
// 3. Incident correlation is explicitly a browser-side grouping of the alarms
//    already on screen — alarms that name the same asset, or that landed inside
//    one time window. It is labelled as correlation, never as a detection, and
//    it invents no incident IDs.
// 4. Adapters (safeTable/safeBadge/...) and pick(): WS3's js/core/** is being
//    written in parallel, and the contract freezes the enums (§4) and endpoints
//    (§6) but not UI argument shapes or alarm field names. Anything absent shows
//    as an em dash or as "not published" — never as an invented value.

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

async function confirmed(title, body) {
  try {
    const r = await confirmDialog({ title: title, body: body, message: body, confirmLabel: 'Acknowledge only' });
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

/* -------------------------------------------------------- enums and tones */

// Exactly the enums in contract §4 — no additions, no renames.
const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFORMATIONAL'];
const STATUSES = ['ACTIVE', 'ACKNOWLEDGED', 'CLEARED'];
const CATEGORIES = [
  'SIGNAL_FAILURE', 'TRACK_OCCUPANCY_FAULT', 'SWITCH_FAILURE', 'COMMUNICATION_LOSS',
  'ROUTE_CONFLICT', 'SENSOR_FAILURE', 'INTERLOCKING_REJECTION', 'TRAIN_DELAY', 'SIMULATOR_FAULT'
];
const SEV_TONE = { CRITICAL: 'crit', HIGH: 'crit', MEDIUM: 'warn', LOW: 'info', INFORMATIONAL: 'idle' };
const STATUS_TONE = { ACTIVE: 'crit', ACKNOWLEDGED: 'warn', CLEARED: 'ok' };

/* ------------------------------------------------------------------- state */

let root = null;
let offs = [];
let list = { loading: true, rows: [], error: null };
let history = null;        // lazily loaded ?status=CLEARED
let fSeverity = '';
let fCategory = '';
let fStatus = '';
let search = '';
let corrWindowS = 60;
let selectedId = null;
const ackResult = Object.create(null);   // alarm id -> what the ack endpoint answered
let elKpis = null;
let elTable = null;
let elDetail = null;
let elCorr = null;
let elHistory = null;

function sub(kind, fn) {
  let off = null;
  try { off = bus.subscribe(kind, fn); } catch (e) { return; }
  if (typeof off === 'function') offs.push(off);
  else offs.push(() => { try { if (bus.unsubscribe) bus.unsubscribe(kind, fn); } catch (e) { /* noop */ } });
}

// The app-layer role the OCC proxy is using, taken from the URL the operator
// opened. It is the honest value to record as "acknowledged by": it is who the
// SEC thinks is asking. It is not an identity claim and not a security control.
function currentRole() {
  try {
    return new URLSearchParams(window.location.search).get('role') || 'operator';
  } catch (e) {
    return 'operator';
  }
}

/* ------------------------------------------------------------- alarm fields */

const aId = (a) => pick(a, ['id', 'alarm_id'], null);
const aSeverity = (a) => pick(a, ['severity'], null);
const aCategory = (a) => pick(a, ['category'], null);
const aSource = (a) => pick(a, ['source', 'origin', 'raised_by'], null);
const aAsset = (a) => pick(a, ['asset', 'affected_asset', 'asset_id', 'subject'], null);
const aTs = (a) => pick(a, ['ts', 'raised_at', 'time', 'timestamp'], null);
const aDesc = (a) => pick(a, ['description', 'message', 'text'], null);
const aStatus = (a) => pick(a, ['status'], null);
const aAckBy = (a) => pick(a, ['acknowledged_by', 'ack_by', 'acked_by'], null);
const aAckTs = (a) => pick(a, ['acknowledged_at', 'ack_ts', 'acked_at'], null);
const aResolution = (a) => pick(a, ['resolution', 'resolved_by', 'resolution_note', 'cleared_reason'], null);

function tsMillis(a) {
  const t = aTs(a);
  if (!t) return null;
  const n = Date.parse(t);
  return Number.isNaN(n) ? null : n;
}

/* ---------------------------------------------------------------- fetching */

function query() {
  const parts = [];
  if (fSeverity) parts.push('severity=' + encodeURIComponent(fSeverity));
  if (fCategory) parts.push('category=' + encodeURIComponent(fCategory));
  if (fStatus) parts.push('status=' + encodeURIComponent(fStatus));
  return parts.length ? '?' + parts.join('&') : '';
}

function asRows(res) {
  if (Array.isArray(res)) return res;
  return pick(res, ['alarms', 'items', 'entries'], []) || [];
}

async function loadAlarms() {
  const q = query();
  list = { loading: true, rows: list.rows || [], error: null, query: q };
  renderTable();
  try {
    const res = await get('/api/v1/alarms' + q);
    list = { loading: false, rows: asRows(res), error: null, query: q };
  } catch (err) {
    list = { loading: false, rows: [], error: errInfo(err).message, query: q };
  }
  renderAll();
}

async function loadHistory() {
  history = { loading: true, rows: [] };
  renderHistory();
  try {
    const res = await get('/api/v1/alarms?status=CLEARED');
    history = { loading: false, rows: asRows(res) };
  } catch (err) {
    history = { loading: false, rows: [], error: errInfo(err).message };
  }
  renderHistory();
}

/* ---------------------------------------------------------------------- ack */

async function ackAlarm(id) {
  const by = currentRole();
  const ok = await confirmed(
    'Acknowledge alarm ' + id,
    'This records that you have seen it, as POST /api/v1/alarms/' + id + '/ack {"by":"' + by + '"}.\n\n'
    + 'It does NOT clear the condition, silence the cause or change anything on the railway. '
    + 'The alarm will stay on screen, marked ACKNOWLEDGED, until the engine itself clears it.'
  );
  if (!ok) return;
  try {
    const res = await post('/api/v1/alarms/' + encodeURIComponent(id) + '/ack', { by: by });
    ackResult[id] = { http: 200, body: res, by: by };
    say('Alarm ' + id + ' acknowledged by ' + by + ' — the condition is unchanged.', 'warn');
  } catch (err) {
    const info = errInfo(err);
    ackResult[id] = { http: info.status, verdict: info.verdict, error: info.message, by: by };
    if (info.status === 403) say('Not permitted for your role (audited, I9).', 'warn');
    else say('Acknowledgement failed: ' + info.message, 'error');
  }
  await loadAlarms();        // re-read from the engine: never assume the new status
  renderAll();
}

/* ------------------------------------------------------------------- table */

function visibleRows() {
  const q = search.trim().toUpperCase();
  if (!q) return list.rows;
  return list.rows.filter((a) => [aId(a), aSeverity(a), aCategory(a), aSource(a), aAsset(a), aDesc(a), aStatus(a), aAckBy(a)]
    .some((v) => v && String(v).toUpperCase().indexOf(q) >= 0));
}

const COLUMNS = [
  { key: 'id', label: 'ID', render: (a) => h('span', { class: 'mono', text: aId(a) || '—' }) },
  {
    key: 'severity', label: 'Severity',
    render: (a) => safeBadge(lbl(aSeverity(a)), SEV_TONE[aSeverity(a)] || 'idle')
  },
  { key: 'category', label: 'Category', render: (a) => lbl(aCategory(a)) },
  { key: 'source', label: 'Source', render: (a) => aSource(a) || '—' },
  { key: 'asset', label: 'Affected asset', render: (a) => (aAsset(a) ? h('span', { class: 'mono', text: aAsset(a) }) : '—') },
  { key: 'ts', label: 'Timestamp (sim)', render: (a) => tms(aTs(a)) },
  { key: 'description', label: 'Description', render: (a) => aDesc(a) || '—' },
  {
    key: 'status', label: 'Status',
    render: (a) => h('span', {}, [
      safeBadge(lbl(aStatus(a)), STATUS_TONE[aStatus(a)] || 'idle'),
      aStatus(a) === 'ACKNOWLEDGED'
        ? h('span', {}, [' ', safeBadge('condition still present', 'crit')])
        : null
    ].filter(Boolean))
  },
  {
    key: 'ack', label: 'Acknowledged by',
    render: (a) => (aAckBy(a)
      ? h('span', {}, [aAckBy(a), aAckTs(a) ? h('span', { class: 'muted', text: ' at ' + tms(aAckTs(a)) }) : null].filter(Boolean))
      : h('span', { class: 'muted', text: 'not acknowledged' }))
  },
  {
    key: 'resolution', label: 'Resolution',
    render: (a) => (aResolution(a) ? String(aResolution(a))
      : h('span', { class: 'muted', text: aStatus(a) === 'CLEARED' ? 'cleared, no note published' : 'unresolved' }))
  },
  {
    key: 'ackbtn', label: 'Acknowledge',
    render: (a) => (aStatus(a) === 'ACTIVE'
      ? h('button', {
        class: 'btn', text: 'Acknowledge',
        onclick: (ev) => { ev.stopPropagation(); ackAlarm(aId(a)); }
      })
      : h('span', { class: 'muted', text: aStatus(a) === 'ACKNOWLEDGED' ? 'already acknowledged' : 'n/a' }))
  }
];

function renderKpis() {
  if (!elKpis) return;
  elKpis.replaceChildren();
  const rows = list.rows || [];
  const counts = Object.create(null);
  for (const s of STATUSES) counts[s] = 0;
  for (const a of rows) {
    const st = aStatus(a);
    if (counts[st] !== undefined) counts[st] += 1;
  }
  const unack = rows.filter((a) => aStatus(a) === 'ACTIVE').length;
  const ackedNotCleared = rows.filter((a) => aStatus(a) === 'ACKNOWLEDGED').length;
  elKpis.appendChild(safeKpi('In this result', rows.length, 'GET /api/v1/alarms' + (list.query || '')));
  elKpis.appendChild(safeKpi('ACTIVE, not acknowledged', unack, 'AlarmStatus ACTIVE'));
  elKpis.appendChild(safeKpi('Acknowledged but NOT cleared', ackedNotCleared, 'the condition is still present'));
  const simAlarms = (bus && bus.state && bus.state.kpis && bus.state.kpis.alarms_active);
  if (simAlarms !== undefined && simAlarms !== null) {
    elKpis.appendChild(safeKpi('Engine alarms_active', simAlarms, '/api/v1/state.kpis.alarms_active'));
  }
}

function renderTable() {
  if (!elTable) return;
  elTable.replaceChildren();
  elTable.appendChild(h('p', { class: 'note' }, [
    h('strong', { text: 'Acknowledging an alarm clears nothing. ' }),
    'It sets AlarmStatus to ACKNOWLEDGED and records who did it. The underlying condition stays exactly as it was '
    + 'until the engine itself reports CLEARED.'
  ]));
  if (list.loading && !list.rows.length) {
    elTable.appendChild(safeState('loading', 'Loading GET /api/v1/alarms' + (list.query || '') + ' …'));
    return;
  }
  if (list.error) {
    elTable.appendChild(safeState('error', 'GET /api/v1/alarms' + (list.query || '') + ' failed: ' + list.error));
    return;
  }
  const rows = visibleRows();
  elTable.appendChild(h('p', { class: 'muted' }, [
    rows.length + ' of ' + list.rows.length + ' alarms shown · severity/category/status filters are applied by the API ('
    + 'GET /api/v1/alarms' + (list.query || '') + '); the text search is applied in the browser.'
  ]));
  if (!rows.length) {
    elTable.appendChild(safeState('empty', 'No alarm matches this filter and search.'));
    return;
  }
  elTable.appendChild(safeTable(COLUMNS, rows, (a) => { selectedId = aId(a); renderDetail(); }));
}

/* ------------------------------------------------------------------ detail */

function renderDetail() {
  if (!elDetail) return;
  elDetail.replaceChildren();
  if (!selectedId) {
    elDetail.appendChild(safeState('empty', 'Select an alarm to see its full record and acknowledgement history.'));
    return;
  }
  const a = (list.rows || []).concat((history && history.rows) || []).find((x) => aId(x) === selectedId);
  if (!a) {
    elDetail.appendChild(safeState('empty', 'Alarm ' + selectedId + ' is not in the current result set.'));
    return;
  }
  const body = h('div', { class: 'detail-body' });
  body.appendChild(h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, [
    safeBadge(lbl(aSeverity(a)), SEV_TONE[aSeverity(a)] || 'idle'),
    safeBadge(lbl(aStatus(a)), STATUS_TONE[aStatus(a)] || 'idle'),
    safeBadge(lbl(aCategory(a)), 'info')
  ]));

  if (aStatus(a) === 'ACKNOWLEDGED') {
    body.appendChild(h('p', { class: 'note' }, [
      h('strong', { text: 'Acknowledged, not cleared. ' }),
      'Seen by ' + (aAckBy(a) || 'unknown') + (aAckTs(a) ? ' at ' + tms(aAckTs(a)) : '')
      + '. The condition that raised this alarm is still present as far as the engine is concerned; '
      + 'it will report CLEARED when, and only when, the cause goes away.'
    ]));
  }

  const dl = h('dl', { class: 'kv' });
  const kv = (k, v) => {
    dl.appendChild(h('dt', { text: k }));
    dl.appendChild(h('dd', {}, [v === null || v === undefined || v === '' ? '—' : v]));
  };
  kv('Alarm ID', h('span', { class: 'mono', text: aId(a) }));
  kv('Severity', lbl(aSeverity(a)));
  kv('Category', lbl(aCategory(a)));
  kv('Source', aSource(a));
  kv('Affected asset', aAsset(a) ? h('span', { class: 'mono', text: aAsset(a) }) : null);
  kv('Raised at (sim time)', tms(aTs(a)));
  kv('Description', aDesc(a));
  kv('Status', lbl(aStatus(a)));
  kv('Acknowledged by', aAckBy(a));
  kv('Acknowledged at', aAckTs(a) ? tms(aAckTs(a)) : null);
  kv('Resolution', aResolution(a));
  body.appendChild(dl);

  const rec = ackResult[aId(a)];
  if (rec) {
    const box = h('div', {});
    box.appendChild(h('h4', { text: 'Last acknowledgement attempt from this session' }));
    if (rec.http === 200) {
      box.appendChild(h('p', {}, [
        safeBadge('HTTP 200 — acknowledged', 'warn'), ' by ', h('strong', { text: rec.by }),
        '. The engine recorded the acknowledgement; the condition was not touched.'
      ]));
      const inv = pick(rec.body, ['invariant'], null);
      const reasons = pick(rec.body, ['reasons'], null);
      if (inv) box.appendChild(h('p', { class: 'mono', text: 'invariant ' + inv }));
      if (Array.isArray(reasons) && reasons.length) {
        box.appendChild(h('ul', {}, reasons.map((r) => h('li', { text: String(r) }))));
      }
    } else if (rec.http === 403) {
      box.appendChild(h('p', {}, [safeBadge('HTTP 403 — NOT PERMITTED', 'crit')]));
      box.appendChild(h('p', { class: 'muted' }, [
        'The SEC rejected and audited the acknowledgement (I9): the app-layer role sent by the OCC proxy may not ack alarms.'
      ]));
    } else {
      box.appendChild(h('p', {}, [safeBadge('HTTP ' + (rec.http || 'error'), 'crit')]));
      box.appendChild(h('p', { class: 'muted', text: rec.error || '' }));
    }
    body.appendChild(box);
  }

  // Related alarms on the same asset — the start of an incident, not a verdict.
  const asset = aAsset(a);
  if (asset) {
    const related = (list.rows || []).filter((x) => aId(x) !== aId(a) && aAsset(x) === asset);
    const rbox = h('div', {});
    rbox.appendChild(h('h4', { text: 'Other alarms naming the same asset' }));
    if (!related.length) {
      rbox.appendChild(h('p', { class: 'muted', text: 'none in the current result set' }));
    } else {
      rbox.appendChild(safeTable([
        { key: 'id', label: 'ID', render: (x) => h('span', { class: 'mono', text: aId(x) }) },
        { key: 'sev', label: 'Severity', render: (x) => safeBadge(lbl(aSeverity(x)), SEV_TONE[aSeverity(x)] || 'idle') },
        { key: 'cat', label: 'Category', render: (x) => lbl(aCategory(x)) },
        { key: 'ts', label: 'Raised', render: (x) => tms(aTs(x)) },
        { key: 'status', label: 'Status', render: (x) => lbl(aStatus(x)) }
      ], related));
    }
    body.appendChild(rbox);
  }

  elDetail.appendChild(safePanel('Alarm ' + aId(a), body));
}

/* ------------------------------------------------------------- correlation */

// Two honest groupings, both computed here in the browser from the alarms the
// API returned: same affected asset, and same time window. No incident IDs are
// minted and nothing is called a detection.
function assetGroups() {
  const by = Object.create(null);
  for (const a of (list.rows || [])) {
    const k = aAsset(a) || '(no asset published)';
    (by[k] = by[k] || []).push(a);
  }
  return Object.keys(by).filter((k) => by[k].length > 1).map((k) => ({ key: k, rows: by[k] }));
}

function windowGroups() {
  const withTs = (list.rows || []).filter((a) => tsMillis(a) !== null)
    .slice().sort((x, y) => tsMillis(x) - tsMillis(y));
  const out = [];
  let cur = [];
  for (const a of withTs) {
    if (!cur.length) { cur = [a]; continue; }
    if (tsMillis(a) - tsMillis(cur[cur.length - 1]) <= corrWindowS * 1000) cur.push(a);
    else { if (cur.length > 1) out.push(cur); cur = [a]; }
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

function renderCorrelation() {
  if (!elCorr) return;
  elCorr.replaceChildren();
  elCorr.appendChild(h('h3', { text: 'Incident correlation' }));
  elCorr.appendChild(h('p', { class: 'muted' }, [
    'Computed in this browser by grouping the alarms the API just returned — by affected asset, and by arrival '
    + 'inside one time window. It is a reading aid, not a detection, and it creates no incident records.'
  ]));

  const ctl = h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } });
  const win = h('input', { class: 'input', type: 'number', min: '5', max: '3600', value: String(corrWindowS), style: { width: '100px' } });
  win.addEventListener('change', () => {
    const n = Number(win.value);
    if (n >= 5) { corrWindowS = n; renderCorrelation(); }
  });
  ctl.appendChild(h('label', { class: 'muted', text: 'Time window (seconds):' }));
  ctl.appendChild(win);
  elCorr.appendChild(ctl);

  const ag = assetGroups();
  elCorr.appendChild(h('h4', { text: 'Alarms sharing an affected asset' }));
  if (!ag.length) {
    elCorr.appendChild(safeState('empty', 'No asset has more than one alarm in the current result set.'));
  } else {
    for (const g of ag) {
      elCorr.appendChild(h('p', {}, [
        safeBadge(g.rows.length + ' alarms', 'warn'), ' on asset ', h('span', { class: 'mono', text: g.key }),
        ' · ', g.rows.map((a) => aId(a)).join(', ')
      ]));
    }
  }

  const wg = windowGroups();
  elCorr.appendChild(h('h4', { text: 'Alarms within ' + corrWindowS + ' s of each other' }));
  if (!wg.length) {
    elCorr.appendChild(safeState('empty',
      'No two alarms in the current result set fall inside that window (or no timestamps were published).'));
  } else {
    for (const g of wg) {
      elCorr.appendChild(h('p', {}, [
        safeBadge(g.length + ' alarms', 'warn'), ' between ', tms(aTs(g[0])), ' and ', tms(aTs(g[g.length - 1])),
        ' · ', g.map((a) => aId(a) + (aAsset(a) ? '@' + aAsset(a) : '')).join(', ')
      ]));
    }
  }
}

/* ----------------------------------------------------------------- history */

function renderHistory() {
  if (!elHistory) return;
  elHistory.replaceChildren();
  elHistory.appendChild(h('h3', { text: 'Alarm history (cleared alarms)' }));
  elHistory.appendChild(h('p', { class: 'muted', text: 'GET /api/v1/alarms?status=CLEARED' }));
  if (!history) {
    elHistory.appendChild(h('p', {}, [h('button', { class: 'btn', text: 'Load cleared alarms', onclick: () => loadHistory() })]));
    return;
  }
  if (history.loading) {
    elHistory.appendChild(safeState('loading', 'Loading GET /api/v1/alarms?status=CLEARED …'));
    return;
  }
  if (history.error) {
    elHistory.appendChild(safeState('error', 'GET /api/v1/alarms?status=CLEARED failed: ' + history.error));
    return;
  }
  if (!history.rows.length) {
    elHistory.appendChild(safeState('empty', 'The engine reports no cleared alarms.'));
    return;
  }
  elHistory.appendChild(safeTable([
    { key: 'id', label: 'ID', render: (a) => h('span', { class: 'mono', text: aId(a) }) },
    { key: 'sev', label: 'Severity', render: (a) => safeBadge(lbl(aSeverity(a)), SEV_TONE[aSeverity(a)] || 'idle') },
    { key: 'cat', label: 'Category', render: (a) => lbl(aCategory(a)) },
    { key: 'asset', label: 'Asset', render: (a) => aAsset(a) || '—' },
    { key: 'ts', label: 'Raised', render: (a) => tms(aTs(a)) },
    { key: 'ack', label: 'Acknowledged by', render: (a) => aAckBy(a) || '—' },
    { key: 'res', label: 'Resolution', render: (a) => aResolution(a) || '—' }
  ], history.rows, (a) => { selectedId = aId(a); renderDetail(); }));
}

/* ------------------------------------------------------------------ render */

function renderAll() {
  renderKpis();
  renderTable();
  renderDetail();
  renderCorrelation();
}

registerPage('alarms', {
  title: 'Alarms',
  mount(el) {
    root = el;
    root.replaceChildren();
    root.appendChild(h('header', { class: 'page-head' }, [
      h('h2', { text: 'Alarms' }),
      h('p', { class: 'muted' }, [
        'All 9 alarm categories and 5 severities from the contract, straight from the engine. '
        + 'Acknowledgement is a record that someone looked — it never clears the cause.'
      ])
    ]));

    elKpis = h('div', { class: 'kpi-row', style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } });
    root.appendChild(elKpis);

    const bar = h('div', { class: 'filter-bar', style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } });
    const mk = (label, values, current, onset) => {
      const s = h('select', { class: 'select' },
        [h('option', { value: '', text: label })].concat(values.map((v) => h('option', { value: v, text: v }))));
      s.value = current;
      s.addEventListener('change', () => onset(s.value));
      return s;
    };
    bar.appendChild(mk('All severities', SEVERITIES, fSeverity, (v) => { fSeverity = v; loadAlarms(); }));
    bar.appendChild(mk('All categories', CATEGORIES, fCategory, (v) => { fCategory = v; loadAlarms(); }));
    bar.appendChild(mk('All statuses', STATUSES, fStatus, (v) => { fStatus = v; loadAlarms(); }));
    const q = h('input', { class: 'input', type: 'search', placeholder: 'Search id, asset, source, description', value: search });
    q.addEventListener('input', () => { search = q.value; renderTable(); });
    bar.appendChild(q);
    bar.appendChild(h('button', { class: 'btn', text: 'Reload', onclick: () => loadAlarms() }));
    root.appendChild(bar);

    elTable = h('section', { class: 'panel' });
    elDetail = h('div', { class: 'detail' });
    elCorr = h('section', { class: 'panel' });
    elHistory = h('section', { class: 'panel' });
    root.appendChild(elTable);
    root.appendChild(elDetail);
    root.appendChild(elCorr);
    root.appendChild(elHistory);

    renderAll();
    renderHistory();

    // Live: the SSE alarm event tells us the set changed; re-read it from the API
    // so what is on screen is always a server answer, not a patched local copy.
    sub('alarm', () => { loadAlarms(); });
    sub('state', () => { renderKpis(); });

    loadAlarms();
  },
  unmount() {
    for (const off of offs) { try { off(); } catch (e) { /* noop */ } }
    offs = [];
    if (root) root.replaceChildren();
    root = null; elKpis = null; elTable = null; elDetail = null; elCorr = null; elHistory = null;
  }
});
