// infra/railway/occ/js/map/schematic.js (owner: WS3) — the schematic line diagram. The centrepiece.
//
// WHY A LINE DIAGRAM AND NOT A MAP: a signalling control room draws a schematic, not
// geography. Distances are exaggerated at junctions and compressed on plain line so the
// operator can see every point and signal. All of that geometry is already decided in
// infra/railway/topology/network.json (`meta.viewbox`, per-section `geometry`, point
// `legs`, signal/station `at`), so this module invents NO coordinates. If the diagram
// and the engine ever disagreed about where an asset is, the topology file would be the
// one thing to fix — which is exactly why the coordinates live there.
//
// WHY IT NEVER RE-RENDERS: `event: state` arrives every 500 ms. Rebuilding ~120 SVG
// nodes at 2 Hz would thrash layout and make the diagram flicker under the operator's
// cursor, and would destroy the element the mouse is hovering. So the structure is built
// ONCE from the topology, and update(state) only writes attributes that changed:
// trains move by `transform`, everything else changes a data-* attribute that CSS
// styles. A tick with no changes writes nothing.
//
// WHY EVERY ASSET CARRIES TEXT: contract §9 — status is never colour alone. Each
// section shows its state word, each signal head carries its aspect initial, each point
// shows N/R/T/?, and the legend repeats the mapping.
//
// ASSUMPTION, stated because it is an assumption: a train's `offset_m` is measured from
// its section's `from` node along the stored geometry. If a train reports no offset the
// marker is drawn at the section midpoint, dashed, and labelled "~" — the UI says the
// position within the section was not reported rather than implying precision.
//
// EXPORTS
//   createSchematic(hostEl, {topology, layers?, detail?, interactive?, onSelect?,
//                            showToolbar?, showLegend?, minWidthHint?}) -> controller
//   controller = {
//     el, svg, toolbarEl, legendEl,
//     setTopology(topology),
//     update(state),                       // the /api/v1/state snapshot (or a partial)
//     setLayer(name, on) / toggleLayer(name) / getLayers(),   // trains signals points
//                                                             // routes occupancy faults labels
//     setSelection({type, id} | null) / getSelection(),
//     highlightRoute(routeId | null),
//     setIsolateFaults(on),
//     zoomIn() / zoomOut() / fit() / panBy(dx, dy) / zoomTo(factor),
//     focusOn(type, id),                   // centre the view on one asset
//     on(event, fn),                       // 'select' | 'layers' | 'view'  -> unsubscribe
//     destroy() }
//   LAYERS -> the layer names, in toolbar order
//   SELECT_TYPES -> the selection kinds emitted ('section','signal','point','train',
//                   'station','platform','route','node','background')

const SVGNS = 'http://www.w3.org/2000/svg';

export const LAYERS = ['trains', 'signals', 'points', 'routes', 'occupancy', 'faults', 'labels'];
export const SELECT_TYPES = ['section', 'signal', 'point', 'train', 'station', 'platform', 'route', 'node', 'background'];

const ASPECT_INITIAL = { RED: 'R', YELLOW: 'Y', GREEN: 'G', DARK: 'D', FAULT: 'F' };
const POINT_INITIAL = { NORMAL: 'N', REVERSE: 'R', TRANSITIONING: 'T', UNKNOWN: '?' };
const SECTION_WORD = {
  CLEAR: 'CLEAR', OCCUPIED: 'OCC', RESERVED: 'RSV', BLOCKED: 'BLK', FAULT: 'FLT', UNKNOWN: 'UNK',
};
const ROUTE_LIVE = ['RESERVED', 'LOCKED', 'ACTIVE', 'APPROVED'];

// --------------------------------------------------------------------- helpers
function svg(tag, attrs = {}, children = null) {
  const node = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'text') node.textContent = String(v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, String(v));
  }
  if (children) (Array.isArray(children) ? children : [children]).forEach((c) => c && node.appendChild(c));
  return node;
}

function ptsAttr(points) {
  return (points || []).map((p) => p[0] + ',' + p[1]).join(' ');
}

// Exported so the geometry maths can be tested without a DOM: these two functions are
// the only place a train's screen position is decided, so they are worth asserting.
export function polylineLength(points) {
  return segLengths(points || []).total;
}

function segLengths(points) {
  const out = [];
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const dx = points[i][0] - points[i - 1][0];
    const dy = points[i][1] - points[i - 1][1];
    const len = Math.hypot(dx, dy);
    out.push(len);
    total += len;
  }
  return { out, total };
}

/** Point at a fraction (0..1) of a polyline, with the local heading in degrees. */
export function pointAtFraction(points, frac) {
  if (!points || points.length === 0) return null;
  if (points.length === 1) return { x: points[0][0], y: points[0][1], angle: 0 };
  const { out, total } = segLengths(points);
  if (total === 0) return { x: points[0][0], y: points[0][1], angle: 0 };
  let want = Math.max(0, Math.min(1, frac)) * total;
  for (let i = 0; i < out.length; i += 1) {
    if (want <= out[i] || i === out.length - 1) {
      const t = out[i] === 0 ? 0 : want / out[i];
      const a = points[i];
      const b = points[i + 1];
      return {
        x: a[0] + (b[0] - a[0]) * t,
        y: a[1] + (b[1] - a[1]) * t,
        angle: Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI,
      };
    }
    want -= out[i];
  }
  const last = points[points.length - 1];
  return { x: last[0], y: last[1], angle: 0 };
}

