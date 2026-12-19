(() => {
'use strict';
const api = window.api;
const $ = (id) => document.getElementById(id);

/** Build DOM safely: text goes in as text nodes, never as HTML. */
function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (v === true) n.setAttribute(k, '');
    else n.setAttribute(k, String(v));
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c);
  return n;
}

function fillBar(pct) {
  const f = el('div', { class: 'fill' });
  f.style.width = `${pct}%`; // CSSOM is allowed by our CSP; inline style attributes are not
  return f;
}

const NAV = [
  { key: 'overview', label: 'Overview' },
  { key: 'all', label: 'All bookmarks', filter: {} },
  { key: 'favorites', label: 'Favorites', filter: { favorite: true } },
  { key: 'recent', label: 'Recently imported', filter: { recentDays: 30 } },
  { key: 'missing', label: 'No longer in browser', filter: { missing: true } },
  { key: 'removed', label: 'Removed', filter: { removed: true } },
  { key: 'health', label: 'Link health', view: 'health' },
  { key: 'duplicates', label: 'Duplicates', view: 'duplicates' },
];

const state = {
  view: 'overview', navKey: 'overview', filter: {}, title: 'All bookmarks',
  text: '', sort: 'title', dir: 'asc', groupBy: 'none',
  items: [], total: 0, selected: new Set(), active: null,
  facets: { browsers: [], folders: [], tags: [] }, stats: null, settings: null, backups: [], status: null,
  lastScan: null, scanning: false, health: { running: false, done: 0, total: 0, runs: [] }, dups: null, dupKeep: {}, updates: null, pollTimer: null, ext: null, extResult: null, extBusy: false, seenVersion: null, notice: '', open: new Map(), renaming: false,
};

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
function say(msg) { state.notice = msg || ''; $('notice').textContent = state.notice; }
async function guard(fn) {
  try { return await fn(); } catch (e) { say(String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); return undefined; }
}

// ---- Data loading --------------------------------------------------------

async function loadItems(append) {
  const offset = append ? state.items.length : 0;
  const limit = append ? 200 : Math.min(500, Math.max(200, state.items.length));
  const r = await api.query({ ...state.filter, text: state.text, sort: state.sort, dir: state.dir, groupBy: state.groupBy, offset, limit });
  state.items = append ? state.items.concat(r.items) : r.items;
  state.total = r.total;
}

async function refreshAll(opts) {
  const keep = !!(opts && opts.keepSelection);
  const [status, stats, facets, settings, backups, healthState, updates] = await Promise.all([
    api.getStatus(), api.stats(), api.facets(), api.getSettings(), api.listBackups(), api.healthStatus(), api.updateStatus(),
  ]);
  Object.assign(state, { status, stats, facets, settings, backups, health: healthState, updates });
  if (state.view === 'duplicates') state.dups = await api.findDuplicates();
  if (healthState.running) startPolling();
  if (!keep) state.selected.clear();
  await loadItems(false);
  render();
}

// ---- Navigation ----------------------------------------------------------

function selectFilter(filter, title, navKey) {
  state.view = 'library';
  state.filter = filter;
  state.title = title;
  state.navKey = navKey || null;
  state.selected.clear();
  state.active = null;
  state.renaming = false;
  guard(async () => { await loadItems(false); render(); });
}
function showView(view, navKey) {
  state.view = view; state.navKey = navKey; state.active = null; render();
  if (view === 'duplicates') guard(async () => { state.dups = await api.findDuplicates(); render(); });
  if (view === 'settings') loadExt();
}

async function loadExt() {
  await guard(async () => { state.ext = await api.extStatus(); if (state.view === 'settings') render(); });
}
const sameFilter = (f) => state.view === 'library' && !state.navKey && JSON.stringify(f) === JSON.stringify(state.filter);

function navButton(label, active, onclick, count) {
  return el('button', { class: 'nav-btn' + (active ? ' active' : ''), type: 'button', 'aria-current': active ? 'page' : null, onclick },
    el('span', { text: label }), count == null ? null : el('span', { class: 'count', text: count.toLocaleString() }));
}

function treeNode(node, depth) {
  const active = sameFilter(node.filter);
  const btn = el('button', {
    class: 'tree-btn' + (active ? ' active' : ''), type: 'button', 'aria-current': active ? 'true' : null,
    onclick: (e) => { e.preventDefault(); if (e.stopPropagation) e.stopPropagation(); selectFilter(node.filter, node.title); },
  }, el('span', { class: 'label', text: node.label, title: node.label }), el('span', { class: 'count', text: node.count.toLocaleString() }));
  if (!node.children.length) return el('div', { class: 'tree-leaf' }, btn);
  const key = JSON.stringify(node.filter);
  const hasActive = (n) => sameFilter(n.filter) || n.children.some(hasActive);
  const open = state.open.has(key) ? state.open.get(key) : depth === 0 || hasActive(node);
  const caret = el('span', { class: 'tree-caret', 'aria-hidden': 'true' });
  const sum = el('summary', { class: 'tree-sum' }, caret, btn);
  const d = el('details', { class: 'tree-branch', open }, sum, el('div', { class: 'tree-children' }, node.children.map((c) => treeNode(c, depth + 1))));
  d.addEventListener('toggle', () => state.open.set(key, d.open));
  return d;
}

function pathNode(n, source, brName) {
  return { label: n.name, count: n.count, filter: { source, pathPrefix: n.path }, title: `${brName}: ${n.path.join(' / ')}`, children: n.children.map((c) => pathNode(c, source, brName)) };
}
function folderNode(f) {
  return { label: f.name, count: f.count, filter: { folderId: f.id }, title: f.name, children: f.children.map(folderNode) };
}

function navCount(n) {
  const st = state.stats;
  if (!st) return null;
  if (n.key === 'duplicates') return st.duplicates.groups || null;
  if (n.key === 'removed') return st.removedCount || null;
  if (n.key === 'health') return (st.byHealth.broken + st.byHealth['domain-unavailable']) || null;
  return null;
}
function navActive(n) {
  if (n.key === 'overview') return state.view === 'overview';
  if (n.view) return state.view === n.view;
  return state.view === 'library' && state.navKey === n.key;
}

