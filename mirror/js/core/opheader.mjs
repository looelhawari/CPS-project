// infra/railway/occ/js/core/opheader.js (owner: WS3) — the global operational header.
//
// WHY ONE MODULE FOR TWO PLACES: the shell's top bar and the Overview page must never
// disagree about the operating mode or the sim clock. Both render from this module, so
// there is one definition of each field and one decision about what to show when the
// API does not supply it.
//
// WHAT IS HONEST HERE, FIELD BY FIELD (contract §9):
//  * Local time       — the BROWSER clock, labelled "Local". It is the only value on the
//                       whole UI that does not come from the API, and it says so.
//  * Sim date / time  — state.sim_time, rendered in UTC exactly as the payload carries it.
//  * Sim status       — state.paused + state.tick + state.speed.
//  * Operating mode   — state.mode, through the frozen OperatingMode enum.
//  * Comms            — the live SSE connection status from bus.js. Not a guess: it is
//                       the state of the socket this page is holding open.
//  * Last sync        — when the last SSE event actually arrived.
//  * Operator / role  — the role is the one the OCC proxy sends as X-OT-Role. There is no
//                       identity service in the SEC, so the operator NAME is shown as
//                       "not supplied by the API" unless the API starts supplying one.
//                       The header says plainly that the role is an app-layer control and
//                       that the gateway is the real boundary (contract §6).
//  * Remote maintenance session — shown only if the API reports one. No field, no claim.
//
// EXPORTS
//   createOpHeader({mode: 'compact'|'full', onRetry?}) ->
//     {el, update(state, status), destroy()}
//     'compact' renders the shell top bar chips; 'full' renders the Overview header card.
//   FIELD_NOTES -> the per-field provenance strings, reused in tooltips

import { el, statusBadge, kvList, card } from './ui.mjs';
import {
  fmtClock, fmtDate, fmtTime, fmtAgo, fmtNumber, enumInfo, DASH, missing,
} from './fmt.mjs';
import { getRole } from './api.mjs';

export const FIELD_NOTES = {
  local: 'Your browser clock. The only value in the OCC that does not come from the API.',
  sim: 'state.sim_time from GET /api/v1/state, rendered in UTC exactly as sent.',
  tick: 'state.tick — the engine advances TICK_MS = 500 of simulated time per tick.',
  mode: 'state.mode, one of the frozen OperatingMode values.',
  comms: 'The live Server-Sent Events connection from this browser to the OCC proxy.',
  sync: 'When the last SSE event arrived. If this stops moving, the numbers are stale.',
  role: 'The app-layer role the OCC proxy sends to the SEC as X-OT-Role. '
      + 'It demonstrates least privilege inside the OT app; it is NOT the security '
      + 'boundary — PermitOpen, nftables and SSH certificates on the gateway are.',
  operator: 'The SEC has no identity service, so no operator name is available unless '
          + 'the API supplies one.',
  maint: 'Shown only when the API reports a remote maintenance session.',
};

const COMMS_TONE = {
  CONNECTED: 'ok', CONNECTING: 'warn', RECONNECTING: 'warn',
  DISCONNECTED: 'critical', IDLE: 'neutral',
};

