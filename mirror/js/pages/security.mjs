// infra/railway/occ/js/pages/security.js (owner: WS4) — Security Operations: only what can be sourced, with its source named.
//
// WHY this page is built the way it is
// -----------------------------------------------------------------------------
// 1. It is kept strictly separate from the railway operational pages because it
//    answers a different question. The interlocking is the SAFETY layer: it
//    decides whether a movement is safe. The gateway (certificates, TOTP,
//    per-user PermitOpen, JIT expiry, nftables policy drop) is the SECURITY
//    boundary: it decides whether a person may reach the OT zone at all. Those
//    are two different decisions and this page says so on screen, because
//    conflating them is how people end up believing an interlocking refusal is
//    an intrusion detection.
// 2. It invents nothing. The honest position is that this page runs inside
//    ot_net: by design the OT zone cannot reach mon_net (three of the four
//    Docker networks are internal: true, and logs leave the zones by read-only
//    volume, never by network — contract §1). So the browser CANNOT query
//    Elasticsearch or Kibana, and no authentication event, firewall drop, JIT
//    grant or attack detection can be shown here without fabricating it.
//    Every such section therefore renders an emptyState that names the real
//    source and how to view it, instead of a plausible-looking chart.
// 3. What IS genuinely live here is the OT application's own audit trail: the
//    interlocking decision log (GET /api/v1/safety-log) and the operational
//    event log (GET /api/v1/events), including the I9 entries where the SEC
//    rejected and audited a malformed, unauthorised or non-existent command.
//    Those are labelled as OT application audit, not as network security
//    monitoring.
// 4. The role banner states plainly that the X-OT-Role the OCC proxy sends is an
//    application-layer role for the simulation and is NOT the security boundary.
//    Contract §6 requires that wording and forbids overclaiming it.
// 5. Adapters and pick() match the other WS4 pages: WS3's js/core/** is written
//    in parallel, so each core UI call has one adapter with a plain fallback.

