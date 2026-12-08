// infra/railway/occ/js/core/router.js (owner: WS3) — hash router, page registry, breadcrumbs.
//
// WHY A HASH ROUTER: the OCC is served as static files by a stdlib http.server behind
// an SSH-forwarded port (contract §2/§3). A path router would need every deep link to
// fall back to index.html on the server, and the server would have to guess which paths
// are app routes. A hash keeps every URL a single static GET of index.html and still
// gives operators shareable deep links like  #/trains?id=TR1001 .
//
// WHY A CATALOG: the left nav must list all 11 pages even before WS4's modules have
// loaded — and must stay honest if one of them fails to import, which is why
// PAGE_CATALOG is declared here and `registerPage` only fills in the behaviour. An
// unregistered page renders a visible "module not loaded" notice instead of a blank
// screen, with the module path to look at.
//
// EXPORTS
//   PAGE_CATALOG                 -> [{id, title, nav, icon, group, owner, module, aliases?}]
//                                   (frozen order — this IS the left nav)
//   registerPage(id, {title?, mount, unmount?, icon?})  -> registers behaviour for a catalog
//                                   id OR one of its aliases (simctl -> simulation)
//   canonicalId(id)              -> resolves an alias to its catalog id
//   start({host, navEl?, crumbEl?, titleEl?})           -> begin routing (reads location.hash)
//   navigate(id, params?)        -> change route (pushes a new hash)
//   replace(id, params?)         -> change route without a history entry
//   current()                    -> {id, params, title, registered}
//   onChange(fn)                 -> fn({id, params}) on every navigation; returns unsubscribe
//   breadcrumbs()                -> [{label, href}]
//   setSubCrumb(label)           -> add/replace a third breadcrumb (e.g. the selected train)
//   linkFor(id, params?)         -> "#/trains?id=TR1001"
//   isRegistered(id)             -> boolean
//
// mount(hostEl, ctx) is called with ctx = {params, id, navigate, setSubCrumb}. It may
// return a Promise. unmount() is called before the next page mounts and MUST release
// bus subscriptions and timers.

export const PAGE_CATALOG = Object.freeze([
  { id: 'overview',   title: 'Operations Overview',     nav: 'Overview',     icon: '▦', group: 'Operations',    owner: 'WS3', module: './pages/overview.js' },
  { id: 'network',    title: 'Network & Schematic Map', nav: 'Network map',  icon: '⌗', group: 'Operations',    owner: 'WS3', module: './pages/network.js' },
  { id: 'trains',     title: 'Trains',                  nav: 'Trains',       icon: '▶', group: 'Operations',    owner: 'WS3', module: './pages/trains.js' },
  { id: 'stations',   title: 'Stations & Platforms',    nav: 'Stations',     icon: '⌂', group: 'Operations',    owner: 'WS3', module: './pages/stations.js' },
  { id: 'signals',    title: 'Signals',                 nav: 'Signals',      icon: '●', group: 'Infrastructure', owner: 'WS4', module: './pages/signals.js' },
  { id: 'tracks',     title: 'Track Sections',          nav: 'Track & points', icon: '═', group: 'Infrastructure', owner: 'WS4', module: './pages/tracks.js' },
  { id: 'routes',     title: 'Routes & Interlocking',   nav: 'Routes',       icon: '⇄', group: 'Infrastructure', owner: 'WS4', module: './pages/routes.js' },
  { id: 'alarms',     title: 'Alarms & Events',         nav: 'Alarms',       icon: '⚠', group: 'Supervision',   owner: 'WS4', module: './pages/alarms.js' },
  { id: 'timeline',   title: 'Event Timeline',          nav: 'Timeline',     icon: '⏱', group: 'Supervision',   owner: 'WS4', module: './pages/timeline.js' },
  { id: 'simulation', title: 'Simulation Control',      nav: 'Simulation',   icon: '⚙', group: 'Supervision',   owner: 'WS4', module: './pages/simctl.js', aliases: ['simctl'] },
  { id: 'security',   title: 'Security & Audit',        nav: 'Security',     icon: '⚿', group: 'Supervision',   owner: 'WS4', module: './pages/security.js' },
]);

const DEFAULT_PAGE = 'overview';

// The route id in the URL is the canonical one (#/simulation), but a module may
// register under an alias — simctl.js calls registerPage('simctl'). Resolving here
// means neither side has to change, and #/simctl keeps working as a deep link.
export function canonicalId(id) {
  const key = String(id || '');
  if (PAGE_CATALOG.some((p) => p.id === key)) return key;
  const viaAlias = PAGE_CATALOG.find((p) => (p.aliases || []).includes(key));
  return viaAlias ? viaAlias.id : key;
}

