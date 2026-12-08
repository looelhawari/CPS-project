// infra/railway/occ/js/core/app.js (owner: WS3) — the shell bootstrap: nav, header, pages.
//
// WHY DYNAMIC IMPORTS IN A try/catch: WS3 owns 4 of the 11 pages and WS4 owns 7. If one
// of WS4's modules is missing or throws at import time, the operator must still get the
// other ten pages — a signalling console that goes blank because one tab failed to load
// is worse than one that says which tab is missing. So every page module is imported
// individually, failures are logged with the module path and the owner, and the left nav
// marks that entry "not loaded" in words.
//
// WHY THE HEADER AND THE STREAM LIVE HERE: the SSE connection and the global status
// header belong to the shell, not to a page, so navigating between pages never drops the
// stream or re-opens it. Pages subscribe to the same bus.

import { installHosts, toast } from './ui.mjs';
import { start as startRouter, PAGE_CATALOG, onChange } from './router.mjs';
import { subscribe, getState, getStatus, refreshState } from './bus.mjs';
import { createOpHeader } from './opheader.mjs';
import { loadTopology } from './topology.mjs';
import { occHealth } from './api.mjs';

// PAGE_CATALOG spells module paths relative to js/ (./pages/x.js) because that is how
// they read in the nav tooltip; this file lives in js/core/, hence the one hop up.
const PAGE_MODULES = PAGE_CATALOG.map((p) => ({
  id: p.id,
  owner: p.owner,
  module: p.module,
  specifier: '../' + p.module.replace(/^\.\//, ''),
}));

async function loadPages() {
  const failures = [];
  // Imported in parallel: a slow module must not delay the others.
  await Promise.all(PAGE_MODULES.map(async (p) => {
    try {
      await import(p.specifier);
    } catch (err) {
      failures.push({ ...p, err });
      console.warn(
        '[occ] page module "' + p.module + '" (owner ' + p.owner + ', route #/' + p.id + ') '
        + 'failed to load. The rest of the OCC is unaffected; that nav entry is marked '
        + '"not loaded".\n        reason: ' + (err && err.message ? err.message : err),
      );
    }
  }));
  return failures;
}

function wireHeader() {
  const header = createOpHeader({ mode: 'compact' });
  const slot = document.getElementById('topbar-status');
  if (slot) slot.replaceWith(header.el);

  subscribe('state', (state) => header.update(state, getStatus()));
  subscribe('status', (status) => header.update(getState(), status));
  header.update(getState(), getStatus());

  // The network name is topology, not state, so it is set once when it arrives.
  loadTopology()
    .then((topo) => {
      const name = topo && topo.meta && topo.meta.network_name;
      if (name) {
        header.setNetworkName(name);
        const sub = document.getElementById('brand-sub');
        if (sub) sub.textContent = name;
        document.title = 'OCC — ' + name;
      }
    })
    .catch(() => { /* the pages show the real error; the header simply keeps its default */ });

  return header;
}

function warnOnce(failures) {
  if (!failures.length) return;
  const names = failures.map((f) => f.id).join(', ');
  toast(
    failures.length + ' page module' + (failures.length > 1 ? 's' : '') + ' did not load: ' + names,
    {
      tone: 'warn',
      title: 'Some pages are unavailable',
      timeout: 0,
      detail: failures.map((f) => f.module + ' (' + f.owner + '): '
        + (f.err && f.err.message ? f.err.message : String(f.err))).join('\n'),
    },
  );
}

async function main() {
  installHosts();

  const failures = await loadPages();

  startRouter({
    host: document.getElementById('page-host'),
    navEl: document.getElementById('nav'),
    crumbEl: document.getElementById('crumbs'),
  });

  wireHeader();
  warnOnce(failures);

  onChange(({ id }) => { document.body.dataset.page = id; });

  // One honest, specific message if the OCC cannot reach the SEC at all. The pages each
  // render their own errorState; this only tells the operator WHICH hop is broken, which
  // is the question they will ask first.
  refreshState().catch(async (err) => {
    let hint = '';
    try {
      const h = await occHealth();
      hint = 'The OCC server itself is up (uptime ' + h.uptime_s + ' s, proxying to '
           + h.sec_base + '). The failure is between the OCC and the SEC.';
    } catch (e) {
      hint = 'The OCC server did not answer /occ-health either, so the problem is this '
           + 'container, not the SEC.';
    }
    toast(err && err.summary ? err.summary : String(err), {
      tone: 'critical', title: 'No live state', timeout: 0, detail: hint,
    });
  });

  console.info('[occ] shell ready. ' + (PAGE_CATALOG.length - failures.length) + ' of '
    + PAGE_CATALOG.length + ' page modules loaded.');
}

main().catch((err) => {
  console.error('[occ] the shell failed to start:', err);
  const host = document.getElementById('page-host');
  if (host) {
    host.textContent = '';
    const pre = document.createElement('pre');
    pre.className = 'state__detail';
    pre.textContent = 'The OCC shell failed to start: ' + (err && err.stack ? err.stack : err);
    host.appendChild(pre);
  }
});