import { get } from '../core/api.mjs';
import { bus } from '../core/bus.mjs';
import { dataTable, detailPanel, statusBadge, kpiCard,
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

/* ------------------------------------------------------------- sourcing text */

// Where the data this page cannot reach actually lives. These are repo paths and
// addresses, stated as sourcing instructions — not as data, and not as findings.
const SIEM = {
  kibana: 'http://127.0.0.1:5601',
  dataView: 'otgw-*',
  panels: 'monitoring/kibana/DASHBOARD.md',
  objects: 'monitoring/kibana/otgw-dashboard.ndjson',
  setup: 'monitoring/kibana/setup_dashboard.sh',
  rules: 'monitoring/elk/elastalert/rules/',
  shipper: 'monitoring/filebeat/filebeat.yml',
  logstash: 'monitoring/elk/pipeline/ot.conf',
  logs: 'logs/jumphost/{auth.log,audit.log,tlog/*.json}, logs/fw1/fw.log, logs/fw2/fw.log, logs/guacamole/*.log'
};

const DECISION_TONE = { APPROVED: 'ok', LOCKED: 'info', PENDING: 'warn', RELEASED: 'idle', REJECTED: 'crit' };

/* ------------------------------------------------------------------- state */

let root = null;
let offs = [];
let safety = { loading: true, rows: [], error: null };
let events = { loading: true, rows: [], error: null };
let secReach = { probing: true, ok: false, detail: null };
let selected = null;
let elOverview = null;
let elRemote = null;
let elTimeline = null;
let elIncident = null;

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

async function probeSec() {
  secReach = { probing: true, ok: false, detail: null };
  renderOverview();
  try {
    const d = await get('/api/v1/simulation');
    secReach = {
      probing: false, ok: true,
      detail: 'mode ' + lbl(pick(d, ['mode'], null)) + ', tick ' + String(pick(d, ['tick'], '—'))
    };
  } catch (err) {
    const info = errInfo(err);
    secReach = { probing: false, ok: false, detail: 'HTTP ' + (info.status || 'error') + ' — ' + info.message };
  }
  renderOverview();
}

async function loadSafety() {
  safety = { loading: true, rows: safety.rows || [], error: null };
  renderOverview();
  renderTimeline();
  try {
    const res = await get('/api/v1/safety-log?limit=300');
    const rows = Array.isArray(res) ? res : (pick(res, ['decisions', 'log', 'items', 'entries'], []) || []);
    safety = { loading: false, rows: rows, error: null };
  } catch (err) {
    safety = { loading: false, rows: [], error: errInfo(err).message };
  }
  renderOverview();
  renderTimeline();
}

async function loadEvents() {
  events = { loading: true, rows: [], error: null };
  renderTimeline();
  try {
    const res = await get('/api/v1/events?limit=300');
    const rows = Array.isArray(res) ? res : (pick(res, ['events', 'items', 'entries'], []) || []);
    events = { loading: false, rows: rows, error: null };
  } catch (err) {
    events = { loading: false, rows: [], error: errInfo(err).message };
  }
  renderTimeline();
}

/* ------------------------------------------------------- derived, from data */

const dTs = (r) => pick(r, ['ts', 'sim_time', 'time', 'timestamp'], null);
const dDecision = (r) => pick(r, ['decision'], null);
const dInvariant = (r) => pick(r, ['invariant'], null);
const dReasons = (r) => pick(r, ['reasons'], null);
const dRequest = (r) => pick(r, ['request_id', 'rq'], null);
const dWhat = (r) => [pick(r, ['command', 'action', 'kind', 'type'], null),
  pick(r, ['asset', 'subject', 'target', 'route_id', 'signal_id', 'point_id', 'train_id'], null)]
  .filter(Boolean).join(' ');
const dRole = (r) => pick(r, ['role', 'by', 'principal', 'actor'], null);

function byInvariant() {
  const counts = Object.create(null);
  for (const r of safety.rows) {
    const i = dInvariant(r) || '(none — approved)';
    counts[i] = (counts[i] || 0) + 1;
  }
  return counts;
}

// I9 is "a malformed, unauthorised or non-existent command is rejected and
// audited" — the only genuinely security-shaped record this API exposes.
function auditedRefusals() {
  const fromSafety = safety.rows.filter((r) => dInvariant(r) === 'I9');
  const fromEvents = events.rows.filter((r) => pick(r, ['invariant'], null) === 'I9');
  const seen = Object.create(null);
  const out = [];
  for (const r of fromSafety.concat(fromEvents)) {
    const k = [dTs(r), dRequest(r), dWhat(r)].join('|');
    if (seen[k]) continue;
    seen[k] = true;
    out.push(r);
  }
  return out;
}

/* ---------------------------------------------------------------- overview */

function boundaryNote() {
  return h('section', { class: 'note' }, [
    h('h3', { text: 'Two different decisions — do not confuse them' }),
    h('ul', {}, [
      h('li', {}, [
        h('strong', { text: 'Security boundary: the gateway. ' }),
        'SSH certificates, TOTP, per-user PermitOpen, JIT expiry and the reaper on the jump host, plus '
        + 'nftables policy drop on both firewalls. That is what decides whether a person can reach the OT zone '
        + 'at all, and it is enforced outside this application.'
      ]),
      h('li', {}, [
        h('strong', { text: 'Safety layer: the interlocking in the SEC. ' }),
        'Invariants I1–I9 decide whether a movement is safe. An HTTP 409 from the railway API is a safety '
        + 'refusal, not a security detection, and it does not mean anyone attacked anything.'
      ]),
      h('li', {}, [
        h('strong', { text: 'The app-layer role is neither. ' }),
        'The OCC proxy sends X-OT-Role (currently ', h('strong', { text: currentRole() }),
        ') and the SEC honours it to show least privilege inside the OT app. Contract §6 is explicit that '
        + 'this is not the security boundary and must never be described as one.'
      ])
    ])
  ]);
}

function renderOverview() {
  if (!elOverview) return;
  elOverview.replaceChildren();
  elOverview.appendChild(h('h3', { text: 'Security overview' }));
  elOverview.appendChild(h('p', { class: 'muted' }, [
    'Only two things on this page are live: the OT application’s own audit trail, and whether this browser can '
    + 'reach the SEC API. Everything a SOC would actually watch — logins, firewall drops, JIT grants, '
    + 'detections — lives in the SIEM on mon_net, which this page cannot reach by design. Those sections below '
    + 'tell you where to look instead of showing you a guess.'
  ]));

  const row = h('div', { class: 'kpi-row', style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } });

  row.appendChild(safeKpi('App-layer role in use', currentRole(),
    'from ?role= on this URL · simulation only, not a security control'));

  if (secReach.probing) {
    row.appendChild(safeKpi('SEC API', 'probing…', 'GET /api/v1/simulation'));
  } else {
    row.appendChild(safeKpi('SEC API', secReach.ok ? 'reachable' : 'unreachable',
      'GET /api/v1/simulation · ' + (secReach.detail || '')));
  }

  if (safety.error) {
    row.appendChild(safeKpi('Interlocking decisions', 'unavailable', 'GET /api/v1/safety-log failed'));
  } else {
    row.appendChild(safeKpi('Interlocking decisions recorded', safety.rows.length,
      'GET /api/v1/safety-log?limit=300'));
    row.appendChild(safeKpi('Audited command refusals (I9)', auditedRefusals().length,
      'malformed, unauthorised or non-existent commands'));
  }
  elOverview.appendChild(row);

  elOverview.appendChild(h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } }, [
    safeBadge(secReach.ok ? 'SEC API reachable from this browser' : 'SEC API not answering',
      secReach.probing ? 'idle' : secReach.ok ? 'ok' : 'crit'),
    h('button', { class: 'btn', text: 'Re-probe', onclick: () => probeSec() })
  ]));

  // Invariant breakdown of the decision log: real counts, labelled as safety.
  const counts = byInvariant();
  const keys = Object.keys(counts).sort();
  elOverview.appendChild(h('h4', { text: 'Interlocking decisions by invariant (safety layer, not security)' }));
  if (safety.loading && !safety.rows.length) {
    elOverview.appendChild(safeState('loading', 'Loading GET /api/v1/safety-log …'));
  } else if (safety.error) {
    elOverview.appendChild(safeState('error', 'GET /api/v1/safety-log failed: ' + safety.error));
  } else if (!keys.length) {
    elOverview.appendChild(safeState('empty', 'The engine has recorded no interlocking decision yet.'));
  } else {
    const strip = h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } });
    for (const k of keys) {
      strip.appendChild(safeBadge(k + ' · ' + counts[k], k === '(none — approved)' ? 'ok' : k === 'I9' ? 'warn' : 'info'));
    }
    elOverview.appendChild(strip);
  }

  elOverview.appendChild(h('h4', { text: 'Sections this page deliberately leaves empty' }));
  elOverview.appendChild(safeState('empty',
    'Authentication events, firewall drops, JIT grants and revocations, certificate failures and attack detections '
    + 'are NOT shown here and are not fabricated. They are produced on the gateway and the firewalls, shipped '
    + 'read-only by ' + SIEM.shipper + ' into Logstash (' + SIEM.logstash + ') and indexed in Elasticsearch as '
    + SIEM.dataView + '. View them in Kibana at ' + SIEM.kibana + ' (admin plane only — mon_net is an internal '
    + 'Docker network and is not routable from the OT zone this page runs in). Panel definitions: ' + SIEM.panels
    + '; importable saved objects: ' + SIEM.objects + '; alerting rules: ' + SIEM.rules + '.'));
}

