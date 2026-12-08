// infra/railway/occ/js/core/fmt.js (owner: WS3) — formatting + the single enum->presentation table.
//
// WHY: contract §9 forbids signalling status by colour alone, and contract §4 freezes
// the enum strings. Both rules are kept honest by having exactly ONE table that maps a
// frozen enum value to {label, tone, icon}. Every page and the map read it, so a
// section that is BLOCKED looks and READS the same everywhere, and adding a tone can
// never silently drop the text label. An unknown value is never guessed: it is shown
// verbatim with tone "unknown", because contract §4 says UNKNOWN is not CLEAR.
//
// EXPORTS
//   fmtTime(iso, {seconds=true})      -> "14:03:11"            ("—" when absent)
//   fmtDate(iso)                      -> "2026-12-08"
//   fmtDateTime(iso)                  -> "2026-12-08 14:03:11"
//   fmtClock(date=new Date())         -> "14:03:11" from the BROWSER clock (labelled "Local")
//   fmtAgo(iso, nowMs)                -> "4 s ago" | "2 m 10 s ago" | "—"
//   fmtSecondsAgo(seconds)            -> "4 s ago"
//   fmtSpeed(kmh)                     -> "118 km/h"
//   fmtDistance(m)                    -> "320 m" | "1.4 km"
//   fmtDelay(seconds)                 -> "+2 m 30 s" | "on time" | "—"
//   fmtNumber(n, {dp})                -> "1 482"
//   fmtPercent(fraction, {dp=0})      -> "63 %"
//   fmtId(id)                         -> id, or "—"
//   fmtList(arr, max=3)               -> "A, B, C +2"
//   titleCase("COMMS_LOST")           -> "Comms lost"
//   enumInfo(kind, value)             -> {value, label, tone, icon, kind}
//   enumInfo(value)                   -> same, searching every kind (WS4 calls it this way)
//   enumLabel(kind, value) / enumTone(kind, value) / enumIcon(kind, value)
//   enumLabel(value)                  -> one-argument form, as above
//   normalizeTone(t)                  -> maps 'crit'/'idle'/'error'/... onto the TONES vocabulary
//   toneIcon(t)                       -> the glyph for a tone, for free-text badges
//   fmtDist(m)                        -> alias of fmtDistance (the name WS4 imports)
//   TONES                             -> the tone vocabulary (array of strings)
//   ENUM_KINDS                        -> the kinds enumInfo knows
//   healthOf(kind, value)             -> "normal" | "degraded" | "faulty" | "unknown"
//   missing(v)                        -> true when a value is null/undefined/""
//   DASH                              -> "—", the one placeholder for "API did not supply this"

export const DASH = '—';
export const TONES = ['ok', 'info', 'warn', 'danger', 'critical', 'neutral', 'unknown', 'active'];

export function missing(v) {
  return v === null || v === undefined || v === '' ||
    (typeof v === 'number' && Number.isNaN(v));
}