function renderSidebar() {
  const nav = $('nav-main');
  nav.replaceChildren(...NAV.map((n) => navButton(n.label, navActive(n),
    () => (n.view || n.key === 'overview' ? showView(n.view || 'overview', n.key) : selectFilter(n.filter, n.label, n.key)), navCount(n))));

  const src = $('tree-sources');
  src.replaceChildren();
  if (!state.facets.browsers.length) src.append(el('p', { class: 'hint', text: 'Nothing found yet. Use Scan browsers on the Overview.' }));
  for (const br of state.facets.browsers) {
    src.append(treeNode({
      label: br.name, count: br.count, filter: { browser: br.id }, title: br.name,
      children: br.sources.map((s) => ({
        label: s.name + (s.storage === 'account' ? ' (account)' : ''), count: s.count, filter: { source: s.source }, title: `${br.name}: ${s.name}`,
        children: s.children.map((c) => pathNode(c, s.source, br.name)),
      })),
    }, 0));
  }

  const fol = $('tree-folders');
  fol.replaceChildren();
  if (!state.facets.folders.length) fol.append(el('p', { class: 'hint', text: 'Create folders to organize bookmarks your own way.' }));
  for (const f of state.facets.folders) fol.append(treeNode(folderNode(f), 0));

  const tags = $('tag-list');
  tags.replaceChildren();
  if (!state.facets.tags.length) tags.append(el('p', { class: 'hint', text: 'Tags you add will appear here.' }));
  for (const t of state.facets.tags.slice(0, 40)) {
    const active = sameFilter({ tag: t.name });
    tags.append(el('button', { class: 'tree-btn' + (active ? ' active' : ''), type: 'button', onclick: () => selectFilter({ tag: t.name }, `Tag: ${t.name}`) },
      el('span', { class: 'label', text: t.name }), el('span', { class: 'count', text: String(t.count) })));
  }
  $('nav-bottom').replaceChildren(navButton('Settings and backups', state.view === 'settings', () => showView('settings', 'settings')));
}

// ---- Overview ------------------------------------------------------------

function describeScan(s) {
  const who = `${s.browserName}, ${s.profileName}${s.storage === 'account' ? ' (account storage)' : ''}`;
  if (s.status === 'error') return { text: `${who}: could not read. ${s.error}`, warn: true };
  const parts = [plural(s.total, 'bookmark', 'bookmarks')];
  if (s.added) parts.push(`${s.added.toLocaleString()} new`);
  if (s.updated) parts.push(`${s.updated.toLocaleString()} changed`);
  if (s.missing) parts.push(`${s.missing.toLocaleString()} no longer in the browser`);
  let text = `${who}: ${parts.join(', ')}`;
  if (s.via === 'backup') text += ' (from Firefox\u2019s latest backup, so very recent changes may be missing)';
  return { text, warn: false, note: s.note };
}

function scanResults() {
  if (!state.lastScan) return null;
  const list = el('ul', { class: 'plain' });
  if (!state.lastScan.summary.length) list.append(el('li', { text: 'No browser bookmarks were found.' }));
  for (const s of state.lastScan.summary) {
    const d = describeScan(s);
    list.append(el('li', {}, el('span', { text: d.text }), d.note ? el('span', { class: 'badge warn', text: d.note }) : null, d.warn ? el('span', { class: 'badge warn', text: 'Needs attention' }) : null));
  }
  return el('div', {}, el('h3', { class: 'sec', text: `Last scan: ${fmtTime(state.lastScan.scannedAt)}` }), list);
}

function scanButton(primary) {
  return el('button', { type: 'button', class: primary ? 'primary' : '', disabled: state.scanning, onclick: runScan }, state.scanning ? 'Scanning\u2026' : 'Scan browsers');
}

async function runScan() {
  if (state.scanning) return;
  state.scanning = true; say(''); render();
  const r = await guard(() => api.scanBrowsers());
  state.scanning = false;
  if (r) state.lastScan = r;
  await guard(() => refreshAll());
}

function syncButton() {
  return el('button', { type: 'button', class: '', disabled: state.syncing, onclick: runSync }, state.syncing ? 'Syncing\u2026' : 'Sync devices');
}

async function runSync() {
  if (state.syncing) return;
  state.syncing = true; say(''); render();
  try {
    const st = await guard(() => api.syncStatus());
    if (!st) return;
    if (!st.syncFolderPath) {
      const picked = await guard(() => api.syncPickFolder());
      if (!picked) { say('Choose a sync folder (OneDrive/Dropbox/USB) to sync devices.'); return; }
    }
    const r = await guard(() => api.syncRun());
    if (r) say(`Sync complete. ${r.added} added, ${r.updated} updated from ${r.devices} other device(s). Snapshot: ${r.wrote}`);
    await guard(() => refreshAll({ keepSelection: true }));
  } finally {
    state.syncing = false; render();
  }
}

async function runAutoOrganize() {
  if (state.organizing) return;
  state.organizing = true; say(''); render();
  try {
    const preview = await guard(() => api.getCollections());
    if (!preview) return;
    const suggested = (preview.suggestions || []).length;
    if (!suggested) { say('No new smart-collection suggestions (bookmarks may already be organized).'); return; }
    const ok = confirm(`Organize ${suggested} bookmark(s) into smart collections (Tech, News, Podcasts, etc.)? Only unfiled bookmarks are moved. A backup is created first.`);
    if (!ok) return;
    const r = await guard(() => api.applyCollections({ onlyUnfiled: true, addTags: true }));
    if (r) say(`Organized: ${r.moved} moved, ${r.tagged} tagged, ${r.createdFolders} folders created.`);
    await guard(() => refreshAll({ keepSelection: true }));
  } finally {
    state.organizing = false; render();
  }
}