/* ------------------------------------------------- remote access monitoring */

function renderRemote() {
  if (!elRemote) return;
  elRemote.replaceChildren();
  elRemote.appendChild(h('h3', { text: 'Remote access monitoring' }));
  elRemote.appendChild(h('p', { class: 'muted' }, [
    'Who is connected to the OT zone, from where, with what authorisation and for how long — that record exists, '
    + 'but not here. It is produced by the jump host and the firewalls and is only readable in the SIEM.'
  ]));
  elRemote.appendChild(safeState('empty',
    'No session data is available to this page, and none is invented. Active remote sessions, login successes and '
    + 'failures, TOTP outcomes, per-user PermitOpen denials, JIT grants/revocations and session recordings come from '
    + SIEM.logs + ', shipped read-only by ' + SIEM.shipper + ' (the shipper can read every source and write to none). '
    + 'To view them: open Kibana at ' + SIEM.kibana + ', data view ' + SIEM.dataView
    + ', and use the panels described in ' + SIEM.panels + ' (login failures over time, active remote sessions, '
    + 'firewall drops by destination, JIT grants vs revokes, cert-invalid attempts, source health, time-to-alert).'));
  elRemote.appendChild(h('p', { class: 'muted' }, [
    'Why it cannot be proxied here: contract §1 — logs leave the zones by read-only volume, never by network, '
    + 'and three of the four Docker networks are internal. Giving this page a path to the SIEM would mean giving the OT '
    + 'zone a new outbound route, which is exactly what FW2-DROP-EGRESS exists to prevent. An honest empty panel is '
    + 'the correct outcome.'
  ]));
  elRemote.appendChild(h('p', {}, [
    h('a', { class: 'btn', href: SIEM.kibana, target: '_blank', rel: 'noreferrer noopener', text: 'Open Kibana (admin plane)' }),
    ' ',
    h('span', { class: 'muted', text: 'This link only resolves on the host that runs the monitoring stack; from inside the OT zone it will not connect.' })
  ]));
}

