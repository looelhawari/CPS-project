// infra/railway/occ/js/core/ui.js (owner: WS3) — the OCC component kit. WS4 codes against this.
//
// WHY: eleven pages built by two workstreams will only look like one control room if
// there is one source of components. The kit is deliberately tiny and DOM-first (no
// virtual DOM, no templating language) because contract §3 forbids a build step —
// everything here must run unmodified from a static file server.
//
// Two rules are enforced BY the components, not by reviewers:
//  * statusBadge always renders the text label (contract §9: never colour alone).
//  * loadingState / emptyState / errorState exist so a page never has to invent a
//    number to fill a gap. errorState shows the real error text and offers Retry.
//
// ===========================================================================
// EXPORT SIGNATURES  (stable — WS4 depends on these)
// ===========================================================================
// el(tag, attrs?, children?) -> HTMLElement
//     attrs: {class|className, text, html, title, dataset:{}, style:{}, on:{click:fn},
//             <any other>: attribute}. children: Node | string | array | null.
//
// statusBadge(kindOrOpts, value?) -> HTMLElement
//     statusBadge('section', 'OCCUPIED')        // first arg is a known enum kind
//     statusBadge('Occupied', 'crit')           // first arg is a LABEL, second a tone
//     statusBadge({label:'Connected', tone:'ok', icon:'OK', title?, size?:'sm'})
//     Tones: ok | info | warn | danger | critical | neutral | unknown | active.
//     'crit', 'idle' and 'error' are accepted as aliases (see fmt.normalizeTone).
//     Always renders icon + TEXT LABEL.
//
// kpiCard({label, value, unit?, tone?, icon?, hint?, sub?, onClick?}) ->
//     {el, update({value?, unit?, tone?, sub?, hint?})}
//
// dataTable({columns, rows?, rowKey?, onRowClick?, searchable?, searchPlaceholder?,
//            filters?, sort?, emptyMessage?, dense?, maxHeight?, caption?,
//            footer?, selectedKey?}) ->
//     {el, update(rows), setRows(rows), getVisibleRows(), setFilter(id, value),
//      setSearch(q), setSort(colId, dir), setSelected(key), getState(), destroy()}
//     columns: [{id, label, get?(row), render?(row)->Node|string, sortable?=true,
//                align?:'left'|'right'|'center', width?, title?, className?}]
//                `key` is accepted as a synonym for `id`.
//     rowKey: (row)->string (default row.id).
//     filters: [{id, label, options:[{value,label}], get?(row), value?}]
//              a filter value of '' means "all".
//     sort: {col, dir:'asc'|'desc'}
//
// detailPanel({title?, subtitle?, badges?, sections?, actions?, onClose?, footer?,
//              empty?}) ->
//     {el, update(cfgOrNull), setEmpty(nodeOrText), destroy()}
//     sections: [{title?, rows?:[[label, valueNodeOrText]], body?:Node, note?}]
//     body / content: a single Node, as a shorthand for sections:[{body}]
//     actions:  [{label, onClick, tone?, disabled?, title?}]
//     badges:   HTMLElement[] (use statusBadge)
//     update(null) returns the panel to its empty state.
//
// toast(message, {tone?, title?, timeout?=6000, detail?, actions?}) -> {dismiss(), el}
//     toast(message, 'warn') is accepted too: a string second argument is the tone.
//     tone 'critical'|'danger' sticks until dismissed (timeout: 0 also sticks).
//
// confirmDialog({title, message?, detail?, confirmLabel?='Confirm',
//                cancelLabel?='Cancel', tone?='warn', requireText?}) -> Promise<boolean>
//
// loadingState(message?) -> HTMLElement
// emptyState(message, {hint?, icon?}) -> HTMLElement
// errorState(errorOrMessage, {title?, onRetry?, hint?}) -> HTMLElement
//
// tabs({tabs:[{id,label,badge?,title?}], active?, onChange?}) ->
//     {el, setActive(id), getActive(), setBadge(id, value), setTabs(list)}
//
// filterBar({fields, onChange?, onReset?, compact?}) ->
//     {el, values(), set(id, value), reset(), setOptions(id, options), field(id)}
//     fields: [{id, label, type:'select'|'search'|'toggle'|'segmented',
//               options?:[{value,label}], value?, placeholder?, title?}]
//     onChange(values, changedId) fires on every change.
//
// card({title?, subtitle?, actions?, body?, className?}) -> {el, body, setBody(node)}
// kvList(pairs, {className?}) -> HTMLElement   pairs: [[label, valueNodeOrText, title?]]
// button({label, onClick, tone?, disabled?, title?, icon?, size?}) -> HTMLButtonElement
// countPills(counts, {onClick?}) -> HTMLElement    counts: [[label, n, tone]]
// installHosts() -> ensures the toast + dialog hosts exist (index.html already has them)
// clear(node) -> node, emptied
// ===========================================================================