function renderOverview() {
  const v = $('view-overview');
  const s = state.stats;
  v.replaceChildren(el('header', { class: 'page-head' }, el('h2', { text: 'Overview' }), el('span', { class: 'muted grow', text: s.lastScanAt ? `Last scan ${fmtTime(s.lastScanAt)}` : 'Not scanned yet' }), el('button', { type: 'button', disabled: state.organizing, onclick: runAutoOrganize }, state.organizing ? 'Organizing\u2026' : 'Auto-organize'), syncButton(), scanButton(true)));

  if (!s.total) {
    v.append(el('div', { class: 'empty' },
      el('h3', { text: 'Find your bookmarks' }),
      el('p', { text: 'Bookmark Manager looks for Chrome, Edge, Firefox, Brave, Vivaldi and Opera on this computer and copies their bookmarks into one collection here. Your browsers\u2019 own files are only read, never changed, and nothing leaves your computer.' }),
      scanButton(true)), scanResults());
    return;
  }

  const tile = (num, lbl, onclick) => el('button', { class: 'tile', type: 'button', onclick }, el('span', { class: 'num', text: num.toLocaleString() }), el('span', { class: 'lbl', text: lbl }));
  const H = s.byHealth;
  const toList = (filter, title) => () => selectFilter(filter, title);
  v.append(el('div', { class: 'tiles' },
    tile(s.total, 'Bookmarks', () => selectFilter({}, 'All bookmarks', 'all')),
    tile(H.working + H.verified, 'Working links', toList({ health: ['working', 'verified'] }, 'Working links')),
    tile(H.broken + H['domain-unavailable'], 'Broken links', toList({ health: ['broken', 'domain-unavailable'] }, 'Broken links')),
    tile(H.redirected, 'Redirected links', toList({ health: ['redirected'] }, 'Redirected links')),
    tile(H['verification-required'] + H['authentication-required'] + H['access-restricted'], 'Links to check yourself', toList({ health: ['verification-required', 'authentication-required', 'access-restricted'] }, 'Links to check yourself')),
    tile(s.duplicates.extra, 'Duplicate bookmarks', () => showView('duplicates', 'duplicates')),
    tile(s.favorites, 'Favorites', () => selectFilter({ favorite: true }, 'Favorites', 'favorites')),
    tile(s.recentCount, 'Imported in the last 30 days', () => selectFilter({ recentDays: 30 }, 'Recently imported', 'recent')),
    tile(s.missing, 'No longer in browser', () => selectFilter({ missing: true }, 'No longer in browser', 'missing'))));
  if (H.unchecked === s.total) {
    v.append(el('div', { class: 'empty' }, el('h3', { text: 'Check your links' }),
      el('p', { text: 'None of your links have been checked yet. Checking contacts each bookmarked website directly from this computer to see whether the page still works.' }),
      el('button', { type: 'button', onclick: () => showView('health', 'health') }, 'Open link health')));
  }

  const bars = (rows, labelOf, filterOf) => el('ul', { class: 'bars' }, rows.map((r) => el('li', {},
    el('button', { class: 'nav-btn', type: 'button', onclick: () => selectFilter(filterOf(r), labelOf(r)) }, el('span', { text: labelOf(r) })),
    el('div', { class: 'track' }, fillBar(Math.max(2, Math.round((r.count / s.total) * 100)))),
    el('span', { class: 'num', text: r.count.toLocaleString() }))));
  const recent = el('ul', { class: 'plain' }, s.recent.map((b) => el('li', {},
    el('button', { class: 'nav-btn', type: 'button', onclick: () => { selectFilter({ recentDays: 30 }, 'Recently imported', 'recent'); state.active = b.id; } }, el('span', { text: b.title || b.url })),
    el('span', { class: 'muted', text: b.domain }))));

  v.append(el('div', { class: 'two-col' },
    el('div', {}, el('h3', { class: 'sec', text: 'By browser' }), bars(s.byBrowser, (r) => r.name, (r) => ({ browser: r.id })),
      el('h3', { class: 'sec', text: 'By profile' }), bars(s.bySource, (r) => `${r.browserName}: ${r.profileName}${r.storage === 'account' ? ' (account)' : ''}`, (r) => ({ source: r.source }))),
    el('div', {}, el('h3', { class: 'sec', text: 'Recently imported' }), recent, scanResults())));
}

// ---- Library -------------------------------------------------------------

function renderFolderActions() {
  const box = $('folder-actions');
  box.replaceChildren();
  const id = state.filter.folderId;
  if (state.view !== 'library' || !id) return;
  if (state.renaming) {
    const input = el('input', { type: 'text', maxlength: '80', value: state.title, 'aria-label': 'Folder name' });
    const save = () => guard(async () => { await api.renameFolder({ id, name: input.value }); state.title = input.value.trim(); state.renaming = false; await refreshAll({ keepSelection: true }); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { state.renaming = false; renderFolderActions(); } });
    box.append(input, el('button', { type: 'button', class: 'primary', onclick: save }, 'Save'), el('button', { type: 'button', onclick: () => { state.renaming = false; renderFolderActions(); } }, 'Cancel'));
    setTimeout(() => input.focus(), 0);
    return;
  }
  const mover = el('select', { 'aria-label': 'Move this folder' }, el('option', { value: '__', text: 'Move to\u2026', selected: true }), ...folderOptions('__', 'Top level', id));
  mover.addEventListener('change', () => { if (mover.value !== '__') guard(async () => { await api.moveFolder({ id, parentId: mover.value || null }); await refreshAll({ keepSelection: true }); }); });
  box.append(
    el('button', { type: 'button', onclick: () => { state.renaming = true; renderFolderActions(); } }, 'Rename'),
    mover,
    el('button', { type: 'button', class: 'danger', onclick: () => {
      if (!confirm('Delete this folder? Its bookmarks are not deleted; they move up one level.')) return;
      guard(async () => { await api.deleteFolder(id); state.filter = {}; state.title = 'All bookmarks'; state.navKey = 'all'; await refreshAll(); });
    } }, 'Delete folder'));
}

function folderOptions(selectedId, noneLabel, excludeId) {
  const opts = [el('option', { value: '', text: noneLabel, selected: !selectedId })];
  const walk = (list, depth) => list.filter((f) => f.id !== excludeId).forEach((f) => { opts.push(el('option', { value: f.id, text: `${'\u00a0\u00a0'.repeat(depth)}${f.name}`, selected: f.id === selectedId })); walk(f.children, depth + 1); });
  walk(state.facets.folders, 0);
  return opts;
}

function toggleSelect(id, on) {
  if (on) state.selected.add(id); else state.selected.delete(id);
  renderBulkBar(); renderRows(true);
}

const badOrNote = (it) => it.health && it.health.status !== 'working';

function itemRow(it) {
  const sel = state.selected.has(it.id);
  const path = it.path.join(' / ');
  return el('li', {}, el('div', { class: 'row' + (sel ? ' selected' : '') },
    el('input', { type: 'checkbox', checked: sel, 'aria-label': `Select ${it.title || it.url}`, onchange: (e) => toggleSelect(it.id, e.target.checked) }),
    el('button', { class: 'fav' + (it.favorite ? ' on' : ''), type: 'button', 'aria-pressed': String(it.favorite), 'aria-label': it.favorite ? 'Remove from favorites' : 'Add to favorites',
      onclick: () => bulk([it.id], 'setFavorite', !it.favorite) }, it.favorite ? '\u2605' : '\u2606'),
    el('div', { class: 'main' },
      el('button', { class: 'title', type: 'button', title: it.title || it.url, onclick: () => { state.active = it.id; renderDetails(); } }, it.title || it.url),
      el('div', { class: 'meta' }, el('span', { text: it.domain || it.url }), el('span', { text: `${it.browserName}, ${it.profileName}` }), path ? el('span', { text: path }) : null),
      (it.tags.length || it.missingAtSource || badOrNote(it)) ? el('div', { class: 'chips' },
        it.missingAtSource ? el('span', { class: 'badge warn', text: 'No longer in browser' }) : null,
        badOrNote(it) ? el('span', { class: 'badge ' + (it.health.status === 'redirected' ? 'info' : 'warn'), title: it.health.reason, text: it.health.label }) : null,
        it.tags.map((t) => el('span', { class: 'chip', text: t }))) : null),
    state.filter.removed
      ? el('button', { type: 'button', onclick: () => restore([it.id]) }, 'Restore')
      : el('button', { type: 'button', onclick: () => openLink(it.id) }, 'Open')));
}

