// infra/railway/occ/js/pages/trains.js (owner: WS3) — PAGE 3, trains: list, detail, commands.
//
// WHY THE COMMANDS ARE LABELLED "SIMULATION ONLY": PAUSE / RESUME / STOP /
// EMERGENCY_STOP / COMMS_LOSS / COMMS_RESTORE are not a railway control interface. They
// drive the SIMULATION so a scenario can be staged — "what does the interlocking do when
// this train loses comms" (invariant I8). Presenting them as train control would be the
// kind of overclaim contract §9 forbids, so the card says what they are, every one needs
// a confirm, and the verdict the SEC returns is shown verbatim.
//
// WHY A 409 IS SHOWN AS A SUCCESS, NOT AN ERROR: contract §6 — a 409 carries the verdict
// object and means the interlocking refused. That is the safety system working. The UI
// shows the invariant ID and the first reason, keeps the refusal in the command log on
// the page, and never offers an override, because there is none.
//
// WHY HISTORY IS FETCHED, NOT ACCUMULATED: GET /api/v1/trains/{id}/history is the
// engine's own movement log. Building a timeline from the ticks this browser happened to
// witness would be a different, worse thing that looked the same — and would be empty
// for any train whose history predates the operator opening the page.

import { subscribe, getState, refreshState } from '../core/bus.mjs';
import { registerPage, setSubCrumb, navigate } from '../core/router.mjs';
import { topologyIndex } from '../core/topology.mjs';
import { api, ApiError, getRole } from '../core/api.mjs';
import {
  el, card, dataTable, detailPanel, statusBadge, kpiCard, toast, confirmDialog,
  loadingState, emptyState, errorState, tabs, button, kvList, clear,
} from '../core/ui.mjs';
import {
  fmtSpeed, fmtDistance, fmtDelay, fmtTime, fmtDateTime, fmtNumber, fmtAgo,
  enumInfo, DASH, missing,
} from '../core/fmt.mjs';

// The six commands of contract §6, with what each one is for. `tone` drives the confirm
// dialog, and `requireText` is used for the one command an operator should have to mean.
const COMMANDS = [
  { id: 'PAUSE', label: 'Pause', tone: 'warn',
    what: 'Holds this train where it is. The interlocking and every other train keep running.' },
  { id: 'RESUME', label: 'Resume', tone: 'ok',
    what: 'Releases a paused train back to its route.' },
  { id: 'STOP', label: 'Stop', tone: 'warn',
    what: 'Brings the train to a normal stand.' },
  { id: 'EMERGENCY_STOP', label: 'Emergency stop', tone: 'critical', requireText: 'STOP',
    what: 'Immediate stop. Expect alarms and a DELAYED/EMERGENCY_STOP status downstream.' },
  { id: 'COMMS_LOSS', label: 'Inject comms loss', tone: 'danger',
    what: 'Simulates losing contact with this train. Invariant I8 should drive it to '
        + 'COMMUNICATION_LOST and the protecting signals to their most restrictive aspect.' },
  { id: 'COMMS_RESTORE', label: 'Restore comms', tone: 'info',
    what: 'Ends an injected comms loss.' },
];

let host = null;
let unsubs = [];
let topo = null;
let lastState = null;
let selectedId = null;
let view = 'table';              // 'table' | 'cards'
let listTabs = null;
let listHost = null;
let table = null;
let panel = null;
let kpiHost = null;
let kpiEls = new Map();
let historyState = { id: null, loading: false, rows: null, error: null };
const commandLog = [];           // newest first; what this browser sent and what came back

