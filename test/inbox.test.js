'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readInbox, applySaves, processInbox, startInbox, startHeartbeat, validateSaved } = require('../src/main/nativehost/inbox');
const { Store } = require('../src/main/storage/store');
const lib = require('../src/main/library');
const dup = require('../src/main/duplicates');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bm-inbox-'));
const put = (dir, name, obj) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), typeof obj === 'string' ? obj : JSON.stringify(obj)); };
const save = (o = {}) => ({ v: 1, type: 'save', at: '2026-12-12T10:00:00.000Z', url: 'https://a.example/x', title: 'A', tags: ['t'], ...o });
const empty = () => ({ bookmarks: [], folders: [], tags: [], sources: {} });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('valid saves are read; junk, oversize, wrong-type, and foreign files are discarded without effect', async () => {
  const dir = tmp();
  put(dir, 'save-1-aa.json', save());
  put(dir, 'save-2-bb.json', save({ url: 'javascript:alert(1)' }));
  put(dir, 'save-3-cc.json', save({ type: 'other' }));
  put(dir, 'save-4-dd.json', '{nope');
  put(dir, 'save-5-ee.json', save({ title: 'x'.repeat(70000) }));
  put(dir, 'notes.txt', 'hello');
  put(dir, '.tmp-abc', '{"half');
  put(dir, 'rescan.hint', { v: 1 });
  const r = await readInbox(dir);
  assert.deepEqual(r.saves.map((s) => s.item.url), ['https://a.example/x']);
  assert.equal(r.rescan, true);
  assert.ok(!r.handled.includes('.tmp-abc'), 'writes in progress are left alone');
  assert.deepEqual(r.handled.sort(), ['notes.txt', 'rescan.hint', 'save-1-aa.json', 'save-2-bb.json', 'save-3-cc.json', 'save-4-dd.json', 'save-5-ee.json']);
});

test('validation re-checks everything the host already checked', () => {
  assert.equal(validateSaved(save({ url: 'file:///c:/x' })), null);
  assert.equal(validateSaved(null), null);
  const v = validateSaved(save({ title: ' a\u0000b ', tags: ['X', 'x', 'y', 5, 'z'.repeat(99)], at: 'garbage' }));
  assert.equal(v.title, 'a b');
  assert.deepEqual(v.tags.slice(0, 2), ['X', 'y']);
  assert.ok(v.tags.every((t) => t.length <= 40));
  assert.equal(v.at, null);
});

test('saves create bookmarks; saving again refreshes, merges tags, and restores removed ones', () => {
  const item = { url: 'https://a.example/x', title: 'First', tags: ['one'], at: '2026-01-01T00:00:00.000Z' };
  let r = applySaves(empty(), [item], 'T1');
  assert.equal(r.added, 1);
  const b = r.data.bookmarks[0];
  assert.deepEqual([b.browser, b.storage, b.sourcePath, b.addedAt, b.firstSeenAt], ['saved', 'saved', ['Saved with the extension'], '2026-01-01T00:00:00.000Z', 'T1']);
  assert.match(b.id, /^bm_[0-9a-f]{16}$/);
  r = applySaves(r.data, [{ ...item, title: 'Second', tags: ['ONE', 'two'] }], 'T2');
  assert.deepEqual([r.added, r.updated], [0, 1]);
  assert.deepEqual([r.data.bookmarks[0].title, r.data.bookmarks[0].tags], ['Second', ['one', 'two']]);
  const removed = lib.applyBulk(r.data, [b.id], 'remove', null, 'T3').data;
  assert.equal(lib.queryBookmarks(removed, {}).total, 0);
  r = applySaves(removed, [item], 'T4');
  assert.equal(lib.queryBookmarks(r.data, {}).total, 1);        // saving again is an explicit request, so it returns
});

test('a saved page that also exists in a browser shows up as a duplicate to review, never merged automatically', () => {
  const inBrowser = { id: 'bm_x', sourceKey: 's|1', source: 'chrome|P|local', browser: 'chrome', profile: 'P', storage: 'local', url: 'https://a.example/x', title: 'A', sourcePath: [], tags: [], notes: '' };
  const r = applySaves({ ...empty(), bookmarks: [inBrowser] }, [{ url: 'https://a.example/x', title: 'A', tags: [], at: null }], 'T');
  assert.equal(r.data.bookmarks.length, 2);
  assert.equal(dup.findGroups(r.data)[0].tier, 'exact');
});

test('processInbox stores saves, then deletes the files; a failed write keeps them for the next pass', async () => {
  const root = tmp();
  const store = new Store(path.join(root, 'data')); await store.init();
  put(store.inboxDir, 'save-1-aa.json', save());
  put(store.inboxDir, 'save-2-bb.json', save({ url: 'https://b.example/' }));
  let rescans = 0;
  const r = await processInbox({ dir: store.inboxDir, store, onRescan: () => rescans++ });
  assert.equal(r.added, 2);
  assert.equal(store.getBookmarks().bookmarks.length, 2);
  assert.deepEqual(fs.readdirSync(store.inboxDir), []);
  assert.equal(rescans, 0);

  put(store.inboxDir, 'save-3-cc.json', save({ url: 'https://c.example/' }));
  put(store.inboxDir, 'rescan.hint', { v: 1 });
  const real = store.updateBookmarks.bind(store);
  store.updateBookmarks = async () => { throw new Error('disk full'); };
  await assert.rejects(processInbox({ dir: store.inboxDir, store }), /disk full/);
  assert.ok(fs.existsSync(path.join(store.inboxDir, 'save-3-cc.json')), 'file kept after a failed write');
  store.updateBookmarks = real;
  const r2 = await processInbox({ dir: store.inboxDir, store, onRescan: () => rescans++ });
  assert.equal(r2.added, 1);
  assert.equal(rescans, 1);
});

test('at most 200 saves are taken per pass', async () => {
  const dir = tmp();
  for (let i = 0; i < 230; i++) put(dir, `save-${String(i).padStart(4, '0')}-aa.json`, save({ url: `https://s${i}.example/` }));
  const r = await readInbox(dir);
  assert.equal(r.saves.length, 200);
  assert.equal(r.handled.length, 200);
});

test('the watcher picks up new files quickly, and polling is the safety net', async () => {
  const dir = tmp(); let runs = 0;
  const w = startInbox({ dir, run: async () => { runs++; }, pollMs: 120, debounceMs: 20 });
  await sleep(60);
  const afterStart = runs;
  put(dir, 'save-1-aa.json', save());
  await sleep(200);
  assert.ok(runs > afterStart, 'ran after a file appeared');
  w.stop();
  const n = runs; await sleep(250);
  assert.equal(runs, n, 'stopped');
});

test('the heartbeat file appears, refreshes, and is removed on stop', async () => {
  const dir = path.join(tmp(), 'native');
  const h = startHeartbeat(dir, 40);
  const f = path.join(dir, 'app-running.json');
  const first = JSON.parse(fs.readFileSync(f, 'utf8')).at;
  await sleep(120);
  assert.ok(JSON.parse(fs.readFileSync(f, 'utf8')).at > first);
  h.stop();
  assert.equal(fs.existsSync(f), false);
});