function renderRows(keepScroll) {
  const ul = $('rows');
  const top = $('main').scrollTop;
  ul.replaceChildren();
  let last = null;
  for (const it of state.items) {
    if (state.groupBy !== 'none' && it.group !== last) { ul.append(el('li', { class: 'group', text: it.group })); last = it.group; }
    ul.append(itemRow(it));
  }
  $('count').textContent = state.total ? `${plural(state.total, 'bookmark', 'bookmarks')}${state.items.length < state.total ? `, showing ${state.items.length.toLocaleString()}` : ''}` : '';
  if (!state.total) ul.append(el('li', { class: 'row' }, el('span', { class: 'muted', text: state.text ? 'No bookmarks match your search.' : 'Nothing here yet.' })));
  $('more').hidden = state.items.length >= state.total;
  if (keepScroll) $('main').scrollTop = top;
}

function renderBulkBar() {
  const bar = $('bulkbar');
  const n = state.selected.size;
  bar.hidden = n === 0;
  if (!n) { bar.replaceChildren(); return; }
  const ids = () => [...state.selected];
  if (state.filter.removed) {
    bar.replaceChildren(el('strong', { text: `${n.toLocaleString()} selected` }),
      el('button', { type: 'button', class: 'primary', onclick: () => restore(ids()) }, 'Restore selected'),
      el('button', { type: 'button', onclick: () => { state.selected.clear(); renderBulkBar(); renderRows(true); } }, 'Clear selection'));
    return;
  }
  const tag = el('input', { type: 'text', maxlength: '40', placeholder: 'Tag name', 'aria-label': 'Tag name' });
  const folder = el('select', { 'aria-label': 'Move to folder' }, el('option', { value: '__', text: 'Move to folder\u2026', selected: true }), ...folderOptions('__', 'No folder'));
  folder.addEventListener('change', () => { if (folder.value !== '__') bulk(ids(), 'moveToFolder', folder.value || null); });
  bar.replaceChildren(
    el('strong', { text: `${n.toLocaleString()} selected` }),
    el('button', { type: 'button', onclick: () => bulk(ids(), 'setFavorite', true) }, 'Favorite'),
    el('button', { type: 'button', onclick: () => bulk(ids(), 'setFavorite', false) }, 'Unfavorite'),
    tag,
    el('button', { type: 'button', onclick: () => bulk(ids(), 'addTag', tag.value) }, 'Add tag'),
    el('button', { type: 'button', onclick: () => bulk(ids(), 'removeTag', tag.value) }, 'Remove tag'),
    folder,
    el('button', { type: 'button', class: 'danger', onclick: () => {
      if (!confirm(`Remove ${plural(n, 'bookmark', 'bookmarks')} from your collection? They stay in your browser and will not be re-imported.`)) return;
      bulk(ids(), 'remove', null, true);
    } }, 'Remove from collection'),
    el('button', { type: 'button', onclick: () => { state.selected.clear(); renderBulkBar(); renderRows(true); } }, 'Clear selection'));
}

async function bulk(ids, op, value, clear) {
  say('');
  const r = await guard(() => api.bulk({ ids, op, value }));
  if (r === undefined) return;
  if (clear) { state.selected.clear(); state.active = null; }
  await guard(() => refreshAll({ keepSelection: !clear }));
}

async function restore(ids) {
  say('');
  const r = await guard(() => api.restoreRemoved({ ids }));
  if (r) { state.selected.clear(); say(`Restored ${plural(r.restored, 'bookmark', 'bookmarks')}.`); await guard(() => refreshAll()); }
}

async function openLink(id) { await guard(() => api.openBookmark(id)); }

function field(label, value) { return el('p', { class: 'field' }, el('span', { class: 'k', text: label }), el('span', { text: value })); }

async function acknowledge(id, undo) {
  await guard(() => api.acknowledgeHealth({ ids: [id], undo }));
  await guard(() => refreshAll({ keepSelection: true }));
}

function healthSection(it) {
  const h = it.health;
  const hist = h && h.history.length ? el('div', { class: 'hist', 'aria-label': 'Recent checks' }, h.history.map((x) => el('span', { class: ['working', 'redirected'].includes(x.s) ? '' : 'bad', title: `${fmtTime(x.t)}${x.h ? `, HTTP ${x.h}` : ''}`, text: `${fmtDate(x.t)}: ${x.s}` }))) : null;
  return el('div', { class: 'field' }, el('span', { class: 'k', text: 'Link health' }),
    el('span', { text: h ? `${h.label}. ${h.reason}` : 'Not checked yet.' }),
    h && h.finalUrl ? el('span', { class: 'd-url', text: `Now at: ${h.finalUrl}` }) : null,
    h ? el('span', { class: 'k', text: `Last checked ${fmtTime(h.checkedAt)}` }) : null,
    hist,
    el('div', { class: 'd-actions' },
      el('button', { type: 'button', onclick: () => startCheck('selection', [it.id]) }, 'Check this link now'),
      h && h.canAcknowledge ? el('button', { type: 'button', onclick: () => acknowledge(it.id, false) }, 'I checked it, it works') : null,
      h && h.status === 'verified' ? el('button', { type: 'button', onclick: () => acknowledge(it.id, true) }, 'Undo \u201cchecked\u201d') : null));
}

function renderDetails() {
  const aside = $('details');
  const it = state.items.find((i) => i.id === state.active);
  $('app').classList.toggle('with-details', !!it);
  aside.hidden = !it;
  if (!it) { aside.replaceChildren(); return; }

  const tagInput = el('input', { type: 'text', maxlength: '40', placeholder: 'Add a tag and press Enter', 'aria-label': 'Add a tag' });
  tagInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (tagInput.value.trim()) bulk([it.id], 'addTag', tagInput.value); } });
  const notes = el('textarea', { 'aria-label': 'Notes', placeholder: 'Why you saved this, what to remember\u2026', maxlength: '5000' });
  notes.value = it.notes;
  notes.addEventListener('change', () => bulk([it.id], 'setNotes', notes.value));
  const folder = el('select', { 'aria-label': 'My folder' }, folderOptions(it.folderId, 'Not in a folder'));
  folder.addEventListener('change', () => bulk([it.id], 'moveToFolder', folder.value || null));

  aside.replaceChildren(...[
    el('div', { class: 'd-head' }, el('h3', { text: it.title || it.url }), el('button', { class: 'icon', type: 'button', 'aria-label': 'Close details', onclick: () => { state.active = null; renderDetails(); } }, '\u00d7')),
    it.missingAtSource ? el('p', {}, el('span', { class: 'badge warn', text: 'No longer in the browser. Kept here until you remove it.' })) : null,
    el('p', { class: 'd-url', text: it.url }),
    el('div', { class: 'd-actions' },
      el('button', { type: 'button', class: 'primary', onclick: () => openLink(it.id) }, 'Open in browser'),
      el('button', { type: 'button', onclick: () => bulk([it.id], 'setFavorite', !it.favorite) }, it.favorite ? 'Remove from favorites' : 'Add to favorites')),
    el('label', { class: 'field' }, el('span', { class: 'k', text: 'My folder' }), folder),
    el('div', { class: 'field' }, el('span', { class: 'k', text: 'Tags' }),
      el('div', { class: 'chips' }, it.tags.map((t) => el('span', { class: 'chip' }, t, el('button', { type: 'button', 'aria-label': `Remove tag ${t}`, onclick: () => bulk([it.id], 'removeTag', t) }, '\u00d7')))), tagInput),
    el('label', { class: 'field' }, el('span', { class: 'k', text: 'Notes' }), notes),
    healthSection(it),
    it.mergedFrom.length ? field('Also saved in', it.mergedFrom.map((m) => `${m.browser}, ${m.profileName || m.profile}`).join('; ')) : null,
    field('Source', `${it.browserName}, ${it.profileName}${it.storage === 'account' ? ' (account storage)' : ''}`),
    field('Folder in the browser', it.path.join(' / ') || 'Top level'),
    field('Added in the browser', fmtDate(it.addedAt) || 'Unknown'),
    field('First imported here', fmtDate(it.firstSeenAt) || 'Unknown'),
    it.updatedAt ? field('Last updated', fmtDate(it.updatedAt) || 'Unknown') : null,
    (it.deviceIds && it.deviceIds.length) ? field('Seen on devices', it.deviceIds.join(', ')) : (it.originDeviceId ? field('Origin device', it.originDeviceId) : null),
  ].filter(Boolean)); // replaceChildren would print a literal "null"
}