function pick(obj, keys, fallback = null) {
  if (!obj) return fallback;
  for (const k of keys) {
    const v = obj[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return fallback;
}

function trains() {
  return lastState && Array.isArray(lastState.trains) ? lastState.trains : [];
}

function trainById(id) {
  return trains().find((t) => String(pick(t, ['id'], '')) === String(id)) || null;
}

function sectionOf(t) {
  return pick(t, ['section', 'section_id', 'current_section'], null);
}

function sectionName(id) {
  const def = topo && topo.sections.get(String(id));
  return def ? def.name : null;
}

function stationLabel(id) {
  if (!id) return DASH;
  const st = topo && topo.stations.get(String(id));
  return st ? st.code + ' · ' + st.name : String(id);
}

// ------------------------------------------------------------------- columns
const COLUMNS = [
  { id: 'number', label: 'Train', width: 150,
    get: (t) => String(pick(t, ['number', 'id'], '')),
    render: (t) => el('span', {}, [
      el('span', { class: 'mono', text: String(pick(t, ['number', 'id'], DASH)) }),
      el('span', { class: 'faint', text: '  ' + String(pick(t, ['id'], '')) }),
    ]) },
  { id: 'type', label: 'Type', width: 110,
    get: (t) => pick(t, ['type'], null),
    render: (t) => (pick(t, ['type'], null) ? statusBadge('train_type', pick(t, ['type'], null)) : DASH) },
  { id: 'status', label: 'Status', width: 140,
    get: (t) => pick(t, ['status'], null),
    render: (t) => statusBadge('train_status', pick(t, ['status'], null)) },
  { id: 'section', label: 'Section', width: 180,
    get: (t) => sectionOf(t),
    render: (t) => {
      const id = sectionOf(t);
      if (!id) return DASH;
      const name = sectionName(id);
      return el('span', { class: 'mono', title: name || '', text: String(id) });
    } },
  { id: 'speed', label: 'Speed', align: 'right', width: 90,
    get: (t) => { const v = pick(t, ['speed_kmh', 'speed'], null); return v === null ? null : Number(v); },
    render: (t) => fmtSpeed(pick(t, ['speed_kmh', 'speed'], null)) },
  { id: 'direction', label: 'Direction', width: 104,
    get: (t) => pick(t, ['direction'], null),
    render: (t) => (pick(t, ['direction'], null) ? statusBadge('direction', pick(t, ['direction'], null)) : DASH) },
  { id: 'destination', label: 'Destination', width: 140,
    get: (t) => pick(t, ['destination'], null),
    render: (t) => stationLabel(pick(t, ['destination'], null)) },
  { id: 'next_stop', label: 'Next station', width: 140,
    get: (t) => pick(t, ['next_stop', 'next_station'], null),
    render: (t) => stationLabel(pick(t, ['next_stop', 'next_station'], null)) },
  { id: 'delay', label: 'Delay', align: 'right', width: 92,
    get: (t) => { const v = pick(t, ['delay_s', 'delay'], null); return v === null ? null : Number(v); },
    render: (t) => fmtDelay(pick(t, ['delay_s', 'delay'], null)) },
  { id: 'last_comms', label: 'Last comms', width: 118,
    get: (t) => pick(t, ['last_comms', 'last_contact'], null),
    render: (t) => {
      const v = pick(t, ['last_comms', 'last_contact'], null);
      return v ? el('span', { title: String(v), text: fmtTime(v) }) : DASH;
    } },
];

// --------------------------------------------------------------------- KPIs
const KPI_SPECS = [
  { id: 'total', label: 'Trains', icon: '▶', tone: () => 'info',
    value: (ts, k) => (missing(k.trains_total) ? ts.length : k.trains_total),
    hint: 'state.kpis.trains_total, falling back to the length of state.trains' },
  { id: 'moving', label: 'Moving', icon: '→', tone: () => 'active',
    value: (ts, k) => k.trains_moving, hint: 'state.kpis.trains_moving' },
  { id: 'stopped', label: 'Stopped', icon: '■', tone: () => 'neutral',
    value: (ts, k) => k.trains_stopped, hint: 'state.kpis.trains_stopped' },
  { id: 'delayed', label: 'Delayed', icon: '⏱', tone: (v) => (v > 0 ? 'warn' : 'ok'),
    value: (ts) => ts.filter((t) => String(pick(t, ['status'], '')) === 'DELAYED').length,
    hint: 'Counted from state.trains where status === DELAYED' },
  { id: 'commslost', label: 'Comms lost', icon: '⌁', tone: (v) => (v > 0 ? 'critical' : 'ok'),
    value: (ts) => ts.filter((t) => String(pick(t, ['status'], '')) === 'COMMUNICATION_LOST').length,
    hint: 'Counted from state.trains where status === COMMUNICATION_LOST' },
];

function renderKpis() {
  if (!kpiHost) return;
  const ts = trains();
  const k = (lastState && lastState.kpis) || {};
  for (const spec of KPI_SPECS) {
    let inst = kpiEls.get(spec.id);
    if (!inst) {
      inst = kpiCard({ label: spec.label, icon: spec.icon, hint: spec.hint });
      kpiEls.set(spec.id, inst);
      kpiHost.appendChild(inst.el);
    }
    const v = spec.value(ts, k);
    inst.update({
      value: missing(v) ? DASH : fmtNumber(v),
      tone: missing(v) ? 'unknown' : spec.tone(Number(v)),
      sub: missing(v) ? 'not reported' : '',
    });
  }
}

// ------------------------------------------------------------- the card view
function trainCardEl(t) {
  const id = String(pick(t, ['id'], ''));
  const secId = sectionOf(t);
  const node = el('button', {
    class: 'traincard' + (String(selectedId) === id ? ' is-selected' : ''),
    type: 'button',
    on: { click: () => select(id) },
  }, [
    el('div', { class: 'traincard__head' }, [
      el('span', { class: 'traincard__num mono', text: String(pick(t, ['number', id], id)) }),
      statusBadge('train_status', pick(t, ['status'], null)),
    ]),
    el('div', { class: 'traincard__row' }, [
      pick(t, ['type'], null) ? statusBadge('train_type', pick(t, ['type'], null)) : null,
      pick(t, ['direction'], null) ? statusBadge('direction', pick(t, ['direction'], null)) : null,
    ]),
    kvList([
      ['Section', secId ? el('span', { class: 'mono', text: String(secId) }) : DASH],
      ['Speed', fmtSpeed(pick(t, ['speed_kmh', 'speed'], null))],
      ['Next', stationLabel(pick(t, ['next_stop', 'next_station'], null))],
      ['Delay', fmtDelay(pick(t, ['delay_s', 'delay'], null))],
    ]),
  ]);
  return node;
}

function renderList() {
  if (!listHost) return;
  const ts = trains();
  if (view === 'table') {
    if (!table) {
      table = dataTable({
        columns: COLUMNS,
        rows: ts,
        rowKey: (t) => String(pick(t, ['id'], '')),
        searchPlaceholder: 'Search trains…',
        filters: [
          { id: 'status', label: 'Status', get: (t) => pick(t, ['status'], ''),
            options: ['RUNNING', 'STOPPED', 'APPROACHING', 'DWELLING', 'DELAYED',
              'EMERGENCY_STOP', 'COMMUNICATION_LOST']
              .map((v) => ({ value: v, label: enumInfo('train_status', v).label })) },
          { id: 'type', label: 'Type', get: (t) => pick(t, ['type'], ''),
            options: ['INTERCITY', 'REGIONAL', 'FREIGHT', 'MAINTENANCE']
              .map((v) => ({ value: v, label: enumInfo('train_type', v).label })) },
          { id: 'direction', label: 'Direction', get: (t) => pick(t, ['direction'], ''),
            options: [{ value: 'EAST', label: 'Eastbound' }, { value: 'WEST', label: 'Westbound' }] },
        ],
        sort: { col: 'number', dir: 'asc' },
        onRowClick: (t) => select(String(pick(t, ['id'], ''))),
        selectedKey: selectedId,
        emptyMessage: 'state.trains is empty — the engine reported no trains.',
      });
    } else {
      table.update(ts);
      table.setSelected(selectedId);
    }
    if (listHost.firstChild !== table.el) { clear(listHost); listHost.appendChild(table.el); }
  } else {
    clear(listHost);
    if (!ts.length) { listHost.appendChild(emptyState('state.trains is empty.')); return; }
    const grid = el('div', { class: 'traincards' });
    for (const t of ts) grid.appendChild(trainCardEl(t));
    listHost.appendChild(grid);
  }
}

// ------------------------------------------------------------------ commands
function logCommand(entry) {
  commandLog.unshift(entry);
  if (commandLog.length > 40) commandLog.pop();
}

function verdictBlock(v) {
  if (!v) return null;
  return kvList([
    ['Decision', statusBadge('decision', v.decision)],
    ['Invariant', v.invariant ? el('span', { class: 'mono', text: String(v.invariant) }) : DASH],
    ['Reasons', (v.reasons && v.reasons.length)
      ? el('ul', { class: 'reasons' }, v.reasons.map((r) => el('li', { text: String(r) })))
      : DASH],
    ['Checked', (v.checked && v.checked.length) ? v.checked.join(', ') : DASH],
    ['Request id', v.request_id ? el('span', { class: 'mono', text: String(v.request_id) }) : DASH],
    ['Engine time', fmtTime(v.ts)],
  ]);
}

async function sendCommand(trainId, cmd) {
  const t = trainById(trainId);
  const label = t ? String(pick(t, ['number', 'id'], trainId)) : trainId;
  const ok = await confirmDialog({
    title: cmd.label + '  —  ' + label,
    message: cmd.what,
    detail: 'POST /api/v1/trains/' + trainId + '/command\n'
          + JSON.stringify({ command: cmd.id }) + '\n'
          + 'X-OT-Role: ' + getRole() + '  (set by the OCC proxy)\n\n'
          + 'This drives the SIMULATION. It is not a railway control action, and the '
          + 'interlocking may refuse it — a refusal is the safety system working.',
    confirmLabel: 'Send ' + cmd.id,
    cancelLabel: 'Cancel',
    tone: cmd.tone,
    requireText: cmd.requireText,
  });
  if (!ok) return;

  const sentAt = lastState ? lastState.sim_time : null;
  try {
    const verdict = await api.trainCommand(trainId, cmd.id);
    logCommand({ trainId, cmd: cmd.id, http: 200, verdict, sentAt, at: Date.now() });
    const decision = verdict && verdict.decision ? verdict.decision : 'accepted';
    toast(label + ': ' + cmd.id + ' → ' + decision, {
      tone: 'ok',
      title: 'Command accepted',
      detail: verdict && verdict.reasons && verdict.reasons.length ? verdict.reasons.join('\n') : undefined,
    });
  } catch (err) {
    const info = err instanceof ApiError ? err : new ApiError(String(err), { status: 0 });
    logCommand({
      trainId, cmd: cmd.id, http: info.status, verdict: info.verdict,
      error: info.summary, sentAt, at: Date.now(),
    });
    if (info.status === 409) {
      // A refusal, not a fault. Say which invariant, and say that plainly.
      toast(
        'Refused by the interlocking'
          + (info.invariant ? ' (' + info.invariant + ')' : '')
          + (info.reasons.length ? ': ' + info.reasons[0] : ''),
        {
          tone: 'warn',
          title: 'Safety refusal — not an error',
          timeout: 12000,
          detail: info.reasons.join('\n')
            + (info.requestId ? '\n\nrequest_id ' + info.requestId : ''),
        },
      );
    } else if (info.status === 403) {
      toast('Role "' + getRole() + '" may not command trains (403). The attempt was '
          + 'audited (invariant I9).', { tone: 'danger', title: 'Not permitted' });
    } else {
      toast(info.summary, { tone: 'critical', title: 'Command failed', timeout: 0 });
    }
  }
  renderDetail();
}

function commandsBlock(trainId) {
  const wrap = el('div', { class: 'stack' });
  wrap.appendChild(el('p', { class: 'panel__note', text:
    'These controls drive the SIMULATION so a scenario can be staged. They are not a '
    + 'railway control interface, and nothing here can override an interlocking refusal.' }));
  wrap.appendChild(el('div', { class: 'row row--tight' },
    COMMANDS.map((cmd) => button({
      label: cmd.label, tone: cmd.tone, size: 'sm', title: cmd.what,
      onClick: () => sendCommand(trainId, cmd),
    }))));

  const mine = commandLog.filter((c) => String(c.trainId) === String(trainId));
  if (mine.length) {
    wrap.appendChild(el('h4', { text: 'Commands sent from this browser' }));
    for (const c of mine.slice(0, 6)) {
      const tone = c.http === 200 ? 'ok' : (c.http === 409 ? 'warn' : 'critical');
      wrap.appendChild(el('div', { class: 'cmdlog' }, [
        el('div', { class: 'row row--tight' }, [
          el('span', { class: 'mono', text: c.cmd }),
          statusBadge({
            label: c.http === 200 ? 'accepted (200)'
              : (c.http === 409 ? 'refused (409)' : 'failed (' + c.http + ')'),
            tone,
            icon: c.http === 200 ? '✓' : (c.http === 409 ? '⚿' : '✕'),
          }),
          el('span', { class: 'faint', text: fmtAgo(c.at) }),
        ]),
        c.verdict ? verdictBlock(c.verdict) : null,
        (!c.verdict && c.error) ? el('pre', { class: 'state__detail', text: c.error }) : null,
      ]));
    }
  }
  return wrap;
}

// ------------------------------------------------------------------- history
const HISTORY_COLUMNS = [
  { id: 'ts', label: 'Sim time', width: 150,
    get: (r) => pick(r, ['ts', 'sim_time', 'time'], null),
    render: (r) => fmtDateTime(pick(r, ['ts', 'sim_time', 'time'], null)) },
  { id: 'event', label: 'Event', width: 180,
    get: (r) => pick(r, ['event', 'type', 'kind'], null),
    render: (r) => el('span', { class: 'mono', text: String(pick(r, ['event', 'type', 'kind'], DASH)) }) },
  { id: 'section', label: 'Section', width: 140,
    get: (r) => pick(r, ['section', 'section_id'], null),
    render: (r) => el('span', { class: 'mono', text: String(pick(r, ['section', 'section_id'], DASH)) }) },
  { id: 'status', label: 'Status', width: 140,
    get: (r) => pick(r, ['status'], null),
    render: (r) => (pick(r, ['status'], null) ? statusBadge('train_status', pick(r, ['status'], null)) : DASH) },
  { id: 'speed', label: 'Speed', align: 'right', width: 90,
    get: (r) => { const v = pick(r, ['speed_kmh', 'speed'], null); return v === null ? null : Number(v); },
    render: (r) => fmtSpeed(pick(r, ['speed_kmh', 'speed'], null)) },
  { id: 'offset', label: 'Offset', align: 'right', width: 90,
    get: (r) => { const v = pick(r, ['offset_m', 'position_m'], null); return v === null ? null : Number(v); },
    render: (r) => fmtDistance(pick(r, ['offset_m', 'position_m'], null)) },
  { id: 'detail', label: 'Detail',
    get: (r) => pick(r, ['detail', 'message', 'note', 'reason'], null) },
];

function historyRows(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload) return [];
  for (const k of ['history', 'entries', 'items', 'movements', 'events']) {
    if (Array.isArray(payload[k])) return payload[k];
  }
  return [];
}

async function loadHistory(id) {
  historyState = { id, loading: true, rows: null, error: null };
  renderDetail();
  try {
    const payload = await api.trainHistory(id, { limit: 200 });
    historyState = { id, loading: false, rows: historyRows(payload), error: null };
  } catch (err) {
    historyState = { id, loading: false, rows: null, error: err };
  }
  renderDetail();
}

function historyBlock(id) {
  if (historyState.id !== id) {
    return el('div', {}, button({
      label: 'Load movement history', tone: 'info',
      onClick: () => loadHistory(id),
    }));
  }
  if (historyState.loading) return loadingState('GET /api/v1/trains/' + id + '/history…');
  if (historyState.error) {
    return errorState(historyState.error, {
      title: 'Movement history unavailable',
      hint: 'The timeline is the engine’s own log. Nothing is reconstructed from the '
          + 'ticks this browser happened to see.',
      onRetry: () => loadHistory(id),
    });
  }
  const rows = historyState.rows || [];
  if (!rows.length) {
    return emptyState('The engine returned no history entries for this train.',
      { hint: 'GET /api/v1/trains/' + id + '/history answered with an empty list.' });
  }

  // The timeline: one line per entry, newest first, from the same rows as the table.
  const timeline = el('ol', { class: 'timeline' });
  for (const r of rows.slice(0, 60)) {
    const ev = String(pick(r, ['event', 'type', 'kind'], 'entry'));
    timeline.appendChild(el('li', { class: 'timeline__item' }, [
      el('span', { class: 'timeline__time mono', text: fmtTime(pick(r, ['ts', 'sim_time', 'time'], null)) }),
      el('span', { class: 'timeline__dot', 'aria-hidden': 'true' }),
      el('span', { class: 'timeline__body' }, [
        el('span', { class: 'mono', text: ev }),
        ' ',
        pick(r, ['section', 'section_id'], null)
          ? el('span', { class: 'faint', text: 'on ' + pick(r, ['section', 'section_id'], '') }) : null,
        ' ',
        pick(r, ['status'], null) ? statusBadge('train_status', pick(r, ['status'], null)) : null,
        pick(r, ['detail', 'message'], null)
          ? el('span', { class: 'timeline__detail', text: ' ' + pick(r, ['detail', 'message'], '') }) : null,
      ]),
    ]));
  }

  const histTable = dataTable({
    columns: HISTORY_COLUMNS,
    rows,
    rowKey: (r, i) => String(pick(r, ['id'], '')) || JSON.stringify(r),
    searchPlaceholder: 'Search history…',
    dense: true,
    maxHeight: 280,
  });

  const inner = tabs({
    tabs: [
      { id: 'timeline', label: 'Movement timeline', badge: String(rows.length) },
      { id: 'telemetry', label: 'Telemetry entries' },
    ],
    active: 'timeline',
    onChange: (which) => {
      clear(body);
      body.appendChild(which === 'timeline' ? timeline : histTable.el);
    },
  });
  const body = el('div', {}, timeline);
  return el('div', { class: 'stack' }, [inner.el, body]);
}

// -------------------------------------------------------------------- detail
function renderDetail() {
  if (!panel) return;
  if (!selectedId) { panel.update(null); setSubCrumb(null); return; }
  const t = trainById(selectedId);
  const def = topo && topo.trains.get(String(selectedId));
  setSubCrumb(t ? String(pick(t, ['number', 'id'], selectedId)) : String(selectedId));

  if (!t) {
    panel.update({
      title: String(selectedId),
      subtitle: 'not in the current snapshot',
      sections: [{
        body: emptyState('state.trains has no entry with this id right now.', {
          hint: 'It may have been removed by a scenario reset. Nothing is shown from a '
              + 'previous tick.',
        }),
      }, { title: 'Movement history', body: historyBlock(selectedId) }],
    });
    return;
  }

  const secId = sectionOf(t);
  const sec = secId ? topo.sections.get(String(secId)) : null;
  const offset = pick(t, ['offset_m', 'position_m'], null);

  panel.update({
    title: String(pick(t, ['number', 'id'], selectedId)),
    subtitle: String(pick(t, ['id'], '')) + (def ? '  ·  ' + def.type : ''),
    badges: [
      statusBadge('train_status', pick(t, ['status'], null)),
      pick(t, ['direction'], null) ? statusBadge('direction', pick(t, ['direction'], null)) : null,
      pick(t, ['type'], null) ? statusBadge('train_type', pick(t, ['type'], null)) : null,
    ].filter(Boolean),
    sections: [
      {
        title: 'Identity',
        rows: [
          ['Train id', el('span', { class: 'mono', text: String(pick(t, ['id'], DASH)) })],
          ['Number', String(pick(t, ['number'], DASH))],
          ['Type', pick(t, ['type'], null) ? statusBadge('train_type', pick(t, ['type'], null)) : DASH],
          ['Max speed', fmtSpeed(def ? def.max_speed_kmh : pick(t, ['max_speed_kmh'], null))],
        ],
      },
      {
        title: 'Location and movement',
        rows: [
          ['Section', sec
            ? el('span', { class: 'mono', text: secId + ' · ' + sec.name })
            : (secId ? el('span', { class: 'mono', text: String(secId) }) : DASH)],
          ['Offset in section', offset === null
            ? el('span', { class: 'faint', text: DASH + '  not reported by the engine' })
            : fmtDistance(offset) + (sec ? ' of ' + fmtDistance(sec.length_m) : '')],
          ['Speed', fmtSpeed(pick(t, ['speed_kmh', 'speed'], null))],
          ['Direction', pick(t, ['direction'], null) ? statusBadge('direction', pick(t, ['direction'], null)) : DASH],
          ['Route', pick(t, ['route', 'route_id'], null)
            ? el('span', { class: 'mono', text: String(pick(t, ['route', 'route_id'], '')) }) : DASH],
          ['Destination', stationLabel(pick(t, ['destination'], null))],
          ['Next station', stationLabel(pick(t, ['next_stop', 'next_station'], null))],
          ['Delay', fmtDelay(pick(t, ['delay_s', 'delay'], null))],
          ['Status', statusBadge('train_status', pick(t, ['status'], null))],
          ['Last comms', pick(t, ['last_comms', 'last_contact'], null)
            ? el('span', { title: String(pick(t, ['last_comms', 'last_contact'], '')) },
              fmtTime(pick(t, ['last_comms', 'last_contact'], null)))
            : DASH],
        ],
      },
      {
        title: 'Simulation commands',
        body: commandsBlock(String(selectedId)),
      },
      {
        title: 'Movement history and telemetry',
        body: historyBlock(String(selectedId)),
      },
    ],
    actions: [
      { label: 'Show on the map', tone: 'info',
        onClick: () => navigate('network', { select: 'train:' + selectedId }) },
      secId ? { label: 'Open its section', tone: 'neutral',
        onClick: () => navigate('network', { select: 'section:' + secId }) } : null,
    ].filter(Boolean),
  });
}

function select(id) {
  selectedId = id || null;
  if (table) table.setSelected(selectedId);
  if (view === 'cards') renderList();
  renderDetail();
}

// -------------------------------------------------------------------- update
function onState(state) {
  lastState = state;
  renderKpis();
  renderList();
  renderDetail();
}

registerPage('trains', {
  title: 'Trains',
  async mount(hostEl, ctx) {
    host = hostEl;
    lastState = getState();
    selectedId = (ctx && ctx.params && ctx.params.id) || null;

    clear(host);
    host.appendChild(el('div', { class: 'page-head' }, [
      el('h2', { text: 'Trains' }),
      el('p', { text:
        'Live train state from GET /api/v1/state, movement history from '
        + '/api/v1/trains/{id}/history. The command buttons drive the simulation, are '
        + 'confirmed before they are sent, and show the interlocking’s verdict '
        + 'verbatim — including a refusal.' }),
    ]));

    kpiHost = el('div', { class: 'grid grid--kpis' });
    listHost = el('div');
    listTabs = tabs({
      tabs: [{ id: 'table', label: 'Table' }, { id: 'cards', label: 'Cards' }],
      active: view,
      onChange: (id) => { view = id; renderList(); },
    });
    panel = detailPanel({
      title: 'Train details',
      onClose: () => select(null),
      empty: emptyState('Pick a train from the list.', {
        hint: 'Its identity, location, telemetry history and the simulation commands '
            + 'appear here.',
      }),
    });

    const listCard = card({
      title: 'All trains',
      actions: [listTabs.el],
      body: listHost,
    });

    host.appendChild(kpiHost);
    host.appendChild(el('div', { class: 'grid grid--split', style: { marginTop: 'var(--gap)' } }, [
      listCard.el,
      panel.el,
    ]));

    try {
      topo = await topologyIndex();
    } catch (err) {
      host.insertBefore(errorState(err, {
        title: 'Topology unavailable — names and lengths will be missing',
        hint: 'The live state still renders; only the topology-derived labels (section '
            + 'names, station names, max speed) cannot be filled in.',
        onRetry: () => topologyIndex({ force: true }).then((t) => { topo = t; onState(lastState || {}); }),
      }), host.firstChild);
      topo = topo || { sections: new Map(), stations: new Map(), trains: new Map() };
    }

    unsubs.push(subscribe('state', onState));
    const snap = getState();
    if (snap) onState(snap);
    else {
      listHost.appendChild(loadingState('Waiting for the first state from the SEC…'));
      refreshState().catch((err) => {
        clear(listHost);
        listHost.appendChild(errorState(err, {
          title: 'No live state from the SEC',
          onRetry: () => refreshState().catch(() => {}),
        }));
      });
    }
  },
  unmount() {
    unsubs.forEach((fn) => { try { fn(); } catch (e) { /* gone */ } });
    unsubs = [];
    if (panel) { panel.destroy(); panel = null; }
    table = null;
    kpiEls = new Map();
    historyState = { id: null, loading: false, rows: null, error: null };
    setSubCrumb(null);
    host = null;
  },
});