function pick(obj, keys) {
  if (!obj) return null;
  for (const k of keys) {
    const v = obj[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return null;
}

/** The remote-maintenance session, if and only if the API reports one. */
function maintenanceOf(state) {
  const raw = pick(state, [
    'remote_maintenance', 'maintenance_session', 'remote_session', 'active_maintenance',
  ]);
  if (!raw) return null;
  if (typeof raw === 'string') return { label: raw };
  if (Array.isArray(raw)) return raw.length ? { label: String(raw.length) + ' active', detail: raw } : null;
  const who = pick(raw, ['user', 'by', 'principal', 'operator']);
  const since = pick(raw, ['since', 'started', 'start_ts', 'ts']);
  const active = raw.active === undefined ? true : !!raw.active;
  if (!active) return null;
  return {
    label: (who || 'session') + (since ? ' since ' + fmtTime(since) : ''),
    detail: raw,
  };
}

function chip(label, valueNode, note, wide) {
  return el('div', { class: 'chip' + (wide ? ' chip--wide' : ''), title: note || undefined }, [
    el('span', { class: 'chip__label', text: label }),
    el('span', { class: 'chip__value' }, valueNode),
  ]);
}

export function createOpHeader(cfg = {}) {
  const mode = cfg.mode === 'full' ? 'full' : 'compact';

  // Every field is a node we mutate in place, so a 2 Hz tick never rebuilds the header.
  const nodes = {
    local: el('span', { text: fmtClock() }),
    sim: el('span', { text: DASH }),
    simDate: el('span', { text: DASH }),
    simStatus: el('span'),
    tick: el('span', { text: DASH }),
    mode: el('span'),
    comms: el('span'),
    sync: el('span', { text: DASH }),
    role: el('span'),
    operator: el('span', { text: DASH }),
    maint: el('span'),
    network: el('span', { text: 'Railway OCC' }),
  };

  function setBadge(slot, badge) {
    slot.textContent = '';
    slot.appendChild(badge);
  }

  let root;
  if (mode === 'compact') {
    root = el('div', { class: 'topbar__status' }, [
      chip('Sim time', [nodes.sim], FIELD_NOTES.sim),
      chip('Mode', [nodes.mode], FIELD_NOTES.mode),
      chip('Sim', [nodes.simStatus], FIELD_NOTES.tick),
      chip('Comms', [nodes.comms], FIELD_NOTES.comms),
      chip('Last sync', [nodes.sync], FIELD_NOTES.sync),
      chip('Role', [nodes.role], FIELD_NOTES.role),
      chip('Local', [nodes.local], FIELD_NOTES.local),
    ]);
  } else {
    const built = card({
      title: 'Operational status',
      subtitle: 'Every field below is read from GET /api/v1/state or from the live event '
              + 'stream, except the local clock, which is your browser.',
      body: el('div', { class: 'ophdr' }, [
        el('div', { class: 'ophdr__title' }, [
          el('h2', {}, nodes.network),
          el('p', { class: 'muted', text: 'Operations Control Centre — simulated regional railway' }),
        ]),
        kvList([
          ['Local time', nodes.local, FIELD_NOTES.local],
          ['Simulated date', nodes.simDate, FIELD_NOTES.sim],
          ['Simulated time', nodes.sim, FIELD_NOTES.sim],
          ['Simulation status', nodes.simStatus, FIELD_NOTES.tick],
          ['Engine tick', nodes.tick, FIELD_NOTES.tick],
          ['Operating mode', nodes.mode, FIELD_NOTES.mode],
          ['Comms status', nodes.comms, FIELD_NOTES.comms],
          ['Last sync', nodes.sync, FIELD_NOTES.sync],
          ['Logged-in operator', nodes.operator, FIELD_NOTES.operator],
          ['Role (X-OT-Role)', nodes.role, FIELD_NOTES.role],
          ['Remote maintenance session', nodes.maint, FIELD_NOTES.maint],
        ], { className: 'kv--ophdr' }),
        el('p', { class: 'ophdr__note muted', text:
          'The role above is an application-layer control inside the OT app. It is not '
          + 'the security boundary: SSH certificates, TOTP, per-user PermitOpen and the '
          + 'nftables firewalls on the gateway are.' }),
      ]),
    });
    root = built.el;
  }

  let tickTimer = setInterval(() => { nodes.local.textContent = fmtClock(); }, 1000);

  function update(state, status) {
    nodes.local.textContent = fmtClock();

    if (state) {
      nodes.sim.textContent = fmtTime(state.sim_time);
      nodes.simDate.textContent = fmtDate(state.sim_time);
      nodes.tick.textContent = missing(state.tick)
        ? DASH
        : fmtNumber(state.tick) + (missing(state.speed) ? '' : '  ×' + state.speed);
      const paused = state.paused === true;
      setBadge(nodes.simStatus, statusBadge({
        label: paused ? 'Paused' : 'Running',
        tone: paused ? 'warn' : 'ok',
        icon: paused ? '⏸' : '▶',
        title: FIELD_NOTES.tick,
        size: mode === 'compact' ? 'sm' : undefined,
      }));
      const m = enumInfo('mode', state.mode);
      setBadge(nodes.mode, statusBadge({
        label: m.label, tone: m.tone, icon: m.icon,
        title: FIELD_NOTES.mode, size: mode === 'compact' ? 'sm' : undefined,
      }));

      const op = pick(state, ['operator', 'logged_in_operator', 'user']);
      nodes.operator.textContent = op ? String(op) : DASH + '  not supplied by the API';

      const maint = maintenanceOf(state);
      setBadge(nodes.maint, statusBadge({
        label: maint ? maint.label : 'None reported by the API',
        tone: maint ? 'warn' : 'neutral',
        icon: maint ? '⚙' : '○',
        title: FIELD_NOTES.maint,
      }));
    } else {
      nodes.sim.textContent = DASH;
      nodes.simDate.textContent = DASH;
      nodes.tick.textContent = DASH;
      setBadge(nodes.simStatus, statusBadge({ label: 'No state yet', tone: 'unknown', icon: '?' }));
      setBadge(nodes.mode, statusBadge({ label: 'No state yet', tone: 'unknown', icon: '?' }));
      setBadge(nodes.maint, statusBadge({ label: 'No state yet', tone: 'unknown', icon: '?' }));
    }

    if (status) {
      const info = enumInfo('comms', status.state);
      setBadge(nodes.comms, statusBadge({
        label: info.label
          + (status.state === 'RECONNECTING' && status.attempts ? ' (' + status.attempts + ')' : ''),
        tone: COMMS_TONE[status.state] || 'unknown',
        icon: info.icon,
        title: status.lastError ? status.lastError : FIELD_NOTES.comms,
        size: mode === 'compact' ? 'sm' : undefined,
      }));
      nodes.sync.textContent = status.lastEventAt ? fmtAgo(status.lastEventAt) : 'never';
      nodes.sync.className = status.lastEventAt ? '' : 'faint';
    }

    const role = getRole();
    setBadge(nodes.role, statusBadge({
      label: role,
      tone: role === 'engineer' ? 'info' : (role === 'viewer' ? 'neutral' : 'ok'),
      icon: '⚿',
      title: FIELD_NOTES.role,
      size: mode === 'compact' ? 'sm' : undefined,
    }));
  }

  function setNetworkName(name) {
    if (name) nodes.network.textContent = name;
  }

  update(null, null);

  return {
    el: root,
    update,
    setNetworkName,
    destroy() { if (tickTimer) clearInterval(tickTimer); tickTimer = null; root.remove(); },
  };
}

export default createOpHeader;