function renderLibrary() {
  $('lib-title').textContent = state.title;
  $('sort').value = state.sort;
  $('group').value = state.groupBy;
  $('dir').textContent = state.sort === 'title' || state.sort === 'domain' ? (state.dir === 'asc' ? 'A to Z' : 'Z to A') : (state.dir === 'asc' ? 'Oldest first' : 'Newest first');
  if ($('search').value !== state.text) $('search').value = state.text;
  renderFolderActions(); renderBulkBar(); renderRows(false);
}


// ---- Link health ---------------------------------------------------------

const HEALTH_INFO = [
  ['working', 'The page opened normally.'],
  ['redirected', 'The address now forwards somewhere else.'],
  ['temporarily-unavailable', 'Failed or uncertain. It is rechecked before being called broken.'],
  ['broken', 'Not found on more than one check, or removed permanently.'],
  ['domain-unavailable', 'The website\u2019s address no longer exists, confirmed twice.'],
  ['authentication-required', 'Needs you to be signed in. The link may be fine.'],
  ['access-restricted', 'The site refused the check. It may work in your browser.'],
  ['verification-required', 'The site asked for a human check. Open it to confirm.'],
  ['unknown', 'Could not be checked, for example a private address or an unusual response.'],
  ['verified', 'Flagged by the site, but you confirmed these work.'],
  ['unchecked', 'Not checked yet.'],
];
const HEALTH_LABEL = { working: 'Working', redirected: 'Redirected', 'temporarily-unavailable': 'Temporarily unavailable', broken: 'Broken', 'domain-unavailable': 'Domain unavailable', 'authentication-required': 'Sign-in required', 'access-restricted': 'Access restricted', 'verification-required': 'Verification required', unknown: 'Unknown', unchecked: 'Not checked yet', verified: 'Checked by you' };

async function startCheck(mode, ids) {
  say('');
  const r = await guard(() => api.healthRun({ mode, ids }));
  if (!r) return;
  state.health = { ...state.health, running: true, done: 0, total: 0 };
  render();
  startPolling();
}

function startPolling() {
  if (state.pollTimer) return;
  state.pollTimer = setInterval(async () => {
    let r;
    try { r = await api.healthStatus(); } catch { return; }
    state.health = r;
    if (state.view === 'health') renderHealth();
    if (!r.running) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
      await guard(() => refreshAll({ keepSelection: true }));
    }
  }, 1000);
}

function renderHealth() {
  const v = $('view-health');
  const hs = state.health;
  const by = state.stats.byHealth;
  const pct = hs.total ? Math.round((hs.done / hs.total) * 100) : 0;
  v.replaceChildren(...[
    el('header', { class: 'page-head' }, el('h2', { text: 'Link health' }), el('span', { class: 'grow' }),
      el('button', { type: 'button', class: 'primary', disabled: hs.running, onclick: () => startCheck('all') }, 'Check all links'),
      el('button', { type: 'button', disabled: hs.running, onclick: () => startCheck('due') }, 'Check new and due links'),
      hs.running ? el('button', { type: 'button', onclick: () => api.healthCancel() }, 'Stop') : null),
    el('p', { class: 'muted', text: 'Checking contacts each bookmarked website directly from this computer. Nothing is sent anywhere else, and links to private or local addresses are skipped. A link is only called broken after it fails on separate checks, and nothing is ever deleted because of a check.' }),
    hs.running ? el('div', { class: 'progress', role: 'status' }, el('p', { text: `Checking ${hs.done.toLocaleString()} of ${hs.total.toLocaleString()}\u2026` }), el('div', { class: 'track' }, fillBar(pct))) : null,
    el('ul', { class: 'status-list' }, HEALTH_INFO.map(([key, desc]) => el('li', {},
      el('button', { class: 'nav-btn', type: 'button', onclick: () => selectFilter({ health: [key] }, HEALTH_LABEL[key]) }, el('span', { text: HEALTH_LABEL[key] })),
      el('span', { class: 'num', text: (by[key] || 0).toLocaleString() }), el('span', { class: 'muted', text: desc })))),
    el('h3', { class: 'sec', text: 'Recent checks' }),
    el('ul', { class: 'plain' }, hs.runs.length ? hs.runs.map((r) => el('li', {},
      el('span', { text: `${fmtTime(r.finishedAt)}: ${plural(r.checked, 'address', 'addresses')} checked${r.cancelled ? ' (stopped early)' : ''}` }),
      el('span', { class: 'muted', text: `${r.trigger === 'auto' ? 'Automatic' : 'Manual'}. ${Object.entries(r.counts).map(([k, n]) => `${n} ${(HEALTH_LABEL[k] || k).toLowerCase()}`).join(', ') || 'Nothing to check'}` }))) : [el('li', { class: 'muted', text: 'No checks yet.' })])].filter(Boolean)); // a bare null would print as the text "null"
}

// ---- Duplicates ----------------------------------------------------------

const TIER_TEXT = {
  exact: 'The same address saved more than once',
  normalized: 'The same page, written slightly differently',
  redirect: 'Different addresses that lead to the same page',
};