const registry = new Map();          // id -> {title, mount, unmount, icon}
const listeners = new Set();
let hostEl = null;
let navEl = null;
let crumbEl = null;
let titleEl = null;
let active = null;                   // {id, params, def}
let subCrumb = null;
let started = false;

export function registerPage(rawId, def) {
  const id = canonicalId(rawId);
  const entry = PAGE_CATALOG.find((p) => p.id === id);
  if (!entry) {
    console.warn('[router] registerPage("' + id + '") is not in PAGE_CATALOG and will not appear in the nav.');
  }
  if (!def || typeof def.mount !== 'function') {
    throw new TypeError('registerPage("' + id + '"): def.mount must be a function');
  }
  registry.set(id, {
    title: def.title || (entry && entry.title) || id,
    icon: def.icon || (entry && entry.icon) || '□',
    mount: def.mount,
    unmount: typeof def.unmount === 'function' ? def.unmount : null,
  });
  renderNav();
  // A page that registers after the hash already pointed at it must still mount.
  if (started && active && active.id === id && active.pending) render();
  return true;
}

export function isRegistered(id) { return registry.has(id); }

function parseHash(hash) {
  const raw = String(hash || '').replace(/^#/, '');
  const clean = raw.replace(/^\/+/, '');
  if (!clean) return { id: DEFAULT_PAGE, params: {} };
  const [pathPart, queryPart] = clean.split('?');
  const id = canonicalId(pathPart.split('/')[0] || DEFAULT_PAGE);
  const params = {};
  if (queryPart) {
    for (const [k, v] of new URLSearchParams(queryPart).entries()) params[k] = v;
  }
  // A second path segment is treated as an id, so #/trains/TR1001 also works.
  const second = pathPart.split('/')[1];
  if (second && params.id === undefined) params.id = decodeURIComponent(second);
  return { id, params };
}

export function linkFor(id, params) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== null && v !== undefined && v !== '') qs.set(k, String(v));
  }
  const q = qs.toString();
  return '#/' + id + (q ? '?' + q : '');
}

export function navigate(id, params) {
  const target = linkFor(id, params);
  if (window.location.hash === target) { render(); return; }
  window.location.hash = target;
}

export function replace(id, params) {
  const target = linkFor(id, params);
  history.replaceState(null, '', window.location.pathname + window.location.search + target);
  render();
}

export function current() {
  if (!active) return null;
  return {
    id: active.id,
    params: { ...active.params },
    title: active.def ? active.def.title : (catalogEntry(active.id) || {}).title,
    registered: registry.has(active.id),
  };
}

export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function catalogEntry(id) { return PAGE_CATALOG.find((p) => p.id === id) || null; }

export function setSubCrumb(label) {
  subCrumb = label || null;
  renderCrumbs();
}

export function breadcrumbs() {
  const entry = active ? catalogEntry(active.id) : null;
  const crumbs = [{ label: 'OCC', href: linkFor(DEFAULT_PAGE) }];
  if (entry) {
    crumbs.push({ label: entry.group, href: null });
    crumbs.push({ label: entry.title, href: linkFor(entry.id) });
  } else if (active) {
    crumbs.push({ label: active.id, href: null });
  }
  if (subCrumb) crumbs.push({ label: subCrumb, href: null });
  return crumbs;
}

function renderCrumbs() {
  if (!crumbEl) return;
  crumbEl.textContent = '';
  const crumbs = breadcrumbs();
  crumbs.forEach((c, i) => {
    if (i > 0) {
      const sep = document.createElement('span');
      sep.className = 'crumbs__sep';
      sep.setAttribute('aria-hidden', 'true');
      sep.textContent = '›';
      crumbEl.appendChild(sep);
    }
    const node = document.createElement(c.href ? 'a' : 'span');
    node.className = 'crumbs__item' + (i === crumbs.length - 1 ? ' is-current' : '');
    if (c.href) node.setAttribute('href', c.href);
    node.textContent = c.label;
    crumbEl.appendChild(node);
  });
  if (titleEl) {
    const entry = active ? catalogEntry(active.id) : null;
    titleEl.textContent = entry ? entry.title : (active ? active.id : '');
  }
}