import { enumInfo, normalizeTone, toneIcon, ENUM_KINDS, DASH, missing } from './fmt.mjs';

// ----------------------------------------------------------------- DOM helper
export function el(tag, attrs = {}, children = null) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class' || k === 'className') node.className = v;
    else if (k === 'text') node.textContent = String(v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'style') Object.assign(node.style, v);
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
    else if (k === 'tabIndex') node.tabIndex = v;
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, String(v));
  }
  append(node, children);
  return node;
}

function append(parent, children) {
  if (children === null || children === undefined) return parent;
  if (Array.isArray(children)) { children.forEach((c) => append(parent, c)); return parent; }
  if (children instanceof Node) { parent.appendChild(children); return parent; }
  parent.appendChild(document.createTextNode(String(children)));
  return parent;
}

export function clear(node) {
  while (node && node.firstChild) node.removeChild(node.firstChild);
  return node;
}

function asNode(v) {
  if (v instanceof Node) return v;
  if (missing(v)) return document.createTextNode(DASH);
  return document.createTextNode(String(v));
}

// -------------------------------------------------------------- statusBadge
export function statusBadge(kindOrOpts, value) {
  let label, tone, icon, title, size;
  if (typeof kindOrOpts === 'string' && ENUM_KINDS.includes(kindOrOpts)) {
    const info = enumInfo(kindOrOpts, value);
    label = info.label;
    tone = info.tone;
    icon = info.icon;
    title = info.known
      ? kindOrOpts + ' = ' + info.value
      : 'value "' + info.value + '" is not in the frozen enum for ' + kindOrOpts;
  } else if (typeof kindOrOpts === 'string') {
    // (label, tone) form. Either the caller already resolved the label, or the first
    // argument is a bare enum VALUE — enumInfo finds it across the tables either way,
    // so the badge still gets a proper icon instead of a blank one.
    const guess = enumInfo(kindOrOpts);
    label = guess.known ? guess.label : kindOrOpts;
    tone = value === undefined ? guess.tone : normalizeTone(value);
    icon = guess.known ? guess.icon : toneIcon(tone);
    title = guess.known ? guess.kind + ' = ' + guess.value : undefined;
  } else {
    const o = kindOrOpts || {};
    label = o.label == null ? DASH : o.label;
    tone = normalizeTone(o.tone);
    icon = o.icon == null ? toneIcon(tone) : o.icon;
    title = o.title;
    size = o.size;
  }
  const badge = el('span', {
    class: 'badge badge--' + tone + (size === 'sm' ? ' badge--sm' : ''),
    title: title || undefined,
  });
  if (icon) badge.appendChild(el('span', { class: 'badge__icon', text: icon, 'aria-hidden': 'true' }));
  // The text label is NOT optional — contract §9.
  badge.appendChild(el('span', { class: 'badge__label', text: label }));
  return badge;
}

// ------------------------------------------------------------------ kpiCard
export function kpiCard(cfg = {}) {
  const valueEl = el('div', { class: 'kpi__value' });
  const unitEl = el('span', { class: 'kpi__unit' });
  const subEl = el('div', { class: 'kpi__sub' });
  const root = el(cfg.onClick ? 'button' : 'div', {
    class: 'kpi kpi--' + normalizeTone(cfg.tone) + (cfg.onClick ? ' kpi--clickable' : ''),
    type: cfg.onClick ? 'button' : undefined,
    title: cfg.hint || cfg.title || undefined,
    on: cfg.onClick ? { click: cfg.onClick } : undefined,
  }, [
    el('div', { class: 'kpi__head' }, [
      cfg.icon ? el('span', { class: 'kpi__icon', text: cfg.icon, 'aria-hidden': 'true' }) : null,
      el('span', { class: 'kpi__label', text: cfg.label == null ? DASH : cfg.label }),
    ]),
    el('div', { class: 'kpi__valuerow' }, [valueEl, unitEl]),
    subEl,
  ]);

  function update(next = {}) {
    if ('value' in next) {
      valueEl.textContent = missing(next.value) ? DASH : String(next.value);
      valueEl.classList.toggle('kpi__value--missing', missing(next.value));
    }
    if ('unit' in next) unitEl.textContent = next.unit || '';
    if ('tone' in next) {
      root.className = 'kpi kpi--' + normalizeTone(next.tone) + (cfg.onClick ? ' kpi--clickable' : '');
    }
    if ('sub' in next) {
      clear(subEl);
      if (!missing(next.sub)) subEl.appendChild(asNode(next.sub));
    }
    if ('hint' in next && next.hint) root.title = next.hint;
  }
  update({ value: cfg.value, unit: cfg.unit, sub: cfg.sub });
  return { el: root, update };
}