function renderDuplicates() {
  const v = $('view-duplicates');
  v.replaceChildren(el('header', { class: 'page-head' }, el('h2', { text: 'Duplicates' }),
    el('span', { class: 'muted', text: 'These probably point at the same page. Nothing is merged unless you choose to.' })));
  if (!state.dups) { v.append(el('p', { class: 'muted', text: 'Looking for duplicates\u2026' })); return; }
  if (!state.dups.length) { v.append(el('div', { class: 'empty' }, el('h3', { text: 'No duplicates found' }), el('p', { text: 'Run a link check to also find different addresses that redirect to the same page.' }))); return; }

  for (const g of state.dups) {
    const keep = state.dupKeep[g.id] || g.suggestedKeepId;
    const ids = g.items.map((i) => i.id);
    v.append(el('div', { class: 'dup' },
      el('header', {}, el('strong', { text: TIER_TEXT[g.tier] }), el('span', { class: 'muted', text: g.reasons.join('; ') })),
      g.items.map((it) => el('label', { class: 'opt' },
        el('input', { type: 'radio', name: `keep-${g.id}`, checked: it.id === keep, 'aria-label': `Keep ${it.title || it.url}`, onchange: () => { state.dupKeep[g.id] = it.id; } }),
        el('span', {}, el('strong', { text: it.title || it.url }), it.favorite ? ' \u2605' : '',
          el('div', { class: 'u', text: it.url }),
          el('div', { class: 'muted', text: `${it.browserName}, ${it.profileName}${it.path.length ? `, ${it.path.join(' / ')}` : ''}${it.tags.length ? `, tags: ${it.tags.join(', ')}` : ''}` })))),
      el('div', { class: 'actions' },
        el('button', { type: 'button', class: 'primary', onclick: () => {
          const k = state.dupKeep[g.id] || g.suggestedKeepId;
          if (!confirm(`Keep the selected bookmark and remove the other ${ids.length - 1} from your collection? Tags, notes and favorites are combined. The originals stay in your browsers.`)) return;
          guard(async () => { await api.mergeDuplicates({ ids, keepId: k }); say(`Merged ${ids.length} bookmarks into one.`); await refreshAll(); });
        } }, 'Merge into the selected one'),
        el('button', { type: 'button', onclick: () => guard(async () => { await api.dismissDuplicates({ ids }); await refreshAll(); }) }, 'These are different pages'))));
  }
}

// ---- Browser extension -------------------------------------------------------

async function setupExtension() {
  if (state.extBusy) return;
  state.extBusy = true; state.extResult = null; say(''); render();
  const r = await guard(() => api.extSetup());
  state.extBusy = false;
  if (r) state.extResult = r;
  await loadExt();
  render();
}

function extensionSection() {
  const x = state.ext;
  const kids = [
    el('h3', { text: 'Browser extension' }),
    el('p', { class: 'muted', text: 'Adds a \u201cSave to Bookmark Manager\u201d button to your browser and makes new bookmarks appear here within seconds. It only ever talks to this app, on this computer, and sends no bookmark data except the page you choose to save.' }),
  ];
  if (!x) return el('section', {}, ...kids, el('p', { class: 'muted', text: 'Checking\u2026' }));
  if (!x.platformSupported) return el('section', {}, ...kids, el('p', { class: 'muted', text: 'Browser setup is available on Windows only.' }));

  kids.push(el('ul', { class: 'plain' }, x.browsers.map((b) => el('li', {}, el('span', { text: b.name }), el('span', { class: 'badge ' + (b.registered ? 'ok' : 'warn'), text: b.registered ? 'Connection ready' : 'Not set up' })))));
  if (x.needsRepair) kids.push(el('p', { class: 'badge warn', text: 'The app has moved since the last setup. Run setup again to repair it.' }));
  kids.push(el('div', { class: 'inline' },
    el('button', { type: 'button', class: 'primary', disabled: state.extBusy, onclick: setupExtension }, state.extBusy ? 'Setting up\u2026' : x.needsRepair ? 'Repair' : x.installed ? 'Set up again' : 'Set up browser extension'),
    x.installed ? el('button', { type: 'button', class: 'danger', disabled: state.extBusy, onclick: () => {
      if (!confirm('Remove the connection to your browsers? The extension itself stays in your browser until you remove it there.')) return;
      guard(async () => { await api.extRemove(); state.extResult = null; await loadExt(); });
    } }, 'Remove') : null));

  const res = state.extResult;
  if (res) {
    kids.push(el('ul', { class: 'plain' }, res.steps.map((st) => el('li', {}, el('span', { text: st.name }),
      el('span', { class: 'badge ' + (st.ok ? 'ok' : 'warn'), title: st.detail, text: st.ok ? 'Done' : st.detail || 'Failed' })))));
    if (!res.ok) kids.push(el('p', { class: 'badge warn', text: 'The browsers could not start the helper. Nothing else was changed. If you have Node.js installed it is used automatically; otherwise please send me the details above.' }));
  }

  if (x.installed) {
    const link = (id, label) => x.storeLinks[id] ? el('button', { type: 'button', class: 'primary', onclick: () => guard(() => api.extOpenStore(id)) }, label) : null;
    kids.push(
      el('h3', { text: 'Last step: add the extension to your browser' }),
      el('p', { class: 'muted', text: 'Browsers do not let any program install an extension silently, so this one step is yours. It takes about 20 seconds.' }),
      link('chrome', 'Get it from the Chrome Web Store'), link('edge', 'Get it from Microsoft Edge Add-ons'), link('firefox', 'Get it from Firefox Add-ons'),
      el('ol', {},
        el('li', { text: 'Click the button for your browser below. Its extensions page opens.' }),
        el('li', { text: 'Turn on \u201cDeveloper mode\u201d (top right in Chrome and Edge).' }),
        el('li', { text: 'Click \u201cLoad unpacked\u201d and paste the folder path (it is already copied for you), then choose the folder.' }),
        el('li', { text: 'Pin the extension to your toolbar, and click it on any page to save.' })),
      el('div', { class: 'inline' },
        ...['chrome', 'edge', 'brave'].filter((id) => x.browsers.some((b) => b.id === id)).map((id) => el('button', { type: 'button', onclick: () => guard(async () => {
          await api.extShowFolder('chromium');
          const r = await api.extOpenPage(id);
          say(r.opened ? 'The folder path is copied. Follow the steps above in the page that just opened.' : `Could not open the browser. Type ${r.page} in its address bar. The folder path is copied.`);
        }) }, `Open ${x.browsers.find((b) => b.id === id).name}`))),
      el('p', { class: 'muted', text: 'Firefox only keeps unsigned add-ons until it restarts. For a permanent install, the extension has to be signed by Mozilla (see docs/PHASE8-EXTENSION.md).' }),
      el('div', { class: 'inline' }, el('button', { type: 'button', onclick: () => guard(async () => {
        await api.extShowFolder('firefox');
        const r = await api.extOpenPage('firefox');
        say(r.opened ? 'In Firefox choose \u201cLoad Temporary Add-on\u201d and pick manifest.json in the folder that opened.' : `Type ${r.page} in Firefox\u2019s address bar, then choose Load Temporary Add-on.`);
      }) }, 'Open Firefox (temporary)')));
  }
  return el('section', {}, ...kids);
}

