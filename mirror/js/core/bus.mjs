// infra/railway/occ/js/core/bus.js (owner: WS3) — ONE SSE connection, shared by all 11 pages.
//
// WHY ONE CONNECTION: the SEC is a single-threaded stdlib http.server in an OT zone
// (contract §3). Eleven pages each opening their own EventSource would be eleven open
// sockets against it, and browsers cap ~6 per origin — the 7th page would silently
// never update. So the bus is a module-level singleton: pages subscribe and unsubscribe,
// the socket is opened once on first subscribe and kept for the session.
//
// WHY A SNAPSHOT: `event: state` arrives every tick (500 ms). A page mounted between
// ticks must not show an empty screen, so the bus keeps the latest state and replays it
// to a new subscriber immediately. That replay is live API data, never a seed value —
// before the first event getState() is null and pages must show loadingState().
//
// WHY BACKOFF: comms loss is a scenario in this lab (invariant I8), so a dropped stream
// is expected, not exceptional. Reconnect is exponential with a cap and jitter, and the
// connection status is itself an observable event so the header can show "Disconnected"
// with a text label instead of the UI quietly freezing on stale numbers.
//
// EXPORTS
//   subscribe(kind, fn)        -> unsubscribe()   kind: 'state'|'alarm'|'safety'|'event'
//                                                 |'status'|'*' . 'state'/'status' replay
//                                                 the current value immediately if known.
//   start()                    -> open the stream now (subscribe does this for you)
//   stop()                     -> close and stay closed (no auto-reconnect)
//   getState()                 -> latest `event: state` payload, or null before the first
//   getStatus()                -> {state, since, attempts, lastEventAt, lastError, url}
//                                 state: CONNECTING|CONNECTED|RECONNECTING|DISCONNECTED|IDLE
//   getStaleSeconds()          -> seconds since the last event, or null
//   isStale(limit=5)           -> true when nothing has arrived for `limit` seconds
//   recentAlarms() / recentSafety()  -> bounded client-side ring of pushed events
//   refreshState()             -> one-shot GET /state, pushed through the bus (used on
//                                 first paint and after a manual retry)
//   bus                        -> a named object with the same functions PLUS a live
//                                 `bus.state` getter (the latest snapshot or null) and
//                                 `bus.unsubscribe(kind, fn)`. WS4's pages use this form.

import { streamUrl, api } from './api.mjs';

const RING = 200;            // client-side cap; the authoritative log lives in the SEC
const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000, 30000];

const subs = new Map();      // kind -> Set<fn>
let source = null;
let stopped = false;
let attempts = 0;
let retryTimer = null;

let latestState = null;
let lastEventAt = null;
const alarmRing = [];
const safetyRing = [];

let status = { state: 'IDLE', since: Date.now(), attempts: 0, lastEventAt: null, lastError: null, url: null };

function emit(kind, payload) {
  const set = subs.get(kind);
  if (set) {
    for (const fn of Array.from(set)) {
      try { fn(payload, kind); } catch (err) {
        console.error('[bus] subscriber for "' + kind + '" threw:', err);
      }
    }
  }
  if (kind !== '*') {
    const all = subs.get('*');
    if (all) {
      for (const fn of Array.from(all)) {
        try { fn(payload, kind); } catch (err) {
          console.error('[bus] wildcard subscriber threw:', err);
        }
      }
    }
  }
}

function setStatus(next, extra = {}) {
  if (status.state === next && !extra.force && extra.lastError === undefined) {
    status = { ...status, attempts, lastEventAt };
    emit('status', { ...status });
    return;
  }
  status = {
    state: next,
    since: Date.now(),
    attempts,
    lastEventAt,
    lastError: extra.lastError !== undefined ? extra.lastError : status.lastError,
    url: extra.url !== undefined ? extra.url : status.url,
  };
  emit('status', { ...status });
}

function push(kind, data) {
  lastEventAt = Date.now();
  if (kind === 'state') latestState = data;
  if (kind === 'alarm') { alarmRing.unshift(data); if (alarmRing.length > RING) alarmRing.pop(); }
  if (kind === 'safety') { safetyRing.unshift(data); if (safetyRing.length > RING) safetyRing.pop(); }
  if (status.state !== 'CONNECTED') { attempts = 0; setStatus('CONNECTED', { force: true, lastError: null }); }
  else { status = { ...status, lastEventAt }; }
  emit(kind, data);
}

function parse(ev) {
  if (!ev || typeof ev.data !== 'string' || ev.data === '') return null;
  try { return JSON.parse(ev.data); } catch (err) {
    console.warn('[bus] non-JSON payload on an SSE event, ignored:', ev.data.slice(0, 200));
    return null;
  }
}