function parseTs(iso) {
  if (missing(iso)) return null;
  if (iso instanceof Date) return Number.isNaN(iso.getTime()) ? null : iso;
  if (typeof iso === 'number') return new Date(iso);
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function pad(n) { return String(n).padStart(2, '0'); }

// Simulated timestamps are ISO-8601 UTC with Z (contract §3). We render them in UTC
// so the sim clock on screen is the sim clock in the payload — never shifted by the
// operator's browser timezone. The browser's own wall clock is shown separately and
// labelled "Local".
export function fmtTime(iso, opts = {}) {
  const d = parseTs(iso);
  if (!d) return DASH;
  const s = opts.seconds === false ? '' : ':' + pad(d.getUTCSeconds());
  return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + s;
}

export function fmtDate(iso) {
  const d = parseTs(iso);
  if (!d) return DASH;
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
}

export function fmtDateTime(iso) {
  const d = parseTs(iso);
  if (!d) return DASH;
  return fmtDate(d) + ' ' + fmtTime(d);
}

export function fmtClock(date = new Date()) {
  return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
}

export function fmtSecondsAgo(seconds) {
  if (missing(seconds)) return DASH;
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return s + ' s ago';
  const m = Math.floor(s / 60);
  if (m < 60) return m + ' m ' + (s % 60) + ' s ago';
  const h = Math.floor(m / 60);
  if (h < 24) return h + ' h ' + (m % 60) + ' m ago';
  return Math.floor(h / 24) + ' d ' + (h % 24) + ' h ago';
}

export function fmtAgo(iso, nowMs) {
  const d = parseTs(iso);
  if (!d) return DASH;
  const now = nowMs == null ? Date.now() : (parseTs(nowMs) ? parseTs(nowMs).getTime() : nowMs);
  return fmtSecondsAgo((now - d.getTime()) / 1000);
}

export function fmtNumber(n, opts = {}) {
  if (missing(n)) return DASH;
  const dp = opts.dp == null ? 0 : opts.dp;
  const fixed = Number(n).toFixed(dp);
  const [int, frac] = fixed.split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return frac ? grouped + '.' + frac : grouped;
}

export function fmtSpeed(kmh) {
  if (missing(kmh)) return DASH;
  return fmtNumber(kmh, { dp: Number(kmh) % 1 === 0 ? 0 : 1 }) + ' km/h';
}

export function fmtDistance(m) {
  if (missing(m)) return DASH;
  const v = Number(m);
  if (Math.abs(v) >= 1000) return fmtNumber(v / 1000, { dp: 1 }) + ' km';
  return fmtNumber(v, { dp: 0 }) + ' m';
}

export function fmtDelay(seconds) {
  if (missing(seconds)) return DASH;
  const s = Math.round(Number(seconds));
  if (s === 0) return 'on time';
  const sign = s < 0 ? '−' : '+';
  const a = Math.abs(s);
  if (a < 60) return sign + a + ' s';
  const m = Math.floor(a / 60);
  const rem = a % 60;
  return sign + m + ' m' + (rem ? ' ' + rem + ' s' : '');
}

export function fmtPercent(fraction, opts = {}) {
  if (missing(fraction)) return DASH;
  return fmtNumber(Number(fraction) * 100, { dp: opts.dp == null ? 0 : opts.dp }) + ' %';
}

export function fmtId(id) { return missing(id) ? DASH : String(id); }

export function fmtList(arr, max = 3) {
  if (!Array.isArray(arr) || arr.length === 0) return DASH;
  if (arr.length <= max) return arr.join(', ');
  return arr.slice(0, max).join(', ') + ' +' + (arr.length - max);
}

export function titleCase(s) {
  if (missing(s)) return DASH;
  const t = String(s).replace(/_/g, ' ').toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

// ---------------------------------------------------------------------------
// The enum presentation table. Keys are the EXACT frozen strings of contract §4.
// ---------------------------------------------------------------------------
const T = {
  section: {
    CLEAR:      { label: 'Clear',      tone: 'ok',       icon: '○' },
    OCCUPIED:   { label: 'Occupied',   tone: 'active',   icon: '●' },
    RESERVED:   { label: 'Reserved',   tone: 'info',     icon: '◐' },
    BLOCKED:    { label: 'Blocked',    tone: 'warn',     icon: '■' },
    FAULT:      { label: 'Fault',      tone: 'critical', icon: '⚠' },
    UNKNOWN:    { label: 'Unknown',    tone: 'unknown',  icon: '?' },
  },
  aspect: {
    RED:        { label: 'Red',        tone: 'danger',   icon: '●' },
    YELLOW:     { label: 'Yellow',     tone: 'warn',     icon: '●' },
    GREEN:      { label: 'Green',      tone: 'ok',       icon: '●' },
    DARK:       { label: 'Dark',       tone: 'unknown',  icon: '○' },
    FAULT:      { label: 'Fault',      tone: 'critical', icon: '⚠' },
  },
  signal_op: {
    NORMAL:     { label: 'Normal',     tone: 'ok',       icon: '✓' },
    DEGRADED:   { label: 'Degraded',   tone: 'warn',     icon: '▲' },
    FAILED:     { label: 'Failed',     tone: 'critical', icon: '✕' },
    COMMS_LOST: { label: 'Comms lost', tone: 'danger',   icon: '⌁' },
  },
  point_position: {
    NORMAL:        { label: 'Normal',        tone: 'ok',      icon: '╱' },
    REVERSE:       { label: 'Reverse',       tone: 'info',    icon: '╲' },
    TRANSITIONING: { label: 'Transitioning', tone: 'warn',    icon: '↻' },
    UNKNOWN:       { label: 'Unknown',       tone: 'unknown', icon: '?' },
  },
  point_lock: {
    UNLOCKED:            { label: 'Unlocked',       tone: 'neutral', icon: '○' },
    LOCKED_BY_ROUTE:     { label: 'Locked (route)', tone: 'info',    icon: '⚿' },
    LOCKED_MAINTENANCE:  { label: 'Locked (maint.)', tone: 'warn',   icon: '⚿' },
  },
  train_status: {
    STOPPED:            { label: 'Stopped',        tone: 'neutral',  icon: '■' },
    RUNNING:            { label: 'Running',        tone: 'ok',       icon: '▶' },
    APPROACHING:        { label: 'Approaching',    tone: 'info',     icon: '▸' },
    DWELLING:           { label: 'Dwelling',       tone: 'info',     icon: '⏸' },
    DELAYED:            { label: 'Delayed',        tone: 'warn',     icon: '⏱' },
    EMERGENCY_STOP:     { label: 'Emergency stop', tone: 'critical', icon: '⚠' },
    COMMUNICATION_LOST: { label: 'Comms lost',     tone: 'danger',   icon: '⌁' },
  },
  route_state: {
    REQUESTED:  { label: 'Requested', tone: 'info',     icon: '→' },
    APPROVED:   { label: 'Approved',  tone: 'ok',       icon: '✓' },
    REJECTED:   { label: 'Rejected',  tone: 'danger',   icon: '✕' },
    PENDING:    { label: 'Pending',   tone: 'warn',     icon: '⋯' },
    LOCKED:     { label: 'Locked',    tone: 'info',     icon: '⚿' },
    ACTIVE:     { label: 'Active',    tone: 'active',   icon: '▶' },
    RELEASED:   { label: 'Released',  tone: 'neutral',  icon: '○' },
  },
  alarm_severity: {
    CRITICAL:      { label: 'Critical',      tone: 'critical', icon: '⚠' },
    HIGH:          { label: 'High',          tone: 'danger',   icon: '▲' },
    MEDIUM:        { label: 'Medium',        tone: 'warn',     icon: '◆' },
    LOW:           { label: 'Low',           tone: 'info',     icon: '●' },
    INFORMATIONAL: { label: 'Informational', tone: 'neutral',  icon: 'ℹ' },
  },
  alarm_status: {
    ACTIVE:       { label: 'Active',       tone: 'danger',  icon: '●' },
    ACKNOWLEDGED: { label: 'Acknowledged', tone: 'warn',    icon: '✓' },
    CLEARED:      { label: 'Cleared',      tone: 'ok',      icon: '○' },
  },
  alarm_category: {
    SIGNAL_FAILURE:         { label: 'Signal failure',         tone: 'critical', icon: '⚠' },
    TRACK_OCCUPANCY_FAULT:  { label: 'Track occupancy fault',  tone: 'critical', icon: '⚠' },
    SWITCH_FAILURE:         { label: 'Switch failure',         tone: 'critical', icon: '⚠' },
    COMMUNICATION_LOSS:     { label: 'Communication loss',     tone: 'danger',   icon: '⌁' },
    ROUTE_CONFLICT:         { label: 'Route conflict',         tone: 'danger',   icon: '✕' },
    SENSOR_FAILURE:         { label: 'Sensor failure',         tone: 'warn',     icon: '▲' },
    INTERLOCKING_REJECTION: { label: 'Interlocking rejection', tone: 'info',     icon: '⚿' },
    TRAIN_DELAY:            { label: 'Train delay',            tone: 'warn',     icon: '⏱' },
    SIMULATOR_FAULT:        { label: 'Simulator fault',        tone: 'warn',     icon: '⚙' },
  },
  mode: {
    NORMAL:               { label: 'Normal',               tone: 'ok',       icon: '✓' },
    DEGRADED:             { label: 'Degraded',             tone: 'warn',     icon: '▲' },
    MAINTENANCE:          { label: 'Maintenance',          tone: 'info',     icon: '⚙' },
    SIMULATION_PAUSED:    { label: 'Simulation paused',    tone: 'neutral',  icon: '⏸' },
    EMERGENCY_SIMULATION: { label: 'Emergency simulation', tone: 'critical', icon: '⚠' },
  },
  direction: {
    EAST: { label: 'Eastbound', tone: 'neutral', icon: '→' },
    WEST: { label: 'Westbound', tone: 'neutral', icon: '←' },
  },
  decision: {
    APPROVED: { label: 'Approved', tone: 'ok',      icon: '✓' },
    REJECTED: { label: 'Rejected', tone: 'danger',  icon: '✕' },
    PENDING:  { label: 'Pending',  tone: 'warn',    icon: '⋯' },
    LOCKED:   { label: 'Locked',   tone: 'info',    icon: '⚿' },
    RELEASED: { label: 'Released', tone: 'neutral', icon: '○' },
  },
  health: {
    normal:   { label: 'Normal',   tone: 'ok',       icon: '✓' },
    degraded: { label: 'Degraded', tone: 'warn',     icon: '▲' },
    faulty:   { label: 'Faulty',   tone: 'critical', icon: '⚠' },
    unknown:  { label: 'Unknown',  tone: 'unknown',  icon: '?' },
  },
  comms: {
    CONNECTED:    { label: 'Connected',    tone: 'ok',       icon: '✓' },
    CONNECTING:   { label: 'Connecting',   tone: 'warn',     icon: '↻' },
    RECONNECTING: { label: 'Reconnecting', tone: 'warn',     icon: '↻' },
    DISCONNECTED: { label: 'Disconnected', tone: 'critical', icon: '⌁' },
    IDLE:         { label: 'Idle',         tone: 'neutral',  icon: '○' },
  },
  train_type: {
    INTERCITY:   { label: 'Intercity',   tone: 'info',    icon: '◆' },
    REGIONAL:    { label: 'Regional',    tone: 'neutral', icon: '◇' },
    FREIGHT:     { label: 'Freight',     tone: 'neutral', icon: '■' },
    MAINTENANCE: { label: 'Maintenance', tone: 'warn',    icon: '⚙' },
  },
};

export const ENUM_KINDS = Object.keys(T);

// Tone aliases. WS4's pages were written against a shorter vocabulary ('crit', 'idle');
// accepting both keeps one tone system instead of two half-systems.
const TONE_ALIAS = {
  crit: 'critical', critical: 'critical',
  idle: 'neutral', neutral: 'neutral', none: 'neutral', '': 'neutral',
  error: 'danger', danger: 'danger', bad: 'danger',
  warn: 'warn', warning: 'warn',
  ok: 'ok', good: 'ok', success: 'ok',
  info: 'info', active: 'active', unknown: 'unknown',
};

// One glyph per tone, for badges built from a free-text label rather than an enum
// value. A badge must never fall back to "?" just because the caller wrote the label
// itself -- "?" is reserved for genuinely unknown STATE.
const TONE_ICON = {
  ok: '✓', info: 'ℹ', warn: '▲', danger: '✕',
  critical: '⚠', neutral: '○', unknown: '?', active: '●',
};

export function toneIcon(tone) {
  return TONE_ICON[normalizeTone(tone)] || '○';
}

export function normalizeTone(tone) {
  if (missing(tone)) return 'neutral';
  const key = String(tone).toLowerCase();
  return TONE_ALIAS[key] || (TONES.includes(key) ? key : 'neutral');
}

/** Search every table for a value. Used by the one-argument enumInfo/enumLabel form. */
function findAnyKind(value) {
  const key = String(value);
  const upper = key.toUpperCase();
  for (const kind of ENUM_KINDS) {
    const hit = T[kind][key] || T[kind][upper];
    if (hit) return { kind, hit, key };
  }
  return null;
}

// Two call forms, on purpose:
//   enumInfo('section', 'OCCUPIED')  — explicit kind, the precise form
//   enumInfo('OCCUPIED')             — kind inferred by searching the tables
// The second exists because the frozen enum values of contract §4 are nearly all
// unique across kinds, and the labels agree where they are not (NORMAL is "Normal"
// in every table that has it).
export function enumInfo(kind, value) {
  if (value === undefined) {
    if (missing(kind)) return { value: null, label: DASH, tone: 'unknown', icon: '?', kind: null, known: false };
    const found = findAnyKind(kind);
    if (found) {
      return {
        value: found.key, label: found.hit.label, tone: found.hit.tone,
        icon: found.hit.icon, kind: found.kind, known: true,
      };
    }
    return { value: String(kind), label: titleCase(kind), tone: 'unknown', icon: '?', kind: null, known: false };
  }
  const table = T[kind];
  if (missing(value)) {
    return { value: null, label: DASH, tone: 'unknown', icon: '?', kind, known: false };
  }
  const key = String(value);
  const hit = table && (table[key] || table[key.toUpperCase()]);
  if (hit) return { value: key, label: hit.label, tone: hit.tone, icon: hit.icon, kind, known: true };
  // Unknown value: show it verbatim rather than inventing a label for it.
  return { value: key, label: titleCase(key), tone: 'unknown', icon: '?', kind, known: false };
}

export function enumLabel(kind, value) { return enumInfo(kind, value).label; }
export function enumTone(kind, value) { return enumInfo(kind, value).tone; }
export function enumIcon(kind, value) { return enumInfo(kind, value).icon; }

// Health bucketing, used by the infrastructure-health panels. Derived from the live
// enum values only — nothing here invents a health figure the API did not imply.
export function healthOf(kind, value) {
  if (missing(value)) return 'unknown';
  const v = String(value).toUpperCase();
  if (kind === 'section') {
    if (v === 'CLEAR' || v === 'OCCUPIED' || v === 'RESERVED') return 'normal';
    if (v === 'BLOCKED') return 'degraded';
    if (v === 'FAULT') return 'faulty';
    return 'unknown';
  }
  if (kind === 'signal_op') {
    if (v === 'NORMAL') return 'normal';
    if (v === 'DEGRADED') return 'degraded';
    if (v === 'FAILED' || v === 'COMMS_LOST') return 'faulty';
    return 'unknown';
  }
  if (kind === 'aspect') {
    if (v === 'FAULT') return 'faulty';
    if (v === 'DARK') return 'degraded';
    if (v === 'RED' || v === 'YELLOW' || v === 'GREEN') return 'normal';
    return 'unknown';
  }
  if (kind === 'point_position') {
    if (v === 'NORMAL' || v === 'REVERSE') return 'normal';
    if (v === 'TRANSITIONING') return 'degraded';
    return 'unknown';
  }
  if (kind === 'train_status') {
    if (v === 'COMMUNICATION_LOST') return 'faulty';
    if (v === 'EMERGENCY_STOP' || v === 'DELAYED') return 'degraded';
    return 'normal';
  }
  return 'unknown';
}

// Alias kept because WS4's pages import this name. fmtDistance stays the canonical one.
export const fmtDist = fmtDistance;