/* ------------------------------------------------- security event timeline */

const TIMELINE_COLUMNS = [
  { key: 'ts', label: 'Sim time', render: (r) => tms(dTs(r)) },
  { key: 'rq', label: 'Request', render: (r) => h('span', { class: 'mono', text: dRequest(r) || '—' }) },
  { key: 'what', label: 'Command / subject', render: (r) => h('span', { class: 'mono', text: dWhat(r) || '—' }) },
  { key: 'role', label: 'Role as the SEC saw it', render: (r) => (dRole(r) ? String(dRole(r)) : h('span', { class: 'muted', text: 'not published' })) },
  {
    key: 'decision', label: 'Decision',
    render: (r) => (dDecision(r) ? safeBadge(lbl(dDecision(r)), DECISION_TONE[dDecision(r)] || 'idle') : '—')
  },
  {
    key: 'invariant', label: 'Invariant',
    render: (r) => (dInvariant(r) ? h('strong', { class: 'mono', text: dInvariant(r) }) : h('span', { class: 'muted', text: 'none' }))
  },
  {
    key: 'reason', label: 'Reason, exactly as the engine wrote it',
    render: (r) => {
      const rs = dReasons(r);
      if (Array.isArray(rs) && rs.length) return h('ul', {}, rs.map((x) => h('li', { text: String(x) })));
      const one = pick(r, ['reason', 'message', 'description'], null);
      return one ? String(one) : '—';
    }
  }
];

function renderTimeline() {
  if (!elTimeline) return;
  elTimeline.replaceChildren();
  elTimeline.appendChild(h('h3', { text: 'Security event timeline — OT application audit' }));
  elTimeline.appendChild(h('p', { class: 'muted' }, [
    'These are the SEC’s own audited command refusals: invariant I9, “a malformed, unauthorised or '
    + 'non-existent command is rejected and audited”. Sources: GET /api/v1/safety-log?limit=300 and '
    + 'GET /api/v1/events?limit=300. The SEC also appends its audit to a JSONL file for the SIEM (contract §3); '
    + 'that file is not readable from the browser, so these two endpoints are its view here.'
  ]));
  elTimeline.appendChild(h('p', {}, [
    h('button', { class: 'btn', text: 'Reload audit', onclick: () => { loadSafety(); loadEvents(); } })
  ]));

  if ((safety.loading || events.loading) && !safety.rows.length && !events.rows.length) {
    elTimeline.appendChild(safeState('loading', 'Loading the audit endpoints…'));
    return;
  }
  if (safety.error && events.error) {
    elTimeline.appendChild(safeState('error',
      'Both audit endpoints failed — /api/v1/safety-log: ' + safety.error + ' · /api/v1/events: ' + events.error));
    return;
  }

  const rows = auditedRefusals();
  if (!rows.length) {
    elTimeline.appendChild(safeState('empty',
      'The SEC has recorded no I9 refusal in the window it still holds. That is a real absence, not a failed query: '
      + 'nothing malformed, unauthorised or aimed at a non-existent asset has been rejected since the engine started '
      + 'or was reset. Gateway-side security events (authentication, firewall, JIT) are not in this log at all — '
      + 'see the remote access section above for where they live.'));
  } else {
    elTimeline.appendChild(h('p', { class: 'muted', text: rows.length + ' audited refusals' }));
    elTimeline.appendChild(safeTable(TIMELINE_COLUMNS, rows, (r) => {
      selected = r;
      renderIncident();
    }));
  }

  // The rest of the decision log, shown separately so a safety refusal is never
  // mistaken for a security event.
  const others = safety.rows.filter((r) => dInvariant(r) !== 'I9');
  elTimeline.appendChild(h('h4', { text: 'For contrast: interlocking decisions (safety layer)' }));
  if (!others.length) {
    elTimeline.appendChild(safeState('empty', 'No other interlocking decision is in the log yet.'));
  } else {
    elTimeline.appendChild(h('p', { class: 'muted' }, [
      others.length + ' decisions. These are safety outcomes, not security events: a rejection here means the '
      + 'railway refused an unsafe movement. The full log, with every approval, is on the Routes page.'
    ]));
    elTimeline.appendChild(safeTable(TIMELINE_COLUMNS, others.slice(0, 50), (r) => { selected = r; renderIncident(); }));
  }
}

/* -------------------------------------------------------- incident details */