function midOf(points) { return pointAtFraction(points, 0.5); }

function firstOf(obj, keys, fallback = null) {
  if (!obj) return fallback;
  for (const k of keys) {
    const v = obj[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return fallback;
}

function indexById(list) {
  const m = new Map();
  for (const item of (list || [])) if (item && item.id != null) m.set(String(item.id), item);
  return m;
}

// ===========================================================================
export function createSchematic(host, opts = {}) {
  const cfg = {
    detail: 'overview',
    interactive: true,
    showToolbar: true,
    showLegend: true,
    ...opts,
  };

  let topology = cfg.topology || null;
  const layers = Object.fromEntries(LAYERS.map((n) => [n, true]));
  if (cfg.layers) for (const [k, v] of Object.entries(cfg.layers)) if (k in layers) layers[k] = !!v;

  const subs = { select: new Set(), layers: new Set(), view: new Set() };
  let selection = null;
  let highlightedRoute = null;
  let isolateFaults = false;

  // Per-asset element registries, so update() can write one attribute per asset.
  const reg = {
    sections: new Map(),   // id -> {line, hit, stateText, points}
    signals: new Map(),    // id -> {g, head, letter}
    points: new Map(),     // id -> {g, normal, reverse, label}
    trains: new Map(),     // id -> {g, box, label, arrow}
    stations: new Map(),
    routes: new Map(),     // id -> g (glow)
    nodes: new Map(),
  };
  const lastWritten = new Map();   // "kind:id:attr" -> value, so we only touch real changes

  // ------------------------------------------------------------------ chrome
  const root = document.createElement('div');
  root.className = 'sch-wrap';

  const svgEl = svg('svg', {
    class: 'sch',
    xmlns: SVGNS,
    preserveAspectRatio: 'xMidYMid meet',
    role: 'img',
    'aria-label': 'Schematic track diagram',
  });

  const gRoutes = svg('g', { class: 'sch-layer sch-layer--routes' });
  const gSections = svg('g', { class: 'sch-layer sch-layer--sections' });
  const gNodes = svg('g', { class: 'sch-layer sch-layer--nodes' });
  const gPoints = svg('g', { class: 'sch-layer sch-layer--points' });
  const gStations = svg('g', { class: 'sch-layer sch-layer--stations' });
  const gSignals = svg('g', { class: 'sch-layer sch-layer--signals' });
  const gTrains = svg('g', { class: 'sch-layer sch-layer--trains' });
  const gHits = svg('g', { class: 'sch-layer sch-layer--hits' });
  svgEl.appendChild(gRoutes);
  svgEl.appendChild(gSections);
  svgEl.appendChild(gNodes);
  svgEl.appendChild(gPoints);
  svgEl.appendChild(gStations);
  svgEl.appendChild(gSignals);
  svgEl.appendChild(gTrains);
  svgEl.appendChild(gHits);

  const toolbarEl = document.createElement('div');
  toolbarEl.className = 'sch-toolbar';
  const legendEl = document.createElement('div');
  legendEl.className = 'sch-legend';
  const noticeEl = document.createElement('div');
  noticeEl.className = 'sch-notice';

  if (cfg.showToolbar) root.appendChild(toolbarEl);
  root.appendChild(svgEl);
  root.appendChild(noticeEl);
  if (cfg.showLegend) root.appendChild(legendEl);
  if (host) host.appendChild(root);

  // -------------------------------------------------------------- view state
  let base = { x: 0, y: 0, w: 1800, h: 480 };
  let view = { ...base };
  let zoomReadout = null;          // filled in by buildToolbar()

  function applyView() {
    svgEl.setAttribute('viewBox', view.x + ' ' + view.y + ' ' + view.w + ' ' + view.h);
    // Labels and strokes are sized in user units, so a zoomed-in view genuinely
    // magnifies text — which is the point of zoom in a control room.
    const z = base.w / view.w;
    svgEl.dataset.zoom = z.toFixed(2);
    root.style.setProperty('--sch-zoom', String(z));
    if (zoomReadout) zoomReadout.textContent = Math.round(z * 100) + ' %';
    emit('view', { view: { ...view }, zoom: z });
  }

  function clampView() {
    const minW = 120;
    const maxW = base.w * 1.6;
    view.w = Math.max(minW, Math.min(maxW, view.w));
    view.h = view.w * (base.h / base.w);
    const slackX = base.w * 0.35;
    const slackY = base.h * 0.35;
    view.x = Math.max(base.x - slackX, Math.min(base.x + base.w + slackX - view.w, view.x));
    view.y = Math.max(base.y - slackY, Math.min(base.y + base.h + slackY - view.h, view.y));
  }

  function zoomTo(factor, cx, cy) {
    const px = cx == null ? view.x + view.w / 2 : cx;
    const py = cy == null ? view.y + view.h / 2 : cy;
    const nw = view.w / factor;
    const scale = nw / view.w;
    view.x = px - (px - view.x) * scale;
    view.y = py - (py - view.y) * scale;
    view.w = nw;
    view.h = view.w * (base.h / base.w);
    clampView();
    applyView();
  }

  function fit() { view = { ...base }; applyView(); }

  function panBy(dx, dy) { view.x += dx; view.y += dy; clampView(); applyView(); }

  function clientToSvg(ev) {
    const r = svgEl.getBoundingClientRect();
    if (!r.width || !r.height) return { x: view.x, y: view.y };
    // preserveAspectRatio=meet: one uniform scale, letterboxed on the long axis.
    const scale = Math.min(r.width / view.w, r.height / view.h);
    const offX = (r.width - view.w * scale) / 2;
    const offY = (r.height - view.h * scale) / 2;
    return {
      x: view.x + (ev.clientX - r.left - offX) / scale,
      y: view.y + (ev.clientY - r.top - offY) / scale,
    };
  }

  // ------------------------------------------------------------------- events
  function emit(kind, payload) {
    for (const fn of Array.from(subs[kind] || [])) {
      try { fn(payload); } catch (err) { console.error('[schematic] ' + kind + ' listener threw:', err); }
    }
  }

  function on(kind, fn) {
    if (!subs[kind]) throw new Error('schematic.on: unknown event "' + kind + '"');
    subs[kind].add(fn);
    return () => subs[kind].delete(fn);
  }

  // ------------------------------------------------------------------- build
  function buildToolbar() {
    toolbarEl.textContent = '';
    const mk = (label, title, fn, cls) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sch-btn' + (cls ? ' ' + cls : '');
      b.title = title;
      b.textContent = label;
      b.addEventListener('click', fn);
      return b;
    };
    const zoomGroup = document.createElement('div');
    zoomGroup.className = 'sch-toolbar__group';
    zoomGroup.appendChild(mk('−', 'Zoom out', () => zoomTo(1 / 1.35)));
    zoomReadout = document.createElement('span');
    zoomReadout.className = 'sch-zoom';
    zoomReadout.title = 'Current zoom';
    zoomGroup.appendChild(zoomReadout);
    zoomGroup.appendChild(mk('+', 'Zoom in', () => zoomTo(1.35)));
    zoomGroup.appendChild(mk('Fit', 'Fit the whole network', fit));
    toolbarEl.appendChild(zoomGroup);

    const layerGroup = document.createElement('div');
    layerGroup.className = 'sch-toolbar__group sch-toolbar__layers';
    layerGroup.appendChild(Object.assign(document.createElement('span'), {
      className: 'sch-toolbar__label', textContent: 'Layers',
    }));
    for (const name of LAYERS) {
      const id = 'sch-layer-' + name + '-' + Math.random().toString(36).slice(2, 7);
      const wrap = document.createElement('label');
      wrap.className = 'sch-layertoggle';
      wrap.htmlFor = id;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.id = id;
      cb.checked = layers[name];
      cb.addEventListener('change', () => setLayer(name, cb.checked));
      const txt = document.createElement('span');
      txt.textContent = name;
      wrap.appendChild(cb);
      wrap.appendChild(txt);
      layerGroup.appendChild(wrap);
    }
    toolbarEl.appendChild(layerGroup);

    const faultWrap = document.createElement('label');
    faultWrap.className = 'sch-layertoggle sch-layertoggle--isolate';
    const fcb = document.createElement('input');
    fcb.type = 'checkbox';
    fcb.addEventListener('change', () => setIsolateFaults(fcb.checked));
    faultWrap.appendChild(fcb);
    faultWrap.appendChild(Object.assign(document.createElement('span'), {
      textContent: 'Isolate faults',
      title: 'Dim everything that is not FAULT / FAILED / COMMS_LOST',
    }));
    toolbarEl.appendChild(faultWrap);
  }

  function buildLegend() {
    legendEl.textContent = '';
    const group = (title, items) => {
      const g = document.createElement('div');
      g.className = 'sch-legend__group';
      g.appendChild(Object.assign(document.createElement('span'), {
        className: 'sch-legend__title', textContent: title,
      }));
      for (const [cls, text] of items) {
        const i = document.createElement('span');
        i.className = 'sch-legend__item';
        const sw = document.createElement('span');
        sw.className = 'sch-legend__swatch ' + cls;
        i.appendChild(sw);
        i.appendChild(Object.assign(document.createElement('span'), { textContent: text }));
        g.appendChild(i);
      }
      legendEl.appendChild(g);
    };
    group('Section', [
      ['sw-state-CLEAR', 'CLEAR'], ['sw-state-OCCUPIED', 'OCCUPIED'],
      ['sw-state-RESERVED', 'RESERVED'], ['sw-state-BLOCKED', 'BLOCKED'],
      ['sw-state-FAULT', 'FAULT'], ['sw-state-UNKNOWN', 'UNKNOWN'],
    ]);
    group('Signal aspect', [
      ['sw-aspect-GREEN', 'G green'], ['sw-aspect-YELLOW', 'Y yellow'],
      ['sw-aspect-RED', 'R red'], ['sw-aspect-DARK', 'D dark'], ['sw-aspect-FAULT', 'F fault'],
    ]);
    group('Point', [
      ['sw-point-NORMAL', 'N normal'], ['sw-point-REVERSE', 'R reverse'],
      ['sw-point-TRANSITIONING', 'T moving'], ['sw-point-UNKNOWN', '? unknown'],
    ]);
    group('Other', [
      ['sw-route', 'route reserved/locked/active'],
      ['sw-train', 'train (dashed = offset not reported)'],
    ]);
    const note = document.createElement('p');
    note.className = 'sch-legend__note';
    note.textContent = 'Every asset also carries its state as text, so the diagram never '
      + 'relies on colour alone. Schematic geometry, not geography.';
    legendEl.appendChild(note);
  }

  function buildSections() {
    gSections.textContent = '';
    gHits.textContent = '';
    reg.sections.clear();
    for (const s of (topology.sections || [])) {
      const pts = s.geometry || [];
      if (pts.length < 2) continue;
      const g = svg('g', {
        class: 'sch-section',
        // faulted starts true because the state starts UNKNOWN: an asset that has not
        // reported yet is unsafe (invariant I7), so fault isolation must show it from
        // the first frame rather than dimming it until a FAULT happens to arrive.
        dataset: { kind: 'section', id: s.id, state: 'UNKNOWN', faulted: 'true', occupant: '' },
      });
      const under = svg('polyline', { class: 'sch-section__under', points: ptsAttr(pts) });
      const line = svg('polyline', { class: 'sch-section__line', points: ptsAttr(pts) });
      g.appendChild(under);
      g.appendChild(line);
      if (s.single_line) {
        // A single-line section is a safety-relevant fact, so it is drawn and named.
        g.appendChild(svg('polyline', { class: 'sch-section__single', points: ptsAttr(pts) }));
      }
      const mid = midOf(pts);
      const label = svg('text', {
        class: 'sch-label sch-label--section',
        x: mid.x, y: mid.y - 10, 'text-anchor': 'middle',
      }, null);
      const idSpan = svg('tspan', { class: 'sch-label__id', text: s.id });
      const stateSpan = svg('tspan', { class: 'sch-label__state', dx: 5, text: '' });
      label.appendChild(idSpan);
      label.appendChild(stateSpan);
      g.appendChild(label);
      gSections.appendChild(g);

      const hit = svg('polyline', {
        class: 'sch-hit',
        points: ptsAttr(pts),
        dataset: { kind: 'section', id: s.id },
      });
      hit.setAttribute('tabindex', '0');
      const title = svg('title', { text: s.id + ' — ' + (s.name || '') });
      hit.appendChild(title);
      gHits.appendChild(hit);

      reg.sections.set(String(s.id), {
        g, line, label, stateSpan, points: pts, def: s, hit, title,
      });
    }
  }

  function buildNodes() {
    gNodes.textContent = '';
    reg.nodes.clear();
    for (const n of (topology.nodes || [])) {
      if (!n.at) continue;
      const cls = 'sch-node sch-node--' + (n.kind || 'block');
      let shape;
      if (n.kind === 'buffer') {
        shape = svg('line', { class: cls, x1: n.at[0], y1: n.at[1] - 9, x2: n.at[0], y2: n.at[1] + 9 });
      } else {
        shape = svg('circle', { class: cls, cx: n.at[0], cy: n.at[1], r: n.kind === 'point' ? 4.5 : 3 });
      }
      shape.dataset.kind = 'node';
      shape.dataset.id = n.id;
      shape.appendChild(svg('title', { text: n.id + ' (' + (n.kind || 'block') + ')' }));
      gNodes.appendChild(shape);
      reg.nodes.set(String(n.id), shape);
    }
  }

  function buildPoints() {
    gPoints.textContent = '';
    reg.points.clear();
    for (const p of (topology.points || [])) {
      const legs = p.legs || {};
      const g = svg('g', {
        class: 'sch-point',
        dataset: { kind: 'point', id: p.id, position: 'UNKNOWN', lock: '', faulted: 'true' },
      });
      const normal = svg('polyline', {
        class: 'sch-point__leg sch-point__leg--normal', points: ptsAttr(legs.normal || []),
      });
      const reverse = svg('polyline', {
        class: 'sch-point__leg sch-point__leg--reverse', points: ptsAttr(legs.reverse || []),
      });
      g.appendChild(normal);
      g.appendChild(reverse);
      const at = p.at || [0, 0];
      const marker = svg('rect', {
        class: 'sch-point__marker',
        x: at[0] - 5, y: at[1] - 5, width: 10, height: 10,
        transform: 'rotate(45 ' + at[0] + ' ' + at[1] + ')',
      });
      g.appendChild(marker);
      const letter = svg('text', {
        class: 'sch-point__letter', x: at[0], y: at[1] + 1,
        'text-anchor': 'middle', 'dominant-baseline': 'middle', text: '?',
      });
      g.appendChild(letter);
      const label = svg('text', {
        class: 'sch-label sch-label--point',
        x: at[0], y: at[1] + 26, 'text-anchor': 'middle', text: p.id,
      });
      g.appendChild(label);
      g.appendChild(svg('title', { text: p.id + ' — ' + (p.name || '') }));
      g.setAttribute('tabindex', '0');
      gPoints.appendChild(g);
      reg.points.set(String(p.id), { g, normal, reverse, letter, label, def: p });
    }
  }

  function buildSignals() {
    gSignals.textContent = '';
    reg.signals.clear();
    for (const s of (topology.signals || [])) {
      const at = s.at || [0, 0];
      const east = String(s.direction).toUpperCase() === 'EAST';
      const dir = east ? 1 : -1;
      const g = svg('g', {
        class: 'sch-signal',
        dataset: { kind: 'signal', id: s.id, aspect: 'DARK', op: '', faulted: 'true' },
        transform: 'translate(' + at[0] + ',' + at[1] + ')',
      });
      // Post down to the track, head offset in the direction of travel it protects.
      g.appendChild(svg('line', { class: 'sch-signal__post', x1: 0, y1: 0, x2: 0, y2: at[1] > 240 ? -12 : 12 }));
      const head = svg('circle', { class: 'sch-signal__head', cx: dir * 7, cy: 0, r: 6 });
      g.appendChild(head);
      const letter = svg('text', {
        class: 'sch-signal__letter', x: dir * 7, y: 0.5,
        'text-anchor': 'middle', 'dominant-baseline': 'middle', text: 'D',
      });
      g.appendChild(letter);
      const label = svg('text', {
        class: 'sch-label sch-label--signal',
        x: dir * 15, y: -9, 'text-anchor': east ? 'start' : 'end', text: s.id,
      });
      g.appendChild(label);
      g.appendChild(svg('title', { text: s.id + ' — ' + (s.name || '') + ' (' + (s.type || '') + ')' }));
      g.setAttribute('tabindex', '0');
      gSignals.appendChild(g);
      reg.signals.set(String(s.id), { g, head, letter, label, def: s });
    }
  }

  function buildStations() {
    gStations.textContent = '';
    reg.stations.clear();
    const sectionsByStation = new Map();
    for (const s of (topology.sections || [])) {
      if (!s.station) continue;
      if (!sectionsByStation.has(s.station)) sectionsByStation.set(s.station, []);
      sectionsByStation.get(s.station).push(s);
    }

    for (const st of (topology.stations || [])) {
      const at = st.at || [0, 0];
      const g = svg('g', { class: 'sch-station', dataset: { kind: 'station', id: st.id } });
      const name = (st.name || st.id);
      const w = Math.max(96, name.length * 7.6 + 30);
      g.appendChild(svg('rect', {
        class: 'sch-station__box', x: at[0] - w / 2, y: at[1] - 15, width: w, height: 30, rx: 5,
      }));
      g.appendChild(svg('text', {
        class: 'sch-station__code', x: at[0] - w / 2 + 10, y: at[1] + 1,
        'dominant-baseline': 'middle', text: st.code || st.id,
      }));
      g.appendChild(svg('text', {
        class: 'sch-label sch-label--station', x: at[0] - w / 2 + 10 + 34, y: at[1] + 1,
        'dominant-baseline': 'middle', text: name,
      }));
      g.appendChild(svg('title', { text: st.id + ' — ' + name }));
      g.setAttribute('tabindex', '0');
      gStations.appendChild(g);

      // Platforms: drawn ON their section, because that is where the train stops.
      const platformEls = new Map();
      for (const pf of (st.platforms || [])) {
        const sec = (topology.sections || []).find((x) => x.id === pf.section);
        if (!sec || !sec.geometry) continue;
        const pm = midOf(sec.geometry);
        const pg = svg('g', {
          class: 'sch-platform',
          dataset: { kind: 'platform', id: pf.id, section: pf.section, station: st.id },
        });
        pg.appendChild(svg('rect', {
          class: 'sch-platform__bar', x: pm.x - 34, y: pm.y + 7, width: 68, height: 7, rx: 2,
        }));
        pg.appendChild(svg('text', {
          class: 'sch-label sch-label--platform', x: pm.x, y: pm.y + 26,
          'text-anchor': 'middle', text: pf.name || pf.id,
        }));
        pg.appendChild(svg('title', { text: pf.id + ' — ' + (pf.name || '') + ' on ' + pf.section }));
        gStations.appendChild(pg);
        platformEls.set(String(pf.id), pg);
      }
      reg.stations.set(String(st.id), { g, def: st, platformEls, sections: sectionsByStation.get(st.id) || [] });
    }
  }

  function buildRoutes() {
    gRoutes.textContent = '';
    reg.routes.clear();
    for (const r of (topology.routes || [])) {
      const g = svg('g', {
        class: 'sch-route',
        dataset: { kind: 'route', id: r.id, state: '' },
      });
      for (const secId of (r.sections || [])) {
        const sec = (topology.sections || []).find((x) => x.id === secId);
        if (!sec || !sec.geometry) continue;
        g.appendChild(svg('polyline', { class: 'sch-route__glow', points: ptsAttr(sec.geometry) }));
      }
      g.appendChild(svg('title', { text: r.id + ' — ' + (r.name || '') }));
      gRoutes.appendChild(g);
      reg.routes.set(String(r.id), { g, def: r });
    }
  }

  function buildTrains(trains) {
    // Train markers are created once per train id seen, then only moved.
    for (const t of (trains || [])) {
      const id = String(firstOf(t, ['id', 'train_id'], ''));
      if (!id || reg.trains.has(id)) continue;
      const number = String(firstOf(t, ['number', 'name', 'id'], id));
      const w = Math.max(44, number.length * 7.4 + 16);
      const g = svg('g', {
        class: 'sch-train',
        dataset: { kind: 'train', id, status: '', exact: 'false' },
        transform: 'translate(-9999,-9999)',
      });
      const box = svg('rect', {
        class: 'sch-train__box', x: -w / 2, y: -11, width: w, height: 22, rx: 4,
      });
      g.appendChild(box);
      const label = svg('text', {
        class: 'sch-train__label', x: 0, y: 1,
        'text-anchor': 'middle', 'dominant-baseline': 'middle', text: number,
      });
      g.appendChild(label);
      const arrow = svg('text', {
        class: 'sch-train__arrow', x: w / 2 + 8, y: 1,
        'text-anchor': 'middle', 'dominant-baseline': 'middle', text: '',
      });
      g.appendChild(arrow);
      const title = svg('title', { text: id });
      g.appendChild(title);
      g.setAttribute('tabindex', '0');
      gTrains.appendChild(g);
      reg.trains.set(id, { g, box, label, arrow, title, w, number });
    }
  }

  function build() {
    if (!topology) return;
    const vb = (topology.meta && topology.meta.viewbox) || [0, 0, 1800, 480];
    base = { x: vb[0], y: vb[1], w: vb[2], h: vb[3] };
    view = { ...base };
    buildRoutes();
    buildSections();
    buildNodes();
    buildPoints();
    buildStations();
    buildSignals();
    gTrains.textContent = '';
    reg.trains.clear();
    lastWritten.clear();
    if (cfg.showToolbar) buildToolbar();
    if (cfg.showLegend) buildLegend();
    applyLayerClasses();
    applyView();
    root.dataset.detail = cfg.detail;
    const names = (topology.meta && topology.meta.network_name) || '';
    svgEl.setAttribute('aria-label', 'Schematic track diagram' + (names ? ' of ' + names : ''));
  }

  // ------------------------------------------------------------- live update
  function write(key, value, fn) {
    if (lastWritten.get(key) === value) return;
    lastWritten.set(key, value);
    fn(value);
  }

  function updateSections(sections) {
    for (const s of (sections || [])) {
      const id = String(firstOf(s, ['id', 'section_id'], ''));
      const entry = reg.sections.get(id);
      if (!entry) continue;
      const state = String(firstOf(s, ['state', 'status'], 'UNKNOWN')).toUpperCase();
      const occupant = firstOf(s, ['occupied_by', 'train_id', 'train'], null);
      write('sec:' + id + ':state', state, (v) => {
        entry.g.dataset.state = v;
        entry.stateSpan.textContent = ' ' + (SECTION_WORD[v] || v);
      });
      write('sec:' + id + ':occ', String(occupant || ''), (v) => {
        entry.title.textContent = id + ' — ' + (entry.def.name || '')
          + ' · ' + state + (v ? ' by ' + v : '');
        entry.g.dataset.occupant = v;
      });
      const faulted = state === 'FAULT' || state === 'UNKNOWN';
      write('sec:' + id + ':flt', String(faulted), (v) => { entry.g.dataset.faulted = v; });
    }
  }

  function updateSignals(signals) {
    for (const s of (signals || [])) {
      const id = String(firstOf(s, ['id', 'signal_id'], ''));
      const entry = reg.signals.get(id);
      if (!entry) continue;
      const aspect = String(firstOf(s, ['aspect', 'current_aspect'], 'DARK')).toUpperCase();
      const op = String(firstOf(s, ['op_state', 'operational_state', 'state'], '')).toUpperCase();
      write('sig:' + id + ':aspect', aspect, (v) => {
        entry.g.dataset.aspect = v;
        entry.letter.textContent = ASPECT_INITIAL[v] || '?';
      });
      write('sig:' + id + ':op', op, (v) => {
        entry.g.dataset.op = v;
        entry.g.dataset.faulted = String(v === 'FAILED' || v === 'COMMS_LOST' || aspect === 'FAULT');
      });
    }
  }

  function updatePoints(points) {
    for (const p of (points || [])) {
      const id = String(firstOf(p, ['id', 'point_id'], ''));
      const entry = reg.points.get(id);
      if (!entry) continue;
      const pos = String(firstOf(p, ['position', 'detected_position', 'state'], 'UNKNOWN')).toUpperCase();
      const lock = String(firstOf(p, ['lock', 'lock_state', 'locked'], '')).toUpperCase();
      write('pt:' + id + ':pos', pos, (v) => {
        entry.g.dataset.position = v;
        entry.letter.textContent = POINT_INITIAL[v] || '?';
      });
      write('pt:' + id + ':lock', lock, (v) => { entry.g.dataset.lock = v; });
      write('pt:' + id + ':flt', String(pos === 'UNKNOWN'), (v) => { entry.g.dataset.faulted = v; });
    }
  }

  function updateRoutes(routes) {
    const live = new Set();
    for (const r of (routes || [])) {
      const id = String(firstOf(r, ['id', 'route_id'], ''));
      const entry = reg.routes.get(id);
      if (!entry) continue;
      const state = String(firstOf(r, ['state', 'status'], '')).toUpperCase();
      write('rt:' + id + ':state', state, (v) => { entry.g.dataset.state = v; });
      if (ROUTE_LIVE.includes(state)) live.add(id);
    }
    // Routes not mentioned by this snapshot are cleared, so a released route stops glowing.
    for (const [id, entry] of reg.routes) {
      if (!(routes || []).some((r) => String(firstOf(r, ['id', 'route_id'], '')) === id)) {
        write('rt:' + id + ':state', '', (v) => { entry.g.dataset.state = v; });
      }
      write('rt:' + id + ':hl', String(highlightedRoute === id), (v) => { entry.g.dataset.highlight = v; });
    }
  }

  function trainPlacement(t) {
    const secId = String(firstOf(t, ['section', 'section_id', 'current_section', 'occupies_section'], '') || '');
    const entry = reg.sections.get(secId);
    if (!entry) return null;
    const rawOffset = firstOf(t, ['offset_m', 'position_m', 'section_offset_m', 'offset'], null);
    const len = Number(entry.def.length_m) || 0;
    let frac = 0.5;
    let exact = false;
    if (rawOffset !== null && len > 0) {
      frac = Math.max(0, Math.min(1, Number(rawOffset) / len));
      exact = Number.isFinite(frac);
      if (!exact) frac = 0.5;
    }
    const at = pointAtFraction(entry.points, frac);
    return { secId, at, exact, frac, len, rawOffset };
  }

  function updateTrains(trains) {
    buildTrains(trains);
    const seen = new Set();
    for (const t of (trains || [])) {
      const id = String(firstOf(t, ['id', 'train_id'], ''));
      const entry = reg.trains.get(id);
      if (!entry) continue;
      seen.add(id);
      const status = String(firstOf(t, ['status', 'state'], '')).toUpperCase();
      const dir = String(firstOf(t, ['direction', 'heading'], '')).toUpperCase();
      const place = trainPlacement(t);

      if (!place) {
        // No section reported: hide the marker rather than park it somewhere false.
        write('tr:' + id + ':xy', 'hidden', () => {
          entry.g.setAttribute('transform', 'translate(-9999,-9999)');
          entry.g.dataset.placed = 'false';
        });
      } else {
        // Lift the marker clear of the rail so the section line stays readable.
        const lift = place.at.y > base.h * 0.55 ? 24 : -24;
        const tx = Math.round(place.at.x * 10) / 10;
        const ty = Math.round((place.at.y + lift) * 10) / 10;
        write('tr:' + id + ':xy', tx + ',' + ty, () => {
          entry.g.setAttribute('transform', 'translate(' + tx + ',' + ty + ')');
          entry.g.dataset.placed = 'true';
        });
        write('tr:' + id + ':exact', String(place.exact), (v) => { entry.g.dataset.exact = v; });
        write('tr:' + id + ':label', (place.exact ? '' : '~') + entry.number,
          (v) => { entry.label.textContent = v; });
      }
      write('tr:' + id + ':status', status, (v) => { entry.g.dataset.status = v; });
      write('tr:' + id + ':dir', dir, (v) => {
        entry.arrow.textContent = v === 'EAST' ? '→' : (v === 'WEST' ? '←' : '');
        entry.g.dataset.direction = v;
      });
      const speed = firstOf(t, ['speed_kmh', 'speed'], null);
      write('tr:' + id + ':title',
        id + ' ' + status + (place ? ' on ' + place.secId : ' (no section reported)')
        + (speed === null ? '' : ' at ' + speed + ' km/h')
        + (place && !place.exact ? ' — offset within the section not reported' : ''),
        (v) => { entry.title.textContent = v; });
    }
    // A train the snapshot no longer lists is parked off-canvas, not deleted: the
    // element is reused if it comes back (e.g. after a scenario reset).
    for (const [id, entry] of reg.trains) {
      if (seen.has(id)) continue;
      write('tr:' + id + ':xy', 'gone', () => {
        entry.g.setAttribute('transform', 'translate(-9999,-9999)');
        entry.g.dataset.placed = 'false';
      });
    }
  }

  function update(state) {
    if (!topology || !state) return;
    if (state.sections) updateSections(state.sections);
    if (state.signals) updateSignals(state.signals);
    if (state.points) updatePoints(state.points);
    if (state.routes) updateRoutes(state.routes);
    if (state.trains) updateTrains(state.trains);
    // Station-level occupancy, derived only from section states the API sent.
    if (state.sections) {
      const byId = indexById(state.sections);
      for (const [stId, st] of reg.stations) {
        const states = (st.sections || []).map((s) => {
          const live = byId.get(String(s.id));
          return live ? String(firstOf(live, ['state', 'status'], 'UNKNOWN')).toUpperCase() : 'UNKNOWN';
        });
        const worst = states.includes('FAULT') ? 'FAULT'
          : states.includes('OCCUPIED') ? 'OCCUPIED'
          : states.includes('BLOCKED') ? 'BLOCKED'
          : states.includes('UNKNOWN') ? 'UNKNOWN' : 'CLEAR';
        write('st:' + stId + ':state', worst, (v) => { st.g.dataset.state = v; });
      }
    }
    const mode = state.mode ? String(state.mode).toUpperCase() : '';
    if (mode) root.dataset.mode = mode;
    noticeEl.textContent = state.paused === true
      ? 'Simulation paused — the diagram is showing the last state the SEC produced.'
      : '';
    noticeEl.dataset.on = state.paused === true ? 'true' : 'false';
  }

  // -------------------------------------------------------- layers/selection
  function applyLayerClasses() {
    for (const name of LAYERS) root.dataset['layer' + name[0].toUpperCase() + name.slice(1)] = String(layers[name]);
    root.dataset.isolateFaults = String(isolateFaults);
    root.dataset.hasSelection = String(!!selection);
  }

  function setLayer(name, on) {
    if (!(name in layers)) return;
    layers[name] = !!on;
    applyLayerClasses();
    emit('layers', { ...layers });
  }

  function toggleLayer(name) { setLayer(name, !layers[name]); }

  function setIsolateFaults(on) {
    isolateFaults = !!on;
    applyLayerClasses();
  }

  function elementFor(type, id) {
    const key = String(id);
    if (type === 'section') { const e = reg.sections.get(key); return e && e.g; }
    if (type === 'signal') { const e = reg.signals.get(key); return e && e.g; }
    if (type === 'point') { const e = reg.points.get(key); return e && e.g; }
    if (type === 'train') { const e = reg.trains.get(key); return e && e.g; }
    if (type === 'station') { const e = reg.stations.get(key); return e && e.g; }
    if (type === 'route') { const e = reg.routes.get(key); return e && e.g; }
    if (type === 'node') return reg.nodes.get(key) || null;
    if (type === 'platform') {
      for (const st of reg.stations.values()) {
        const p = st.platformEls.get(key);
        if (p) return p;
      }
    }
    return null;
  }

  function setSelection(sel, { silent = false } = {}) {
    svgEl.querySelectorAll('.is-selected').forEach((n) => n.classList.remove('is-selected'));
    selection = (sel && sel.type && sel.id != null) ? { type: sel.type, id: String(sel.id) } : null;
    if (selection) {
      const node = elementFor(selection.type, selection.id);
      if (node) node.classList.add('is-selected');
      // Selecting a section also lights the hit line, so thin lines stay visible.
      if (selection.type === 'section') {
        const e = reg.sections.get(selection.id);
        if (e && e.hit) e.hit.classList.add('is-selected');
      }
    }
    applyLayerClasses();
    if (!silent) emit('select', selection ? { ...selection, data: dataFor(selection) } : { type: 'background', id: null, data: null });
  }

  function dataFor(sel) {
    if (!sel) return null;
    const maps = {
      section: reg.sections, signal: reg.signals, point: reg.points,
      station: reg.stations, route: reg.routes,
    };
    const m = maps[sel.type];
    if (m) { const e = m.get(String(sel.id)); return e ? (e.def || null) : null; }
    return null;
  }

  function highlightRoute(routeId) {
    highlightedRoute = routeId ? String(routeId) : null;
    for (const [id, entry] of reg.routes) {
      entry.g.dataset.highlight = String(highlightedRoute === id);
    }
  }

  function focusOn(type, id) {
    const def = dataFor({ type, id });
    let target = null;
    if (type === 'section' && def && def.geometry) target = midOf(def.geometry);
    else if (def && def.at) target = { x: def.at[0], y: def.at[1] };
    else if (type === 'train') {
      const e = reg.trains.get(String(id));
      if (e) {
        const m = /translate\(([-\d.]+),([-\d.]+)\)/.exec(e.g.getAttribute('transform') || '');
        if (m) target = { x: Number(m[1]), y: Number(m[2]) };
      }
    }
    if (!target) return false;
    view.w = Math.min(view.w, base.w / 2.4);
    view.h = view.w * (base.h / base.w);
    view.x = target.x - view.w / 2;
    view.y = target.y - view.h / 2;
    clampView();
    applyView();
    return true;
  }

  // ------------------------------------------------------------ interactions
  function hitTarget(ev) {
    let node = ev.target;
    while (node && node !== svgEl) {
      if (node.dataset && node.dataset.kind) return node;
      node = node.parentNode;
    }
    return null;
  }

  let dragging = null;

  function wireInteractions() {
    svgEl.addEventListener('click', (ev) => {
      if (dragging && dragging.moved) return;
      const node = hitTarget(ev);
      if (!node) { setSelection(null); return; }
      setSelection({ type: node.dataset.kind, id: node.dataset.id });
    });

    svgEl.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      const node = hitTarget(ev);
      if (!node) return;
      ev.preventDefault();
      setSelection({ type: node.dataset.kind, id: node.dataset.id });
    });

    svgEl.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      const p = clientToSvg(ev);
      zoomTo(ev.deltaY < 0 ? 1.18 : 1 / 1.18, p.x, p.y);
    }, { passive: false });

    svgEl.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      dragging = { x: ev.clientX, y: ev.clientY, vx: view.x, vy: view.y, moved: false };
      svgEl.setPointerCapture(ev.pointerId);
    });
    svgEl.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      const r = svgEl.getBoundingClientRect();
      const scale = Math.min(r.width / view.w, r.height / view.h) || 1;
      const dx = (ev.clientX - dragging.x) / scale;
      const dy = (ev.clientY - dragging.y) / scale;
      if (Math.abs(dx) + Math.abs(dy) > 3) dragging.moved = true;
      if (!dragging.moved) return;
      root.dataset.panning = 'true';
      view.x = dragging.vx - dx;
      view.y = dragging.vy - dy;
      clampView();
      applyView();
    });
    const endDrag = (ev) => {
      if (!dragging) return;
      try { svgEl.releasePointerCapture(ev.pointerId); } catch (e) { /* already released */ }
      root.dataset.panning = 'false';
      setTimeout(() => { dragging = null; }, 0);
    };
    svgEl.addEventListener('pointerup', endDrag);
    svgEl.addEventListener('pointercancel', endDrag);
  }

  if (cfg.interactive) wireInteractions();
  if (cfg.onSelect) on('select', cfg.onSelect);
  if (topology) build();

  return {
    el: root,
    svg: svgEl,
    toolbarEl,
    legendEl,
    setTopology(next) { topology = next; build(); },
    update,
    setLayer,
    toggleLayer,
    getLayers() { return { ...layers }; },
    setSelection,
    getSelection() { return selection ? { ...selection } : null; },
    highlightRoute,
    setIsolateFaults,
    zoomIn() { zoomTo(1.35); },
    zoomOut() { zoomTo(1 / 1.35); },
    zoomTo,
    fit,
    panBy,
    focusOn,
    on,
    destroy() {
      for (const set of Object.values(subs)) set.clear();
      root.remove();
    },
  };
}

export default createSchematic;