// ---------------------------------------------------------------- dataTable
export function dataTable(cfg = {}) {
  const columns = (cfg.columns || []).map((c) => {
    const cid = c.id != null ? c.id : c.key;     // `key` is WS4's spelling of `id`
    return {
      sortable: true,
      align: 'left',
      ...c,
      id: cid,
      get: c.get || ((row) => (row == null ? null : row[cid])),
    };
  });
  const rowKey = cfg.rowKey || ((row) => (row && (row.id != null ? row.id : row.key)));
  const filters = (cfg.filters || []).map((f) => ({ value: '', ...f }));

  const state = {
    rows: Array.isArray(cfg.rows) ? cfg.rows.slice() : [],
    search: '',
    sort: cfg.sort ? { ...cfg.sort } : null,
    filterValues: Object.fromEntries(filters.map((f) => [f.id, f.value || ''])),
    selected: cfg.selectedKey == null ? null : String(cfg.selectedKey),
  };

  const searchInput = cfg.searchable === false ? null : el('input', {
    class: 'table__search',
    type: 'search',
    placeholder: cfg.searchPlaceholder || 'Search…',
    'aria-label': cfg.searchPlaceholder || 'Search this table',
    on: { input: (ev) => { state.search = ev.target.value.trim().toLowerCase(); render(); } },
  });

  const countEl = el('span', { class: 'table__count' });
  const filterEls = filters.map((f) => el('label', { class: 'table__filter' }, [
    el('span', { class: 'table__filterlabel', text: f.label }),
    el('select', {
      'aria-label': f.label,
      on: { change: (ev) => { state.filterValues[f.id] = ev.target.value; render(); } },
    }, [{ value: '', label: 'All' }].concat(f.options || []).map((o) => el('option', {
      value: o.value, text: o.label, selected: o.value === (f.value || '') || undefined,
    }))),
  ]));

  const toolbar = el('div', { class: 'table__toolbar' },
    [searchInput, ...filterEls, countEl].filter(Boolean));

  const headRow = el('tr');
  const thead = el('thead', {}, headRow);
  const tbody = el('tbody');
  const table = el('table', { class: 'table' + (cfg.dense ? ' table--dense' : '') }, [
    cfg.caption ? el('caption', { text: cfg.caption }) : null, thead, tbody,
  ]);
  const scroller = el('div', { class: 'table__scroll' }, table);
  if (cfg.maxHeight) {
    scroller.style.maxHeight = typeof cfg.maxHeight === 'number' ? cfg.maxHeight + 'px' : cfg.maxHeight;
  }
  const root = el('div', { class: 'table__wrap' }, [toolbar, scroller, cfg.footer || null]);

  columns.forEach((c) => {
    const th = el('th', {
      class: 'th th--' + c.align + (c.sortable ? ' th--sortable' : '') + (c.className ? ' ' + c.className : ''),
      scope: 'col',
      title: c.title || undefined,
      style: c.width ? { width: typeof c.width === 'number' ? c.width + 'px' : c.width } : undefined,
    }, [
      el('span', { text: c.label }),
      c.sortable ? el('span', { class: 'th__arrow', 'aria-hidden': 'true' }) : null,
    ]);
    if (c.sortable) {
      th.tabIndex = 0;
      const toggle = () => {
        const cur = state.sort;
        state.sort = (cur && cur.col === c.id)
          ? { col: c.id, dir: cur.dir === 'asc' ? 'desc' : 'asc' }
          : { col: c.id, dir: 'asc' };
        render();
      };
      th.addEventListener('click', toggle);
      th.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(); }
      });
    }
    headRow.appendChild(th);
  });

  function searchText(row) {
    return columns.map((c) => {
      const v = c.get(row);
      if (v instanceof Node) return v.textContent || '';
      return missing(v) ? '' : String(v);
    }).join(' \u0001 ').toLowerCase();
  }

  function visible() {
    let out = state.rows.slice();
    for (const f of filters) {
      const want = state.filterValues[f.id];
      if (!want) continue;
      const get = f.get || ((row) => row[f.id]);
      out = out.filter((row) => String(get(row)) === String(want));
    }
    if (state.search) {
      const needles = state.search.split(/\s+/).filter(Boolean);
      out = out.filter((row) => {
        const hay = searchText(row);
        return needles.every((n) => hay.includes(n));
      });
    }
    if (state.sort) {
      const col = columns.find((c) => c.id === state.sort.col);
      if (col) {
        const dir = state.sort.dir === 'desc' ? -1 : 1;
        out.sort((a, b) => {
          const av = col.get(a);
          const bv = col.get(b);
          const an = missing(av);
          const bn = missing(bv);
          if (an && bn) return 0;
          if (an) return 1;                     // missing values always sort last
          if (bn) return -1;
          const ax = av instanceof Node ? av.textContent : av;
          const bx = bv instanceof Node ? bv.textContent : bv;
          if (typeof ax === 'number' && typeof bx === 'number') return (ax - bx) * dir;
          const as = String(ax);
          const bs = String(bx);
          const anum = Number(as);
          const bnum = Number(bs);
          if (as !== '' && bs !== '' && !Number.isNaN(anum) && !Number.isNaN(bnum)) {
            return (anum - bnum) * dir;
          }
          return as.localeCompare(bs, undefined, { numeric: true }) * dir;
        });
      }
    }
    return out;
  }

  let lastVisible = [];

  function render() {
    headRow.querySelectorAll('th').forEach((th, i) => {
      const c = columns[i];
      const active = state.sort && state.sort.col === c.id;
      th.setAttribute('aria-sort', active ? (state.sort.dir === 'asc' ? 'ascending' : 'descending') : 'none');
      const arrow = th.querySelector('.th__arrow');
      if (arrow) arrow.textContent = active ? (state.sort.dir === 'asc' ? '▲' : '▼') : '';
    });

    const rows = visible();
    lastVisible = rows;
    const scrollTop = scroller.scrollTop;
    clear(tbody);

    if (rows.length === 0) {
      tbody.appendChild(el('tr', {}, el('td', {
        class: 'table__empty', colspan: String(columns.length || 1),
      }, state.rows.length === 0
        ? (cfg.emptyMessage || 'No rows supplied by the API.')
        : 'No rows match the current search or filters.')));
    } else {
      for (const row of rows) {
        const key = rowKey(row);
        const tr = el('tr', {
          class: (state.selected != null && String(key) === state.selected ? 'is-selected' : '')
               + (cfg.onRowClick ? ' is-clickable' : ''),
          dataset: { key: key == null ? '' : String(key) },
          tabIndex: cfg.onRowClick ? 0 : undefined,
        });
        for (const c of columns) {
          const td = el('td', { class: 'td td--' + c.align + (c.className ? ' ' + c.className : '') });
          td.appendChild(asNode(c.render ? c.render(row) : c.get(row)));
          tr.appendChild(td);
        }
        if (cfg.onRowClick) {
          const fire = () => {
            state.selected = key == null ? null : String(key);
            render();
            cfg.onRowClick(row, key);
          };
          tr.addEventListener('click', fire);
          tr.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); fire(); }
          });
        }
        tbody.appendChild(tr);
      }
    }
    countEl.textContent = rows.length === state.rows.length
      ? rows.length + (rows.length === 1 ? ' row' : ' rows')
      : rows.length + ' of ' + state.rows.length + ' rows';
    scroller.scrollTop = scrollTop;
  }

  render();

  return {
    el: root,
    update(rows) { if (Array.isArray(rows)) state.rows = rows.slice(); render(); },
    setRows(rows) { state.rows = Array.isArray(rows) ? rows.slice() : []; render(); },
    getVisibleRows() { return lastVisible.slice(); },
    setFilter(id, value) {
      state.filterValues[id] = value == null ? '' : String(value);
      const idx = filters.findIndex((f) => f.id === id);
      if (idx >= 0) {
        const sel = filterEls[idx].querySelector('select');
        if (sel) sel.value = state.filterValues[id];
      }
      render();
    },
    setSearch(q) {
      state.search = String(q || '').trim().toLowerCase();
      if (searchInput) searchInput.value = q || '';
      render();
    },
    setSort(col, dir) { state.sort = col ? { col, dir: dir || 'asc' } : null; render(); },
    setSelected(key) { state.selected = key == null ? null : String(key); render(); },
    getState() {
      return {
        search: state.search,
        sort: state.sort ? { ...state.sort } : null,
        filters: { ...state.filterValues },
        selected: state.selected,
      };
    },
    destroy() { root.remove(); },
  };
}