function renderNav() {
  if (!navEl) return;
  navEl.textContent = '';
  const groups = [];
  for (const p of PAGE_CATALOG) {
    let g = groups.find((x) => x.name === p.group);
    if (!g) { g = { name: p.group, items: [] }; groups.push(g); }
    g.items.push(p);
  }
  for (const g of groups) {
    const section = document.createElement('div');
    section.className = 'nav__group';
    const h = document.createElement('div');
    h.className = 'nav__grouptitle';
    h.textContent = g.name;
    section.appendChild(h);
    for (const p of g.items) {
      const a = document.createElement('a');
      const loaded = registry.has(p.id);
      a.className = 'nav__item'
        + (active && active.id === p.id ? ' is-active' : '')
        + (loaded ? '' : ' is-unloaded');
      a.setAttribute('href', linkFor(p.id));
      a.title = loaded
        ? p.title
        : p.title + ' — module ' + p.module + ' (' + p.owner + ') is not loaded yet';
      const icon = document.createElement('span');
      icon.className = 'nav__icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = p.icon;
      const label = document.createElement('span');
      label.className = 'nav__label';
      label.textContent = p.nav;
      a.appendChild(icon);
      a.appendChild(label);
      if (!loaded) {
        const flag = document.createElement('span');
        flag.className = 'nav__flag';
        flag.textContent = 'not loaded';
        a.appendChild(flag);
      }
      section.appendChild(a);
    }
    navEl.appendChild(section);
  }
}

function missingModuleNotice(entry, id) {
  const wrap = document.createElement('div');
  wrap.className = 'state state--error';
  const h = document.createElement('div');
  h.className = 'state__msg';
  h.textContent = entry ? 'The "' + entry.title + '" page module is not loaded' : 'Unknown page: ' + id;
  const pre = document.createElement('pre');
  pre.className = 'state__detail';
  pre.textContent = entry
    ? 'Expected ' + entry.module + ' to call registerPage("' + id + '", ...).\n'
      + 'Owner: ' + entry.owner + '. The console logs the import error.\n'
      + 'The rest of the OCC is unaffected.'
    : 'No page with id "' + id + '" exists in PAGE_CATALOG.';
  wrap.appendChild(h);
  wrap.appendChild(pre);
  return wrap;
}

let unmountCurrent = null;

function render() {
  if (!hostEl) return;
  const { id, params } = parseHash(window.location.hash);
  const entry = catalogEntry(id);
  const def = registry.get(id) || null;
  const sameRoute = active && active.id === id;

  if (!sameRoute) subCrumb = null;

  if (unmountCurrent) {
    try { unmountCurrent(); } catch (err) { console.error('[router] unmount of the previous page threw:', err); }
    unmountCurrent = null;
  }

  active = { id, params, def, pending: !def };
  hostEl.textContent = '';
  hostEl.scrollTop = 0;
  renderNav();
  renderCrumbs();

  if (!def) {
    hostEl.appendChild(missingModuleNotice(entry, id));
  } else {
    const ctx = { params: { ...params }, id, navigate, setSubCrumb };
    try {
      const result = def.mount(hostEl, ctx);
      unmountCurrent = def.unmount || null;
      if (result && typeof result.catch === 'function') {
        result.catch((err) => {
          console.error('[router] page "' + id + '" failed while mounting:', err);
          const pre = document.createElement('pre');
          pre.className = 'state__detail';
          pre.textContent = 'Page "' + id + '" threw while mounting: ' + (err && err.message ? err.message : err);
          hostEl.appendChild(pre);
        });
      }
    } catch (err) {
      console.error('[router] page "' + id + '" threw on mount:', err);
      const pre = document.createElement('pre');
      pre.className = 'state__detail';
      pre.textContent = 'Page "' + id + '" threw on mount: ' + (err && err.message ? err.message : err);
      hostEl.appendChild(pre);
    }
  }

  for (const fn of Array.from(listeners)) {
    try { fn({ id, params: { ...params } }); } catch (err) { console.error('[router] onChange listener threw:', err); }
  }
}

export function start(opts = {}) {
  hostEl = opts.host || document.getElementById('page-host');
  navEl = opts.navEl || document.getElementById('nav');
  crumbEl = opts.crumbEl || document.getElementById('crumbs');
  titleEl = opts.titleEl || null;
  if (!hostEl) throw new Error('router.start: no host element');
  started = true;
  window.addEventListener('hashchange', render);
  if (!window.location.hash) {
    history.replaceState(null, '', window.location.pathname + window.location.search + linkFor(DEFAULT_PAGE));
  }
  renderNav();
  render();
}

export default {
  PAGE_CATALOG, registerPage, canonicalId, start, navigate, replace, current,
  onChange, breadcrumbs, setSubCrumb, linkFor, isRegistered,
};
