'use strict';
// Drives the real renderer.js against a minimal fake DOM and the real library code.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const lib = require('../src/main/library');
const dups = require('../src/main/duplicates');

class El {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.listeners = {}; this.style = {}; this.hidden = false; this.value = ''; this.checked = false; this.open = false; this.scrollTop = 0; this.className = ''; this._text = ''; this.classList = { toggle() {} }; }
  append(...k) { this.children.push(...k); }
  replaceChildren(...k) { this.children = k; this._text = ''; }
  setAttribute(k, v) { this.attrs[k] = v; if (k === 'value') this.value = v; }
  addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }
  focus() {}
  fire(type, extra) { for (const f of this.listeners[type] || []) f({ target: this, preventDefault() {}, key: undefined, ...extra }); }
}
const walk = (n, fn) => { if (typeof n === 'string') return; fn(n); n.children.forEach((c) => walk(c, fn)); };
const find = (root, pred) => { let hit = null; walk(root, (n) => { if (!hit && pred(n)) hit = n; }); return hit; };
const findAll = (root, pred) => { const out = []; walk(root, (n) => { if (pred(n)) out.push(n); }); return out; };
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function bm(i, o = {}) {
  return { id: `bm_${i}`, sourceKey: `s|${i}`, source: 'chrome|P|local', browser: 'chrome', profile: 'P', profileName: 'Work', storage: 'local', url: `https://site${i}.example/`, title: `Title ${i}`, sourcePath: ['Bookmarks bar', i % 2 ? 'Dev' : 'News'], addedAt: '2024-01-01T00:00:00Z', firstSeenAt: '2026-12-10T00:00:00Z', favorite: false, tags: [], notes: '', missingAtSource: false, ...o };
}