// --------------------------------------------------------------- detailPanel
export function detailPanel(cfg = {}) {
  const titleEl = el('h3', { class: 'panel__title' });
  const subEl = el('div', { class: 'panel__subtitle' });
  const badgeEl = el('div', { class: 'panel__badges' });
  const bodyEl = el('div', { class: 'panel__body' });
  const actionsEl = el('div', { class: 'panel__actions' });
  const footerEl = el('div', { class: 'panel__footer' });
  const closeBtn = el('button', {
    class: 'panel__close', type: 'button', title: 'Close the details panel',
    'aria-label': 'Close details', text: '✕',
    on: { click: () => { if (cfg.onClose) cfg.onClose(); } },
  });
  const root = el('aside', { class: 'panel' }, [
    el('div', { class: 'panel__head' }, [
      el('div', { class: 'panel__headtext' }, [titleEl, subEl]),
      cfg.onClose ? closeBtn : null,
    ]),
    badgeEl, actionsEl, bodyEl, footerEl,
  ]);

  let emptyNode = cfg.empty
    ? asNode(cfg.empty)
    : emptyState('Select an asset on the map or in a table to see its details.');

  function renderEmpty() {
    titleEl.textContent = cfg.title || 'Details';
    subEl.textContent = '';
    clear(badgeEl);
    clear(actionsEl);
    clear(footerEl);
    clear(bodyEl).appendChild(emptyNode);
    root.classList.add('panel--empty');
  }

  function update(next) {
    if (!next) { renderEmpty(); return; }
    // body/content shorthand: one unnamed section holding a caller-built node.
    if (!next.sections && (next.body || next.content)) {
      next = { ...next, sections: [{ body: next.body || next.content }] };
    }
    root.classList.remove('panel--empty');
    titleEl.textContent = next.title == null ? DASH : next.title;
    subEl.textContent = next.subtitle == null ? '' : next.subtitle;

    clear(badgeEl);
    (next.badges || []).forEach((b) => badgeEl.appendChild(b instanceof Node ? b : asNode(b)));

    clear(actionsEl);
    (next.actions || []).forEach((a) => actionsEl.appendChild(button(a)));

    clear(bodyEl);
    for (const s of (next.sections || [])) {
      if (!s) continue;
      const block = el('section', { class: 'panel__section' });
      if (s.title) block.appendChild(el('h4', { class: 'panel__sectiontitle', text: s.title }));
      if (s.rows && s.rows.length) block.appendChild(kvList(s.rows));
      if (s.body) block.appendChild(asNode(s.body));
      if (s.note) block.appendChild(el('p', { class: 'panel__note', text: s.note }));
      bodyEl.appendChild(block);
    }
    clear(footerEl);
    if (next.footer) footerEl.appendChild(asNode(next.footer));
  }

  if (cfg.sections || cfg.body || cfg.content || (cfg.title && cfg.badges)) update(cfg);
  else renderEmpty();

  return {
    el: root,
    update,
    setEmpty(node) {
      emptyNode = asNode(node);
      if (root.classList.contains('panel--empty')) renderEmpty();
    },
    destroy() { root.remove(); },
  };
}