function attach(es) {
  // The SEC sends named events (contract §6): state / alarm / safety. `message` is
  // handled too so an unnamed event is not lost.
  for (const kind of ['state', 'alarm', 'safety', 'event']) {
    es.addEventListener(kind, (ev) => {
      const data = parse(ev);
      if (data !== null) push(kind, data);
    });
  }
  es.addEventListener('message', (ev) => {
    const data = parse(ev);
    if (data === null) return;
    // Infer the kind when the server did not name the event.
    if (data.kpis || data.sections || data.tick !== undefined) push('state', data);
    else if (data.severity || data.category) push('alarm', data);
    else if (data.decision || data.invariant) push('safety', data);
    else push('event', data);
  });
  es.onopen = () => { attempts = 0; setStatus('CONNECTED', { force: true, lastError: null }); };
  es.onerror = () => {
    // EventSource reconnects on its own, but silently and with no backoff control,
    // so we take the socket over and schedule the retry ourselves.
    if (stopped) return;
    const wasConnected = status.state === 'CONNECTED';
    try { es.close(); } catch (e) { /* already closed */ }
    if (source === es) source = null;
    setStatus(wasConnected ? 'RECONNECTING' : 'DISCONNECTED', {
      force: true,
      lastError: 'the SSE stream dropped (SEC unreachable, or the OCC proxy closed it)',
    });
    scheduleRetry();
  };
}

function scheduleRetry() {
  if (stopped || retryTimer) return;
  const base = BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length - 1)];
  const wait = Math.round(base * (0.8 + Math.random() * 0.4));   // jitter: no thundering herd
  attempts += 1;
  console.warn('[bus] reconnecting to the state stream in ' + wait + ' ms (attempt ' + attempts + ')');
  retryTimer = setTimeout(() => { retryTimer = null; open(); }, wait);
}

function open() {
  if (stopped || source) return;
  const url = streamUrl();
  setStatus(attempts > 0 ? 'RECONNECTING' : 'CONNECTING', { force: true, url });
  try {
    source = new EventSource(url, { withCredentials: false });
  } catch (err) {
    setStatus('DISCONNECTED', { force: true, lastError: String(err) });
    scheduleRetry();
    return;
  }
  attach(source);
  // Pull one snapshot immediately so the first paint does not wait a tick, and so a
  // stream that never opens still produces a visible, real error.
  refreshState().catch(() => { /* reported through status */ });
}

export function start() {
  stopped = false;
  if (!source) open();
}

export function stop() {
  stopped = true;
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  if (source) { try { source.close(); } catch (e) { /* ignore */ } source = null; }
  setStatus('IDLE', { force: true });
}

export function subscribe(kind, fn) {
  if (typeof fn !== 'function') throw new TypeError('bus.subscribe(kind, fn): fn must be a function');
  if (!subs.has(kind)) subs.set(kind, new Set());
  subs.get(kind).add(fn);
  start();
  // Replay what we already know, so a page mounted mid-tick paints at once.
  if (kind === 'state' && latestState) { try { fn(latestState, 'state'); } catch (e) { console.error(e); } }
  if (kind === 'status') { try { fn({ ...status }, 'status'); } catch (e) { console.error(e); } }
  return function unsubscribe() {
    const set = subs.get(kind);
    if (set) { set.delete(fn); if (set.size === 0) subs.delete(kind); }
  };
}

export function getState() { return latestState; }
export function getStatus() { return { ...status, attempts, lastEventAt }; }

export function getStaleSeconds() {
  if (!lastEventAt) return null;
  return (Date.now() - lastEventAt) / 1000;
}

export function isStale(limitSeconds = 5) {
  const s = getStaleSeconds();
  return s === null ? true : s > limitSeconds;
}

export function recentAlarms() { return alarmRing.slice(); }
export function recentSafety() { return safetyRing.slice(); }

/** One-shot GET /api/v1/state, pushed through the bus so every page updates. */
export async function refreshState() {
  try {
    const snap = await api.state();
    push('state', snap);
    return snap;
  } catch (err) {
    setStatus(source ? status.state : 'DISCONNECTED', {
      force: true,
      lastError: err && err.summary ? err.summary : String(err),
    });
    throw err;
  }
}

export function unsubscribe(kind, fn) {
  const set = subs.get(kind);
  if (set) { set.delete(fn); if (set.size === 0) subs.delete(kind); }
}

// `bus.state` is a getter, not a copied field: a page that holds a reference to `bus`
// always reads the current snapshot instead of one frozen at import time.
export const bus = {
  subscribe,
  unsubscribe,
  start,
  stop,
  getState,
  getStatus,
  getStaleSeconds,
  isStale,
  recentAlarms,
  recentSafety,
  refreshState,
  get state() { return latestState; },
  get status() { return { ...status, attempts, lastEventAt }; },
};

export default bus;
