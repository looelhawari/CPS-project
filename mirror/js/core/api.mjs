// infra/railway/occ/js/core/api.js (owner: WS3) — the only place the OCC talks to the SEC.
//
// WHY: contract §9 — every number on screen must come from /api/v1/*. Centralising
// fetch here means there is exactly one place that could fake data, and it does not.
// It also makes the error contract (§6) a first-class object rather than ad-hoc
// per-page handling: a 409 is a SUCCESSFUL safety refusal whose body IS the verdict,
// so ApiError carries the verdict and the invariant ID straight to the UI, which is
// what lets a page say "refused by I3: section T_VIA is OCCUPIED by TR1002" instead
// of "request failed".
//
// Role: the page may be opened as /?role=engineer. The OCC proxy sets an ot_role
// cookie from that, but we ALSO append role= to each API call so the UI works with
// cookies blocked. It is an application-layer role for the simulation only — the real
// control is PermitOpen + nftables + certificates on the gateway (contract §6).
//
// EXPORTS
//   API_BASE                                  -> "/api/v1"
//   class ApiError extends Error              -> .status .body .verdict .invariant
//                                                .reasons[] .requestId .path .method .isVerdict
//   setRole(role) / getRole()                 -> app-layer role sent as ?role=
//   apiGet(path, params?, opts?)              -> parsed JSON, throws ApiError
//   apiPost(path, body?, opts?)               -> parsed JSON, throws ApiError
//   get(path, params?, opts?) / post(path, body?, opts?)
//                                             -> the same two functions under the short
//                                                names WS4's pages import. `path` may be
//                                                a full "/api/v1/alarms?status=CLEARED".
//   occHealth()                               -> the OCC server's own /occ-health
//   api.<name>(...)                           -> one method per contract §6 endpoint
//   streamUrl()                               -> the SSE URL bus.js connects to
//   isVerdictRefusal(err)                     -> true for a 409 carrying a verdict

import { missing } from './fmt.mjs';

export const API_BASE = '/api/v1';

const VALID_ROLES = ['operator', 'engineer', 'viewer'];

function roleFromLocation() {
  try {
    const q = new URLSearchParams(window.location.search).get('role');
    if (q && VALID_ROLES.includes(q.toLowerCase())) return q.toLowerCase();
    const m = document.cookie.match(/(?:^|;\s*)ot_role=([^;]+)/);
    if (m && VALID_ROLES.includes(decodeURIComponent(m[1]).toLowerCase())) {
      return decodeURIComponent(m[1]).toLowerCase();
    }
  } catch (e) { /* non-browser context */ }
  return 'operator';
}

let currentRole = roleFromLocation();

export function setRole(role) {
  if (VALID_ROLES.includes(String(role).toLowerCase())) {
    currentRole = String(role).toLowerCase();
  }
  return currentRole;
}

export function getRole() { return currentRole; }

export class ApiError extends Error {
  constructor(message, info = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = info.status == null ? 0 : info.status;
    this.body = info.body === undefined ? null : info.body;
    this.path = info.path || '';
    this.method = info.method || 'GET';
    const b = this.body && typeof this.body === 'object' ? this.body : null;
    // A 409 body IS the verdict object (contract §5/§6).
    this.isVerdict = !!(b && typeof b.decision === 'string');
    this.verdict = this.isVerdict ? b : null;
    this.invariant = b && b.invariant ? b.invariant : null;
    this.reasons = b && Array.isArray(b.reasons) ? b.reasons : [];
    this.requestId = b && (b.request_id || b.requestId) || null;
  }

  /** One line fit for a toast. Never invents a cause it was not given. */
  get summary() {
    if (this.isVerdict) {
      const head = this.invariant
        ? this.verdict.decision + ' (' + this.invariant + ')'
        : this.verdict.decision;
      return this.reasons.length ? head + ': ' + this.reasons[0] : head;
    }
    switch (this.status) {
      case 0:   return 'No answer from the OCC server: ' + this.message;
      case 400: return 'Malformed request (400): ' + this.detailText;
      case 403: return 'Role "' + getRole() + '" is not permitted (403). The attempt was audited.';
      case 404: return 'Not found (404): ' + this.path;
      case 422: return 'Invalid value (422): ' + this.detailText;
      case 502: return 'The SEC is not answering through the OCC proxy (502).';
      default:  return 'HTTP ' + this.status + ': ' + this.detailText;
    }
  }

  get detailText() {
    const b = this.body;
    if (!b) return this.message;
    if (typeof b === 'string') return b.slice(0, 400);
    return b.detail || b.error || b.message || JSON.stringify(b).slice(0, 400);
  }
}

export function isVerdictRefusal(err) {
  return err instanceof ApiError && err.status === 409 && err.isVerdict;
}

// Paths come in three shapes and all three must work, because two workstreams call
// this file: a bare name ('state'), a contract path relative to the API base
// ('/state', used by the api.* helpers below) and a full path that already carries the
// base ('/api/v1/alarms?status=CLEARED', which is how WS4's pages call get/post).
// /occ-health and /healthz are server-level paths and are never rebased.
const ABSOLUTE_PATHS = ['/occ-health', '/healthz'];