// ---------------------------------------------------------------------- toast
function hostFor(id, cls) {
  let host = document.getElementById(id);
  if (!host) {
    host = el('div', { id, class: cls });
    document.body.appendChild(host);
  }
  return host;
}

export function installHosts() {
  hostFor('toast-host', 'toast-host');
  hostFor('dialog-host', 'dialog-host');
}

export function toast(message, opts = {}) {
  const host = hostFor('toast-host', 'toast-host');
  // toast(msg, 'warn') and toast(msg, {tone:'warn'}) both work.
  if (typeof opts === 'string') opts = { tone: opts };
  const tone = normalizeTone(opts.tone || 'info');
  const sticky = opts.timeout === 0 || tone === 'critical' || tone === 'danger';
  const node = el('div', { class: 'toast toast--' + tone, role: 'alert' });
  const close = el('button', {
    class: 'toast__close', type: 'button', text: '✕', 'aria-label': 'Dismiss',
  });
  node.appendChild(close);
  if (opts.title) node.appendChild(el('div', { class: 'toast__title', text: opts.title }));
  node.appendChild(el('div', { class: 'toast__msg' }, asNode(message)));
  if (opts.detail) node.appendChild(el('pre', { class: 'toast__detail', text: String(opts.detail) }));
  if (opts.actions && opts.actions.length) {
    node.appendChild(el('div', { class: 'toast__actions' },
      opts.actions.map((a) => button({ ...a, size: 'sm' }))));
  }
  host.appendChild(node);

  let timer = null;
  function dismiss() {
    if (timer) clearTimeout(timer);
    node.classList.add('toast--out');
    setTimeout(() => node.remove(), 180);
  }
  close.addEventListener('click', dismiss);
  if (!sticky) timer = setTimeout(dismiss, opts.timeout == null ? 6000 : opts.timeout);
  return { dismiss, el: node };
}