// ---- Settings ------------------------------------------------------------

async function renderSyncSettings(container) {
  const st = await guard(() => api.syncStatus());
  if (!st) return;
  const nameInput = el('input', { type: 'text', value: st.deviceName || '', maxlength: '60', 'aria-label': 'Device name' });
  const saveName = el('button', { type: 'button' }, 'Save name');
  saveName.onclick = () => guard(async () => { await api.updateSettings({ deviceName: nameInput.value.trim() || 'This device' }); say('Device name saved.'); });
  const folderLabel = el('span', { class: 'muted', text: st.syncFolderPath || 'No sync folder chosen' });
  const pick = el('button', { type: 'button' }, 'Choose folder');
  pick.onclick = () => guard(async () => { const f = await api.syncPickFolder(); if (f) { folderLabel.textContent = f; say('Sync folder set.'); } });
  const syncNow = el('button', { type: 'button', class: 'primary' }, 'Sync now');
  syncNow.onclick = () => runSync();
  const auto = el('select', { 'aria-label': 'Auto sync' },
    ...[[0,'Off'],[1,'Every hour'],[6,'Every 6 hours'],[24,'Every day']].map(([v,l]) => {
      const o = el('option', { value: String(v) }, l); if (Number(v) === Number(st.autoSyncHours||0)) o.selected = true; return o;
    }));
  auto.onchange = () => guard(async () => { await api.updateSettings({ autoSyncHours: Number(auto.value) }); say('Auto-sync setting saved.'); });
  const sec = el('section', {},
    el('h3', { text: 'Sync across devices (local folder, no server)' }),
    el('p', { class: 'muted', text: 'Use a folder you already sync (OneDrive, Dropbox, Google Drive, Syncthing, USB). Bookmark Manager writes a per-device snapshot and merges other devices\' snapshots. Nothing is sent to any server by this app.' }),
    el('div', { class: 'settings-grid' },
      el('span', { text: 'This device name' }), el('div', { class: 'inline' }, nameInput, saveName),
      el('span', { text: 'Sync folder' }), el('div', { class: 'inline' }, folderLabel, pick, syncNow),
      el('span', { text: 'Auto-sync' }), auto,
      el('span', { text: 'Sync passphrase (optional)' }), (() => { const p = el('input', { type: 'password', value: st.syncPassphrase || '', maxlength: '200', 'aria-label': 'Sync passphrase' }); const b = el('button', { type: 'button' }, 'Save'); b.onclick = () => guard(async () => { await api.updateSettings({ syncPassphrase: p.value }); say(p.value ? 'Sync passphrase saved (snapshots will be encrypted).' : 'Sync passphrase cleared.'); }); return el('div', { class: 'inline' }, p, b); })(),
      el('span', { text: 'Device ID' }), el('span', { class: 'muted mono', text: st.deviceId || '' })
    ));
  container.append(sec);
}