function resolvePath(path) {
  if (path.startsWith(API_BASE + '/') || path === API_BASE) return path;
  if (ABSOLUTE_PATHS.some((p) => path === p || path.startsWith(p + '?'))) return path;
  if (path.startsWith('/api/')) return path;          // another API version, untouched
  return API_BASE + (path.startsWith('/') ? path : '/' + path);
}

function buildUrl(path, params) {
  const url = new URL(resolvePath(path), window.location.origin);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (!missing(v)) url.searchParams.set(k, String(v));
    }
  }
  url.searchParams.set('role', currentRole);
  return url.pathname + '?' + url.searchParams.toString();
}

async function readBody(res) {
  const ctype = res.headers.get('Content-Type') || '';
  const text = await res.text();
  if (!text) return null;
  if (ctype.includes('json')) {
    try { return JSON.parse(text); } catch (e) { return text; }
  }
  try { return JSON.parse(text); } catch (e) { return text; }
}

async function request(method, path, { params, body, signal, timeoutMs = 15000 } = {}) {
  const url = buildUrl(path, params);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  if (signal) signal.addEventListener('abort', () => ctl.abort(), { once: true });

  let res;
  try {
    res = await fetch(url, {
      method,
      headers: body === undefined
        ? { Accept: 'application/json' }
        : { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctl.signal,
      cache: 'no-store',
      credentials: 'same-origin',
    });
  } catch (err) {
    clearTimeout(timer);
    throw new ApiError(err && err.name === 'AbortError'
      ? 'request timed out after ' + timeoutMs + ' ms'
      : String(err && err.message || err), { status: 0, path: url, method });
  }
  clearTimeout(timer);

  const payload = await readBody(res);
  if (!res.ok) {
    throw new ApiError('HTTP ' + res.status + ' for ' + method + ' ' + url,
      { status: res.status, body: payload, path: url, method });
  }
  return payload;
}

export function apiGet(path, params, opts = {}) {
  return request('GET', path, { ...opts, params });
}

export function apiPost(path, body, opts = {}) {
  return request('POST', path, { ...opts, body: body === undefined ? {} : body });
}

// Short aliases. WS4's seven pages import { get, post }; keeping one implementation
// behind two names is better than two implementations.
export const get = apiGet;
export const post = apiPost;

export function occHealth() {
  return request('GET', '/occ-health', { timeoutMs: 5000 });
}

export function streamUrl() {
  return buildUrl(API_BASE + '/stream', null);
}

// One method per contract §6 row. Nothing here is derived or cached: the UI asks, the
// SEC answers. Pages that need live data subscribe to bus.js instead of polling.
export const api = {
  health:        ()                  => apiGet('/healthz'),
  topology:      ()                  => apiGet('/topology'),
  state:         ()                  => apiGet('/state'),

  trains:        ()                  => apiGet('/trains'),
  train:         (id)                => apiGet('/trains/' + encodeURIComponent(id)),
  trainHistory:  (id, params)        => apiGet('/trains/' + encodeURIComponent(id) + '/history', params),

  sections:      ()                  => apiGet('/sections'),
  section:       (id)                => apiGet('/sections/' + encodeURIComponent(id)),

  signals:       ()                  => apiGet('/signals'),
  signal:        (id)                => apiGet('/signals/' + encodeURIComponent(id)),
  signalHistory: (id, params)        => apiGet('/signals/' + encodeURIComponent(id) + '/history', params),

  points:        ()                  => apiGet('/points'),
  point:         (id)                => apiGet('/points/' + encodeURIComponent(id)),

  routes:        ()                  => apiGet('/routes'),
  route:         (id)                => apiGet('/routes/' + encodeURIComponent(id)),
  routesAvailable: (origin, destination) => apiGet('/routes/available', { origin, destination }),

  stations:      ()                  => apiGet('/stations'),
  station:       (id)                => apiGet('/stations/' + encodeURIComponent(id)),

  zones:         ()                  => apiGet('/zones'),
  alarms:        (params)            => apiGet('/alarms', params),
  events:        (params)            => apiGet('/events', params),
  safetyLog:     (params)            => apiGet('/safety-log', params),
  scenarios:     ()                  => apiGet('/scenarios'),
  simulation:    ()                  => apiGet('/simulation'),

  requestRoute:  (body)              => apiPost('/routes/request', body),
  cancelRoute:   (id)                => apiPost('/routes/' + encodeURIComponent(id) + '/cancel', {}),
  setSignalAspect: (id, aspect)      => apiPost('/signals/' + encodeURIComponent(id) + '/aspect', { aspect }),
  setPointPosition: (id, position)   => apiPost('/points/' + encodeURIComponent(id) + '/position', { position }),
  trainCommand:  (id, command)       => apiPost('/trains/' + encodeURIComponent(id) + '/command', { command }),
  ackAlarm:      (id, by)            => apiPost('/alarms/' + encodeURIComponent(id) + '/ack', { by }),
  simControl:    (action, speed)     => apiPost('/simulation/control',
                                        speed == null ? { action } : { action, speed }),
  simScenario:   (scenarioId)        => apiPost('/simulation/scenario', { scenario_id: scenarioId }),
};

export default api;