// ------------------------------------------------------------- confirmDialog
export function confirmDialog(cfg = {}) {
  return new Promise((resolve) => {
    const host = hostFor('dialog-host', 'dialog-host');
    const tone = normalizeTone(cfg.tone || 'warn');
    let typed = null;

    const confirmBtn = button({
      label: cfg.confirmLabel || 'Confirm',
      tone,
      onClick: () => finish(true),
    });
    if (cfg.requireText) confirmBtn.disabled = true;

    if (cfg.requireText) {
      typed = el('input', {
        class: 'dialog__confirminput', type: 'text', autocomplete: 'off',
        placeholder: 'type ' + cfg.requireText + ' to confirm',
        'aria-label': 'Type ' + cfg.requireText + ' to confirm',
        on: {
          input: (ev) => { confirmBtn.disabled = ev.target.value.trim() !== cfg.requireText; },
        },
      });
    }

    const box = el('div', { class: 'dialog dialog--' + tone, role: 'dialog', 'aria-modal': 'true' }, [
      el('h3', { class: 'dialog__title', text: cfg.title || 'Confirm' }),
      (cfg.message || cfg.body) ? el('p', { class: 'dialog__msg', text: cfg.message || cfg.body }) : null,
      cfg.detail ? el('pre', { class: 'dialog__detail', text: String(cfg.detail) }) : null,
      typed,
      el('div', { class: 'dialog__actions' }, [
        button({ label: cfg.cancelLabel || 'Cancel', tone: 'neutral', onClick: () => finish(false) }),
        confirmBtn,
      ]),
    ]);
    const overlay = el('div', { class: 'dialog__overlay' }, box);

    let done = false;
    function onKey(ev) {
      if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
    }
    function finish(value) {
      if (done) return;
      done = true;
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(value);
    }
    overlay.addEventListener('click', (ev) => { if (ev.target === overlay) finish(false); });
    document.addEventListener('keydown', onKey, true);
    host.appendChild(overlay);
    (typed || confirmBtn).focus();
  });
}

// ------------------------------------------------------------------- states
export function loadingState(message) {
  return el('div', { class: 'state state--loading', role: 'status' }, [
    el('div', { class: 'state__spinner', 'aria-hidden': 'true' }),
    el('div', { class: 'state__msg', text: message || 'Waiting for the first state from the SEC…' }),
  ]);
}

export function emptyState(message, opts = {}) {
  return el('div', { class: 'state state--empty' }, [
    el('div', { class: 'state__icon', text: opts.icon || '○', 'aria-hidden': 'true' }),
    el('div', { class: 'state__msg', text: message || 'Nothing to show.' }),
    opts.hint ? el('div', { class: 'state__hint', text: opts.hint }) : null,
  ]);
}

export function errorState(error, opts = {}) {
  const msg = error && error.summary
    ? error.summary
    : (error && error.message ? error.message : String(error || 'Unknown error'));
  return el('div', { class: 'state state--error', role: 'alert' }, [
    el('div', { class: 'state__icon', text: '⚠', 'aria-hidden': 'true' }),
    el('div', { class: 'state__msg', text: opts.title || 'Cannot read from the SEC' }),
    el('pre', { class: 'state__detail', text: msg }),
    opts.hint ? el('div', { class: 'state__hint', text: opts.hint }) : null,
    opts.onRetry
      ? el('div', { class: 'state__actions' }, button({ label: 'Retry', tone: 'info', onClick: opts.onRetry }))
      : null,
  ]);
}