function renderSettings() {
  const v = $('view-settings');
  const s = state.settings;
  const retention = el('input', { type: 'number', min: '1', max: '100', value: String(s.backupRetention), 'aria-label': 'Backups to keep' });
  retention.addEventListener('change', () => guard(async () => { await api.updateSettings({ backupRetention: Number(retention.value) }); await refreshAll({ keepSelection: true }); }));
  const auto = el('input', { type: 'checkbox', checked: s.autoBackup, onchange: (e) => guard(() => api.updateSettings({ autoBackup: e.target.checked })) });

  const backups = el('ul', { class: 'backup-list' }, state.backups.length ? state.backups.map((name) => el('li', {},
    el('span', { text: name }),
    el('button', { type: 'button', onclick: () => {
      if (!confirm(`Restore ${name}? Your current data is backed up first.`)) return;
      guard(async () => { await api.restoreBackup(name); say('Backup restored.'); await refreshAll(); });
    } }, 'Restore'))) : [el('li', { class: 'muted', text: 'No backups yet.' })]);

  const st = state.status;
  const issues = [];
  if (st.recovered.length) issues.push(`Recovered from backup: ${st.recovered.join(', ')}.`);
  if (st.corrupt.length) issues.push(`Could not read: ${st.corrupt.join(', ')}. Started with empty data.`);

  const pick = (key, options) => {
    const sel = el('select', { 'aria-label': key }, options.map(([val, label]) => el('option', { value: String(val), text: label, selected: s[key] === val })));
    sel.addEventListener('change', () => guard(async () => { await api.updateSettings({ [key]: Number(sel.value) }); await refreshAll({ keepSelection: true }); }));
    return sel;
  };
  const hosts = el('textarea', { 'aria-label': 'Hosts to allow', placeholder: 'wiki.mycompany.com\nnas.example.net', rows: '3' });
  hosts.value = (s.linkCheckAllowedHosts || []).join('\n');
  const auto2 = el('input', { type: 'checkbox', checked: s.autoLinkChecks, onchange: (e) => guard(async () => { await api.updateSettings({ autoLinkChecks: e.target.checked }); await refreshAll({ keepSelection: true }); }) });
  const up = state.updates || { state: 'idle' };
  const UP_TEXT = { dev: 'Updates are only available in the installed app.', unavailable: 'Automatic updates are not available in this build.', idle: 'No update check has run yet.', checking: 'Checking for updates\u2026', current: 'You have the latest version.', available: `Version ${up.version} is downloading.`, downloaded: `Version ${up.version} is ready to install.`, error: `Could not check for updates. ${up.error || ''}` };

  v.replaceChildren(
    el('header', { class: 'page-head' }, el('h2', { text: 'Settings and backups' })),
    el('section', {}, el('h3', { text: 'Automatic tasks' }),
      el('p', { class: 'muted', text: 'These run only while the app is open, and only after you have scanned your browsers once.' }),
      el('div', { class: 'settings-grid' },
        el('span', { text: 'Look for new bookmarks in my browsers' }), pick('autoScanHours', [[0, 'Never'], [1, 'Every hour'], [6, 'Every 6 hours'], [24, 'Every day']]),
        el('span', { text: 'Make a backup' }), pick('autoBackupHours', [[0, 'Never'], [24, 'Every day'], [168, 'Every week']]),
        el('span', { text: 'Recheck links' }), pick('linkCheckIntervalHours', [[24, 'Every day'], [168, 'Every week'], [720, 'Every month']]),
        el('span', { text: 'When I close the window' }), el('label', { class: 'inline' }, el('input', { type: 'checkbox', checked: s.runInBackground, onchange: (e) => guard(async () => { await api.updateSettings({ runInBackground: e.target.checked }); }) }), 'Keep running in the system tray so these tasks continue'),
        el('span', { text: 'Start with Windows' }), el('label', { class: 'inline' }, el('input', { type: 'checkbox', checked: s.startAtLogin, disabled: !(state.status && state.status.packaged), onchange: (e) => guard(async () => { await api.updateSettings({ startAtLogin: e.target.checked }); }) }), state.status && state.status.packaged ? 'Open quietly in the tray when I sign in' : 'Available in the installed app'),
        el('span', { text: 'Check links in the background' }), el('label', { class: 'inline' }, auto2, 'Contact my bookmarked websites automatically')),
      el('p', { class: 'muted', text: 'Link checks are the only thing here that contacts other websites. Your bookmarks are never sent anywhere.' }),
      el('h3', { text: 'Private addresses to allow' }),
      el('p', { class: 'muted', text: 'Links to private or local addresses are skipped for safety. List website names here (one per line) that you trust and want checked.' }),
      hosts,
      el('div', { class: 'inline' }, el('button', { type: 'button', onclick: () => guard(async () => { await api.updateSettings({ linkCheckAllowedHosts: hosts.value.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean) }); say('Saved.'); await refreshAll({ keepSelection: true }); }) }, 'Save list'))),
    extensionSection(),
    el('section', {}, el('h3', { text: 'Import from a file' }),
      el('p', { class: 'muted', text: 'If a browser cannot be read automatically, export its bookmarks (an HTML file) and import them here. Files exported by this app work too.' }),
      el('div', { class: 'inline' }, el('button', { type: 'button', onclick: () => guard(async () => { const r = await api.importFile(); if (r) { state.lastScan = r; await refreshAll(); } }) }, 'Import a bookmarks file'))),
    el('section', {}, el('h3', { text: 'Browsers' }), el('p', { class: 'muted', text: 'Reads bookmark files from your installed browsers. Nothing in them is changed.' }),
      el('div', { class: 'inline' }, scanButton(false)), scanResults()),
    el('section', {}, el('h3', { text: 'Backups' }),
      el('div', { class: 'inline' },
        el('button', { type: 'button', class: 'primary', onclick: () => guard(async () => { await api.createBackup(); say('Backup created.'); await refreshAll({ keepSelection: true }); }) }, 'Back up now'),
        el('label', { class: 'inline' }, auto, 'Back up automatically at startup and before changes'),
        el('label', { class: 'inline' }, 'Keep the latest', retention, 'backups')),
      backups),
    el('section', {}, el('h3', { text: 'Export' }), el('p', { class: 'muted', text: 'Save your collection as a file. HTML files can be imported by any browser.' }),
      el('div', { class: 'inline' },
        el('button', { type: 'button', onclick: () => guard(async () => { const p = await api.exportData('html'); if (p) say(`Exported to ${p}`); }) }, 'Export as HTML'),
        el('button', { type: 'button', onclick: () => guard(async () => { const p = await api.exportData('json'); if (p) say(`Exported to ${p}`); }) }, 'Export as JSON'))),
    el('section', {}, el('h3', { text: 'Where your data lives' }),
      el('p', { text: `Saved in ${st.dataDir}` }),
      el('p', { class: 'muted', text: st.sqliteAvailable ? 'Firefox bookmarks are read directly from its database, so they are always current.' : 'Direct Firefox database reading is not available in this build; Firefox bookmarks come from its latest backup.' }),
      issues.length ? el('p', { class: 'badge warn', text: issues.join(' ') }) : null),
    el('section', {}, el('h3', { text: 'Updates' }),
      el('label', { class: 'inline' }, el('input', { type: 'checkbox', checked: s.updateChecks, onchange: (e) => guard(() => api.updateSettings({ updateChecks: e.target.checked })) }), 'Check for updates automatically (contacts the update server only)'),
      el('p', { class: 'muted', text: UP_TEXT[up.state] || '' }),
      el('div', { class: 'inline' },
        el('button', { type: 'button', onclick: () => guard(async () => { state.updates = await api.updateCheck(); render(); }) }, 'Check for updates'),
        up.state === 'downloaded' ? el('button', { type: 'button', class: 'primary', onclick: () => api.updateInstall() }, 'Restart to update') : null)));
  renderSyncSettings(v);
}

// ---- Orchestration --------------------------------------------------------

function render() {
  renderSidebar();
  for (const v of ['overview', 'library', 'health', 'duplicates', 'settings']) $(`view-${v}`).hidden = state.view !== v;
  if (state.view === 'overview') renderOverview();
  else if (state.view === 'library') renderLibrary();
  else if (state.view === 'health') renderHealth();
  else if (state.view === 'duplicates') renderDuplicates();
  else renderSettings();
  renderDetails();
}

let searchTimer;
$('search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => guard(async () => { state.text = e.target.value; state.selected.clear(); await loadItems(false); renderBulkBar(); renderRows(false); renderDetails(); }), 200);
});
$('sort').addEventListener('change', (e) => guard(async () => { state.sort = e.target.value; await loadItems(false); render(); }));
$('group').addEventListener('change', (e) => guard(async () => { state.groupBy = e.target.value; await loadItems(false); render(); }));
$('dir').addEventListener('click', () => guard(async () => { state.dir = state.dir === 'asc' ? 'desc' : 'asc'; await loadItems(false); render(); }));
$('more').addEventListener('click', () => guard(async () => { await loadItems(true); renderRows(true); }));
$('folder-add').addEventListener('click', () => {
  const form = $('folder-form');
  form.hidden = !form.hidden;
  const parent = state.view === 'library' && state.filter.folderId;
  $('folder-hint').hidden = form.hidden || !parent;
  $('folder-hint').textContent = parent ? `It will be created inside \u201c${state.title}\u201d.` : '';
  if (!form.hidden) $('folder-name').focus();
});
$('folder-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('folder-error').textContent = '';
  const parentId = (state.view === 'library' && state.filter.folderId) || null;
  try {
    await api.createFolder({ name: $('folder-name').value, parentId });
    $('folder-name').value = '';
    $('folder-form').hidden = true;
    $('folder-hint').hidden = true;
    await refreshAll({ keepSelection: true });
  } catch (err) {
    $('folder-error').textContent = String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.active) { state.active = null; renderDetails(); }
});

// Pick up changes made in the background (a page saved from the browser, a scheduled scan).
const watchTimer = setInterval(async () => {
  const a = document.activeElement;
  if (a && /^(input|textarea|select)$/i.test(a.tag || a.tagName || '')) return; // never redraw while the user is typing
  let v;
  try { v = await api.libVersion(); } catch { return; }
  if (state.seenVersion === null) { state.seenVersion = v; return; }
  if (v !== state.seenVersion) { state.seenVersion = v; await guard(() => refreshAll({ keepSelection: true })); }
}, 5000);
if (watchTimer && watchTimer.unref) watchTimer.unref();

guard(() => refreshAll());
})();