function renderIncident() {
  if (!elIncident) return;
  elIncident.replaceChildren();
  elIncident.appendChild(h('h3', { text: 'Incident details' }));
  if (!selected) {
    elIncident.appendChild(safeState('empty',
      'Select a row above to see the full audited record. Correlated multi-source incidents (an attack scenario '
      + 'spanning gateway, firewall and OT logs) are assembled in the SIEM, not here: ElastAlert rules in '
      + SIEM.rules + ' raise them, and the dashboard in ' + SIEM.panels + ' shows them with time-to-alert. '
      + 'This page will not reconstruct them from guesses.'));
    return;
  }
  const body = h('div', { class: 'detail-body' });
  const dl = h('dl', { class: 'kv' });
  const kv = (k, v) => {
    dl.appendChild(h('dt', { text: k }));
    dl.appendChild(h('dd', {}, [v === null || v === undefined || v === '' ? h('span', { class: 'muted', text: 'not published' }) : v]));
  };
  kv('Sim time', tms(dTs(selected)));
  kv('Request ID', dRequest(selected) ? h('span', { class: 'mono', text: dRequest(selected) }) : null);
  kv('Command / subject', dWhat(selected) ? h('span', { class: 'mono', text: dWhat(selected) }) : null);
  kv('Role as the SEC saw it', dRole(selected));
  kv('Decision', dDecision(selected) ? safeBadge(lbl(dDecision(selected)), DECISION_TONE[dDecision(selected)] || 'idle') : null);
  kv('Invariant', dInvariant(selected) ? h('strong', { class: 'mono', text: dInvariant(selected) }) : null);
  const checked = pick(selected, ['checked'], null);
  kv('Invariants checked', Array.isArray(checked) ? checked.join(', ') : null);
  body.appendChild(dl);

  const rs = dReasons(selected);
  body.appendChild(h('h4', { text: 'Reasons, exactly as the engine returned them' }));
  if (Array.isArray(rs) && rs.length) {
    body.appendChild(h('ul', {}, rs.map((x) => h('li', { text: String(x) }))));
  } else {
    body.appendChild(h('p', { class: 'muted', text: pick(selected, ['reason', 'message'], 'none published') }));
  }

  body.appendChild(h('h4', { text: 'Raw record' }));
  body.appendChild(h('pre', { class: 'mono', text: JSON.stringify(selected, null, 2) }));

  body.appendChild(h('p', { class: 'muted' }, [
    'What this record is: one decision by the OT application about one command. What it is not: evidence about who '
    + 'sent it, from where, or whether they were authorised to reach the zone. That evidence is on the gateway and in '
    + 'the SIEM (' + SIEM.kibana + ', data view ' + SIEM.dataView + ').'
  ]));

  elIncident.appendChild(safePanel('Audited record' + (dRequest(selected) ? ' ' + dRequest(selected) : ''), body));
}

/* ------------------------------------------------------------------- mount */

registerPage('security', {
  title: 'Security operations',
  mount(el) {
    root = el;
    root.replaceChildren();
    root.appendChild(h('header', { class: 'page-head' }, [
      h('h2', { text: 'Security operations' }),
      h('p', { class: 'muted' }, [
        'Separate from the railway operational pages on purpose. Every panel here either shows data from a named '
        + 'endpoint or says exactly where the data lives and how to view it. Nothing on this page is simulated, '
        + 'illustrative or filled in for effect.'
      ])
    ]));

    root.appendChild(boundaryNote());

    elOverview = h('section', { class: 'panel' });
    elRemote = h('section', { class: 'panel' });
    elTimeline = h('section', { class: 'panel' });
    elIncident = h('div', { class: 'detail' });
    root.appendChild(elOverview);
    root.appendChild(elRemote);
    root.appendChild(elTimeline);
    root.appendChild(elIncident);

    renderOverview();
    renderRemote();
    renderTimeline();
    renderIncident();

    // Live: a new safety decision may be an I9 audit record, so re-read it.
    sub('safety', (d) => {
      if (d) {
        safety.rows = [d].concat(safety.rows || []).slice(0, 300);
        renderOverview();
        renderTimeline();
      } else {
        loadSafety();
      }
    });

    probeSec();
    loadSafety();
    loadEvents();
  },
  unmount() {
    for (const off of offs) { try { off(); } catch (e) { /* noop */ } }
    offs = [];
    if (root) root.replaceChildren();
    root = null; elOverview = null; elRemote = null; elTimeline = null; elIncident = null;
  }
});