// --------------------------------------------------------------------- tabs
export function tabs(cfg = {}) {
  let list = (cfg.tabs || []).slice();
  let active = cfg.active || (list[0] && list[0].id) || null;
  const root = el('div', { class: 'tabs', role: 'tablist' });

  function render() {
    clear(root);
    for (const t of list) {
      root.appendChild(el('button', {
        class: 'tabs__tab' + (t.id === active ? ' is-active' : ''),
        type: 'button', role: 'tab', title: t.title || undefined,
        'aria-selected': t.id === active ? 'true' : 'false',
        on: {
          click: () => {
            if (t.id === active) return;
            active = t.id;
            render();
            if (cfg.onChange) cfg.onChange(t.id);
          },
        },
      }, [
        el('span', { text: t.label }),
        (t.badge !== undefined && t.badge !== null && t.badge !== '')
          ? el('span', { class: 'tabs__badge', text: String(t.badge) })
          : null,
      ]));
    }
  }
  render();
  return {
    el: root,
    setActive(id) { if (list.some((t) => t.id === id)) { active = id; render(); } },
    getActive() { return active; },
    setBadge(id, value) {
      const t = list.find((x) => x.id === id);
      if (t) { t.badge = value; render(); }
    },
    setTabs(next) {
      list = (next || []).slice();
      if (!list.some((t) => t.id === active)) active = list[0] && list[0].id;
      render();
    },
  };
}

// ---------------------------------------------------------------- filterBar
export function filterBar(cfg = {}) {
  const fields = (cfg.fields || []).map((f) => ({ type: 'select', value: '', ...f }));
  // A toggle's value is a boolean from the start, so onChange never reports '' for it.
  const values = Object.fromEntries(fields.map((f) => [f.id, f.type === 'toggle' ? !!f.value : f.value]));
  const nodes = {};
  const root = el('div', { class: 'filterbar' + (cfg.compact ? ' filterbar--compact' : ''), role: 'group' });

  function fire(id) { if (cfg.onChange) cfg.onChange({ ...values }, id); }

  for (const f of fields) {
    if (f.type === 'toggle') {
      const input = el('input', {
        type: 'checkbox',
        checked: f.value ? true : undefined,
        on: { change: (ev) => { values[f.id] = ev.target.checked; fire(f.id); } },
      });
      nodes[f.id] = input;
      root.appendChild(el('label', { class: 'filterbar__toggle' }, [input, el('span', { text: f.label })]));
      continue;
    }
    if (f.type === 'segmented') {
      const group = el('div', { class: 'filterbar__segmented', role: 'group', 'aria-label': f.label });
      const paint = () => {
        clear(group);
        (f.options || []).forEach((o) => group.appendChild(el('button', {
          class: 'seg' + (String(values[f.id]) === String(o.value) ? ' is-active' : ''),
          type: 'button', text: o.label,
          'aria-pressed': String(values[f.id]) === String(o.value) ? 'true' : 'false',
          on: { click: () => { values[f.id] = o.value; paint(); fire(f.id); } },
        })));
      };
      paint();
      nodes[f.id] = group;
      nodes[f.id + '__paint'] = paint;
      root.appendChild(el('label', { class: 'filterbar__field' }, [
        el('span', { class: 'filterbar__label', text: f.label }), group,
      ]));
      continue;
    }
    let control;
    if (f.type === 'search') {
      control = el('input', {
        class: 'filterbar__search', type: 'search', value: f.value || '',
        placeholder: f.placeholder || 'Search…', 'aria-label': f.label,
        on: { input: (ev) => { values[f.id] = ev.target.value; fire(f.id); } },
      });
    } else {
      control = el('select', {
        'aria-label': f.label, title: f.title || undefined,
        on: { change: (ev) => { values[f.id] = ev.target.value; fire(f.id); } },
      }, [{ value: '', label: f.placeholder || 'All' }].concat(f.options || []).map((o) => el('option', {
        value: o.value, text: o.label, selected: String(o.value) === String(f.value) || undefined,
      })));
    }
    nodes[f.id] = control;
    root.appendChild(el('label', { class: 'filterbar__field' }, [
      el('span', { class: 'filterbar__label', text: f.label }), control,
    ]));
  }

  function resetAll() {
    for (const f of fields) {
      values[f.id] = f.type === 'toggle' ? false : '';
      const n = nodes[f.id];
      if (!n) continue;
      if (f.type === 'toggle') n.checked = false;
      else if (f.type === 'segmented') { const p = nodes[f.id + '__paint']; if (p) p(); }
      else n.value = '';
    }
  }

  if (cfg.onReset !== false) {
    root.appendChild(button({
      label: 'Reset', tone: 'neutral', size: 'sm',
      title: 'Clear every filter on this bar',
      onClick: () => { resetAll(); if (typeof cfg.onReset === 'function') cfg.onReset(); fire(null); },
    }));
  }

  return {
    el: root,
    values() { return { ...values }; },
    set(id, value) {
      values[id] = value;
      const n = nodes[id];
      if (n) {
        if (n.type === 'checkbox') n.checked = !!value;
        else if (n.tagName === 'DIV') { const p = nodes[id + '__paint']; if (p) p(); }
        else if ('value' in n) n.value = value == null ? '' : value;
      }
      fire(id);
    },
    reset() { resetAll(); fire(null); },
    setOptions(id, options) {
      const n = nodes[id];
      const f = fields.find((x) => x.id === id);
      if (!n || !f || f.type === 'toggle' || f.type === 'segmented') return;
      const keep = n.value;
      clear(n);
      [{ value: '', label: f.placeholder || 'All' }].concat(options || []).forEach((o) =>
        n.appendChild(el('option', { value: o.value, text: o.label })));
      n.value = (options || []).some((o) => String(o.value) === String(keep)) ? keep : '';
      values[id] = n.value;
    },
    field(id) { return nodes[id]; },
  };
}