test('renderer boots, navigates, selects, bulk-edits, and shows details', async () => {
  let data = { bookmarks: Array.from({ length: 6 }, (_, i) => bm(i)), folders: [], tags: [], sources: { 'chrome|P|local': { lastScanAt: '2026-12-11T00:00:00Z' } } };
  const health = {};
  let runCalls = [];
  let extInstalled = false; const extCalls = [];
  const mut = (fn) => { const out = fn(data); data = out.data; return out; };
  const api = {
    getStatus: async () => ({ dataDir: 'C:\\data', recovered: [], corrupt: [], sqliteAvailable: true, packaged: false }),
    getSettings: async () => ({ autoBackup: true, backupRetention: 20 }),
    listBackups: async () => ['2026-12-12T00-00-00-000Z_startup'],
    stats: async () => lib.stats(data, new Date(), health, dups.summarize(dups.findGroups(data, health))), facets: async () => lib.facets(data),
    query: async (q) => lib.queryBookmarks(data, q, new Date(), health),
    bulk: async ({ ids, op, value }) => ({ changed: mut((d) => lib.applyBulk(d, ids, op, value)).changed }),
    createFolder: async ({ name, parentId }) => ({ id: mut((d) => lib.createFolder(d, name, parentId)).id }),
    renameFolder: async () => true, deleteFolder: async () => true, openBookmark: async () => true,
    scanBrowsers: async () => ({ scannedAt: '2026-12-12T00:00:00Z', total: 6, summary: [{ browserName: 'Google Chrome', profileName: 'Work', storage: 'local', status: 'ok', total: 6, added: 0, updated: 0, missing: 0 }] }),
    healthStatus: async () => ({ running: false, done: 0, total: 0, runs: [{ finishedAt: '2026-12-12T00:00:00Z', checked: 5, trigger: 'manual', cancelled: false, counts: { working: 5 } }] }),
    healthRun: async (r) => { runCalls.push(r); return { started: true }; }, healthCancel: async () => true,
    updateStatus: async () => ({ state: 'dev' }), updateCheck: async () => ({ state: 'dev' }), updateInstall: async () => true, importFile: async () => null,
    findDuplicates: async () => dups.findGroups(data, health).map((g) => ({ id: g.id, tier: g.tier, reasons: g.reasons, suggestedKeepId: g.suggestedKeepId, items: g.members.map((m) => lib.toDto(m, health)) })),
    mergeDuplicates: async ({ ids, keepId }) => { data = dups.mergeGroup(data, ids, keepId).data; return { merged: ids.length - 1 }; },
    dismissDuplicates: async ({ ids }) => { data = dups.dismissGroup(data, ids).data; return true; },
    restoreRemoved: async ({ ids }) => { const r = lib.restoreRemoved(data, ids); data = r.data; return { restored: r.restored }; },
    moveFolder: async ({ id, parentId }) => { data = lib.moveFolder(data, id, parentId).data; return true; }, acknowledgeHealth: async ({ ids, undo }) => { for (const i of ids) if (health[i]) health[i].ack = undo ? null : { at: 'T', status: health[i].status }; return { changed: ids.length }; },
    extStatus: async () => ({ platformSupported: true, installed: extInstalled, needsRepair: false, storeLinks: {}, folders: {}, browsers: [{ id: 'chrome', name: 'Google Chrome', registered: extInstalled }, { id: 'edge', name: 'Microsoft Edge', registered: extInstalled }, { id: 'firefox', name: 'Mozilla Firefox', registered: extInstalled }] }),
    extSetup: async () => { extInstalled = true; return { ok: true, steps: [{ name: 'Copied the extension files to a permanent folder', ok: true, detail: '' }, { name: 'Checked that a browser can start the helper', ok: true, detail: 'The helper answered.' }], folders: {} }; },
    extRemove: async () => { extInstalled = false; return true; }, extShowFolder: async (w) => { extCalls.push(['folder', w]); return 'C:\\x'; },
    extOpenPage: async (b) => { extCalls.push(['page', b]); return { opened: true, page: 'chrome://extensions' }; }, extOpenStore: async () => true, libVersion: async () => 1,
    createBackup: async () => 'x', updateSettings: async () => ({}), restoreBackup: async () => 'x', exportData: async () => null,
  };

  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  const els = {};
  for (const m of html.matchAll(/id="([^"]+)"/g)) els[m[1]] = new El('x');
  const document = { getElementById: (id) => els[id], createElement: (t) => new El(t), addEventListener() {} };
  const ctx = vm.createContext({ window: { api }, document, confirm: () => true, setTimeout, clearTimeout, setInterval, clearInterval, console });
  // The real bridge defines a non-removable global `api`; a top-level `const api` in the page script would then fail to load.
  vm.runInContext("Object.defineProperty(globalThis, 'api', { value: window.api, configurable: false })", ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/renderer/renderer.js'), 'utf8'), ctx);
  await tick();

  // Overview with data: four tiles and the browser distribution.
  assert.equal(els['view-overview'].hidden, false);
  assert.equal(findAll(els['view-overview'], (n) => n.className === 'tile').length, 9);
  assert.match(els['view-overview'].textContent, /Check your links/);   // nothing checked yet
  assert.match(els['view-overview'].textContent, /By browser/);
  assert.match(els['tree-sources'].textContent, /Google Chrome/);

  // Go to All bookmarks.
  find(els['nav-main'], (n) => /All bookmarks/.test(n.textContent) && n.tag === 'button').fire('click');
  await tick();
  assert.equal(els['view-library'].hidden, false);
  assert.equal(findAll(els.rows, (n) => n.className.startsWith('row')).length, 6);

  // Select two rows, favorite them.
  const boxes = findAll(els.rows, (n) => n.attrs.type === 'checkbox');
  boxes[0].checked = true; boxes[0].fire('change');
  boxes[1].checked = true; boxes[1].fire('change');
  assert.equal(els.bulkbar.hidden, false);
  assert.match(els.bulkbar.textContent, /2 selected/);
  find(els.bulkbar, (n) => n.textContent === 'Favorite').fire('click');
  await tick();
  assert.equal(data.bookmarks.filter((b) => b.favorite).length, 2);

  // Add a tag via bulk bar.
  const tagInput = find(els.bulkbar, (n) => n.attrs.placeholder === 'Tag name');
  tagInput.value = 'later';
  find(els.bulkbar, (n) => n.textContent === 'Add tag').fire('click');
  await tick();
  assert.equal(data.bookmarks.filter((b) => b.tags.includes('later')).length, 2);
  assert.match(els['tag-list'].textContent, /later/);

  // Search narrows results.
  els.search.value = 'Title 3'; els.search.fire('input');
  await tick(260);
  assert.equal(findAll(els.rows, (n) => n.className.startsWith('row')).length, 1);

  // Open details for the match.
  find(els.rows, (n) => n.className === 'title').fire('click');
  assert.equal(els.details.hidden, false);
  assert.match(els.details.textContent, /Title 3/);
  assert.ok(find(els.details, (n) => n.tag === 'textarea'));

  // Create a folder via the sidebar form.
  els['folder-name'].value = 'Reading';
  await els['folder-form'].listeners.submit[0]({ preventDefault() {} });
  await tick();
  assert.equal(data.folders.length, 1);
  assert.match(els['tree-folders'].textContent, /Reading/);

  // Settings view renders.
  find(els['nav-bottom'], (n) => n.tag === 'button').fire('click');
  assert.equal(els['view-settings'].hidden, false);
  assert.match(els['view-settings'].textContent, /Export as HTML/);
  // Link health view: statuses listed, check button calls the API.
  find(els['nav-main'], (n) => n.tag === 'button' && /Link health/.test(n.textContent)).fire('click');
  assert.equal(els['view-health'].hidden, false);
  assert.match(els['view-health'].textContent, /Broken/);
  assert.match(els['view-health'].textContent, /nothing is ever deleted|Nothing is sent anywhere else/);
  find(els['view-health'], (n) => n.tag === 'button' && n.textContent === 'Check all links').fire('click');
  await tick(1300);                                   // first poll sees the run finished and refreshes
  assert.equal(runCalls[0].mode, 'all');

  // Results show up as badges and filters.
  health.bm_1 = { url: data.bookmarks.find((b) => b.id === 'bm_1').url, status: 'broken', reason: 'Page not found (HTTP 404).', history: [{ t: '2026-12-01T00:00:00Z', s: 'broken', h: 404 }], checkedAt: '2026-12-01T00:00:00Z' };
  health.bm_2 = { url: data.bookmarks.find((b) => b.id === 'bm_2').url, status: 'working', history: [], checkedAt: '2026-12-01T00:00:00Z' };
  find(els['nav-main'], (n) => n.tag === 'button' && /^Overview/.test(n.textContent)).fire('click');
  await tick();
  find(els['nav-main'], (n) => n.tag === 'button' && /All bookmarks/.test(n.textContent)).fire('click');
  await tick();
  els.search.value = ''; els.search.fire('input');   // the earlier search is still applied
  await tick(260);
  assert.match(els.rows.textContent, /Broken/);
  assert.equal(findAll(els.rows, (n) => n.className.startsWith('row')).some((r) => /Working/.test(r.textContent)), false); // working links get no badge

  // Duplicates view: add a duplicate pair, merge, and see it disappear.
  data = { ...data, bookmarks: [...data.bookmarks, bm(50, { url: 'https://dupe.example/a' }), bm(51, { url: 'https://www.dupe.example/a/?utm_source=x', tags: ['dupetag'] })] };
  find(els['nav-main'], (n) => n.tag === 'button' && /Duplicates/.test(n.textContent)).fire('click');
  await tick();
  assert.equal(els['view-duplicates'].hidden, false);
  assert.match(els['view-duplicates'].textContent, /written slightly differently/);
  assert.match(els['view-duplicates'].textContent, /tracking parameters/);
  find(els['view-duplicates'], (n) => n.tag === 'button' && /Merge into/.test(n.textContent)).fire('click');
  await tick();
  assert.equal(data.bookmarks.filter((b) => b.removed).length, 1);
  assert.match(els['view-duplicates'].textContent, /No duplicates found/);

  // Settings now includes automation, import, and updates.
  find(els['nav-bottom'], (n) => n.tag === 'button').fire('click');
  assert.match(els['view-settings'].textContent, /Automatic tasks/);
  assert.match(els['view-settings'].textContent, /Import a bookmarks file/);
  assert.match(els['view-settings'].textContent, /only available in the installed app/);
  // Removed view: remove a bookmark, find it under Removed, restore it.
  find(els['nav-main'], (n) => n.tag === 'button' && /All bookmarks/.test(n.textContent)).fire('click');
  await tick();
  const before = data.bookmarks.filter((b) => !b.removed).length;
  const cb = findAll(els.rows, (n) => n.attrs.type === 'checkbox')[0];
  cb.checked = true; cb.fire('change');
  find(els.bulkbar, (n) => n.textContent === 'Remove from collection').fire('click');
  await tick();
  assert.equal(data.bookmarks.filter((b) => !b.removed).length, before - 1);
  assert.match(els['nav-main'].textContent, /Removed2/);          // the one removed here, plus the one merged earlier
  find(els['nav-main'], (n) => n.tag === 'button' && /^Removed/.test(n.textContent)).fire('click');
  await tick();
  assert.equal(findAll(els.rows, (n) => n.className.startsWith('row')).length, 2);
  const mergedRow = findAll(els.rows, (n) => n.className.startsWith('row')).find((r) => /Title 50/.test(r.textContent));
  assert.ok(mergedRow, 'merged duplicate is listed so the merge can be undone');
  find(mergedRow, (n) => n.tag === 'button' && n.textContent === 'Restore').fire('click');
  await tick();
  assert.equal(data.bookmarks.find((b) => b.id === 'bm_50').removed, false);
  assert.equal(data.bookmarks.filter((b) => b.removed).length, 1);
  find(els['nav-main'], (n) => n.tag === 'button' && /^Removed/.test(n.textContent)).fire('click');
  await tick();
  find(els.rows, (n) => n.tag === 'button' && n.textContent === 'Restore').fire('click');
  await tick();
  assert.equal(data.bookmarks.filter((b) => b.removed).length, 0);

  // Manual confirmation for a bot-protected link.
  const target = data.bookmarks.find((b) => !b.removed);
  health[target.id] = { url: target.url, status: 'verification-required', reason: 'The site is asking for a human check.', history: [], checkedAt: '2026-12-01T00:00:00Z' };
  find(els['nav-main'], (n) => n.tag === 'button' && /All bookmarks/.test(n.textContent)).fire('click');
  els.search.value = target.title; els.search.fire('input');
  await tick(300);
  find(els.rows, (n) => n.className === 'title').fire('click');
  find(els.details, (n) => n.tag === 'button' && /I checked it/.test(n.textContent)).fire('click');
  await tick();
  assert.equal(health[target.id].ack.status, 'verification-required');
  assert.ok(find(els.details, (n) => n.tag === 'button' && /Undo/.test(n.textContent)), 'undo offered once confirmed');

  // Moving a folder from its own toolbar.
  const f = data.folders[0];
  find(els['tree-folders'], (n) => n.tag === 'button' && /Reading/.test(n.textContent)).fire('click');
  await tick();
  assert.ok(find(els['folder-actions'], (n) => n.attrs['aria-label'] === 'Move this folder'), 'move control shown for a folder');
  // Browser extension: one click sets up the connection, then guides the one step browsers reserve for the user.
  find(els['nav-bottom'], (n) => n.tag === 'button').fire('click');
  await tick();
  assert.match(els['view-settings'].textContent, /Browser extension/);
  assert.match(els['view-settings'].textContent, /Not set up/);
  assert.equal(find(els['view-settings'], (n) => /Last step/.test(n.textContent) && n.tag === 'h3'), null, 'no manual step shown before setup');
  find(els['view-settings'], (n) => n.tag === 'button' && n.textContent === 'Set up browser extension').fire('click');
  await tick(60);
  assert.match(els['view-settings'].textContent, /Connection ready/);
  assert.match(els['view-settings'].textContent, /The helper answered|Done/);
  assert.match(els['view-settings'].textContent, /Last step: add the extension to your browser/);
  assert.match(els['view-settings'].textContent, /do not let any program install an extension silently/);
  find(els['view-settings'], (n) => n.tag === 'button' && n.textContent === 'Open Google Chrome').fire('click');
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(extCalls)), [['folder', 'chromium'], ['page', 'chrome']]);
  find(els['view-settings'], (n) => n.tag === 'button' && n.textContent === 'Remove').fire('click');
  await tick();
  assert.match(els['view-settings'].textContent, /Not set up/);
});