// ------------------------------------------------------------------- extras
export function card(cfg = {}) {
  const body = el('div', { class: 'card__body' }, cfg.body || null);
  const root = el('section', { class: 'card' + (cfg.className ? ' ' + cfg.className : '') }, [
    (cfg.title || cfg.actions) ? el('header', { class: 'card__head' }, [
      el('div', { class: 'card__headtext' }, [
        cfg.title ? el('h2', { class: 'card__title', text: cfg.title }) : null,
        cfg.subtitle ? el('p', { class: 'card__subtitle', text: cfg.subtitle }) : null,
      ]),
      cfg.actions ? el('div', { class: 'card__actions' }, cfg.actions) : null,
    ]) : null,
    body,
  ]);
  return {
    el: root,
    body,
    setBody(node) { clear(body); if (node) body.appendChild(asNode(node)); },
  };
}

export function kvList(pairs, opts = {}) {
  const root = el('dl', { class: 'kv' + (opts.className ? ' ' + opts.className : '') });
  for (const pair of (pairs || [])) {
    if (!pair) continue;
    const [label, value, title] = pair;
    root.appendChild(el('dt', { class: 'kv__k', text: String(label), title: title || undefined }));
    root.appendChild(el('dd', { class: 'kv__v' }, asNode(value)));
  }
  return root;
}

export function button(cfg = {}) {
  return el('button', {
    class: 'btn btn--' + normalizeTone(cfg.tone) + (cfg.size === 'sm' ? ' btn--sm' : ''),
    type: 'button',
    title: cfg.title || undefined,
    disabled: cfg.disabled || undefined,
    on: cfg.onClick ? { click: cfg.onClick } : undefined,
  }, [
    cfg.icon ? el('span', { class: 'btn__icon', text: cfg.icon, 'aria-hidden': 'true' }) : null,
    el('span', { text: cfg.label == null ? '' : cfg.label }),
  ]);
}

export function countPills(counts, opts = {}) {
  const root = el('div', { class: 'pills' });
  for (const entry of (counts || [])) {
    if (!entry) continue;
    const [label, n, tone] = entry;
    root.appendChild(el(opts.onClick ? 'button' : 'div', {
      class: 'pill pill--' + normalizeTone(tone),
      type: opts.onClick ? 'button' : undefined,
      on: opts.onClick ? { click: () => opts.onClick(label) } : undefined,
    }, [
      el('span', { class: 'pill__n', text: missing(n) ? DASH : String(n) }),
      el('span', { class: 'pill__label', text: String(label) }),
    ]));
  }
  return root;
}

export default {
  el, clear, statusBadge, kpiCard, dataTable, detailPanel, toast, confirmDialog,
  loadingState, emptyState, errorState, tabs, filterBar, card, kvList, button,
  countPills, installHosts,
};
