'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Scheduler } = require('../src/main/scheduler');
const { parseBookmarkFile, parseNetscapeHtml } = require('../src/main/importFile');
const { mergeScan } = require('../src/main/importer');
const lib = require('../src/main/library');
const { Store } = require('../src/main/storage/store');

// ---- Scheduler -------------------------------------------------------------
function task(name, o = {}) {
  const t = { name, ran: 0, last: o.last ?? null, enabled: () => o.enabled !== false, everyMs: () => o.every ?? 1000, getLast: () => t.last, setLast: (v) => { t.last = v; }, run: async () => { t.ran++; if (o.throws) throw new Error('boom'); } };
  return t;
}
test('scheduler runs due tasks once, skips disabled and not-yet-due ones', async () => {
  let now = 10000;
  const a = task('a'); const b = task('b', { enabled: false }); const c = task('c', { last: 9500 });
  const errors = [];
  const s = new Scheduler({ tasks: [a, b, c], now: () => now, onError: (n, e) => errors.push(n) });
  assert.deepEqual(await s.tick(), ['a']);
  assert.deepEqual(await s.tick(), []);            // a not due again yet
  now += 1000;
  assert.deepEqual(await s.tick(), ['a', 'c']);
  assert.equal(b.ran, 0);
});
test('scheduler: a throwing task is reported, does not stop others, and does not hot-loop', async () => {
  let now = 5000;
  const bad = task('bad', { throws: true }); const good = task('good');
  const errors = [];
  let after = 0;
  const s = new Scheduler({ tasks: [bad, good], now: () => now, onError: (n) => errors.push(n), afterTick: async () => { after++; } });
  await s.tick(); await s.tick();
  assert.deepEqual(errors, ['bad']);
  assert.equal(bad.ran, 1); assert.equal(good.ran, 1); assert.equal(after, 2);
});
test('scheduler ignores overlapping ticks', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const slow = { name: 's', enabled: () => true, everyMs: () => 1, getLast: () => null, setLast() {}, run: () => gate };
  const s = new Scheduler({ tasks: [slow] });
  const first = s.tick();
  assert.deepEqual(await s.tick(), []);
  release(); await first;
});
test('newest backup time is read from the folder name', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bm-nb-'));
  const st = new Store(dir); await st.init();
  assert.equal(await st.newestBackupAt(), null);
  const name = await st.createBackup('x');
  const at = await st.newestBackupAt();
  assert.ok(Math.abs(at - Date.now()) < 5000, name);
});

// ---- File import ---------------------------------------------------------
const NETSCAPE = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<TITLE>Bookmarks</TITLE><H1>Bookmarks</H1>
<DL><p>
  <DT><H3 ADD_DATE="1700000000">Bookmarks bar</H3>
  <DL><p>
    <DT><A HREF="https://a.example/?x=1&amp;y=2" ADD_DATE="1700000100" TAGS="t1, t2">A &lt;b&gt; &amp; co</A>
    <DT><H3>Dev</H3>
    <DL><p>
      <DT><A HREF='https://b.example/'>B</A>
    </DL><p>
    <DT><H3>Empty</H3><DL><p></DL><p>
  </DL><p>
  <DT><A HREF="https://top.example/">Top level</A>
  <DT><A HREF="">No url</A>
</DL><p>`;
test('netscape html: nesting, entities, dates, tags, quotes', () => {
  const b = parseNetscapeHtml(NETSCAPE);
  assert.equal(b.length, 3);
  assert.equal(b[0].url, 'https://a.example/?x=1&y=2');
  assert.equal(b[0].title, 'A <b> & co');
  assert.deepEqual(b[0].sourcePath, ['Bookmarks bar']);
  assert.deepEqual(b[0].tags, ['t1', 't2']);
  assert.equal(b[0].addedAt, '2023-11-14T22:15:00.000Z');
  assert.deepEqual(b[1].sourcePath, ['Bookmarks bar', 'Dev']);
  assert.deepEqual(b[2].sourcePath, []);
});
test('file import merges like a browser source and is idempotent', () => {
  const src = parseBookmarkFile(NETSCAPE, 'export.html');
  const empty = { bookmarks: [], folders: [], tags: [], sources: {} };
  const t1 = mergeScan(empty, { sources: [src] }, 'T1');
  assert.equal(t1.data.bookmarks.length, 3);
  assert.deepEqual(t1.data.bookmarks[0].tags, ['t1', 't2']);
  assert.equal(t1.data.bookmarks[0].browser, 'file');
  const t2 = mergeScan(t1.data, { sources: [parseBookmarkFile(NETSCAPE, 'export.html')] }, 'T2');
  assert.equal(t2.data.bookmarks.length, 3);
  assert.equal(t2.summary[0].added, 0);
});
test('JSON export round-trips user data; removed items are skipped; junk is rejected', () => {
  const exported = JSON.stringify({ settings: {}, bookmarks: [
    { id: 'x', url: 'https://a.example/', title: 'A', sourcePath: ['Bar'], tags: ['keep'], notes: 'n', favorite: true },
    { id: 'y', url: 'https://gone.example/', removed: true }, { nope: 1 }] });
  const t = mergeScan({ bookmarks: [], folders: [], tags: [], sources: {} }, { sources: [parseBookmarkFile(exported, 'mine.json')] }, 'T');
  assert.equal(t.data.bookmarks.length, 1);
  assert.deepEqual([t.data.bookmarks[0].favorite, t.data.bookmarks[0].notes, t.data.bookmarks[0].tags], [true, 'n', ['keep']]);
  assert.throws(() => parseBookmarkFile('{"a":1}', 'x.json'), /not a Bookmark Manager export/);
  assert.throws(() => parseBookmarkFile('{ nope', 'x.json'), /not valid JSON/);
  assert.equal(parseBookmarkFile('<html>nothing</html>', 'x.html').bookmarks.length, 0);
});
test('hostile imported tags and notes are capped', () => {
  const j = JSON.stringify({ bookmarks: [{ url: 'https://a.example/', tags: Array.from({ length: 50 }, (_, i) => 'x'.repeat(100) + i), notes: 'n'.repeat(9999) }] });
  const t = mergeScan({ bookmarks: [], folders: [], tags: [], sources: {} }, { sources: [parseBookmarkFile(j, 'a.json')] }, 'T').data.bookmarks[0];
  assert.equal(t.tags.length, 20); assert.ok(t.tags.every((x) => x.length <= 40)); assert.equal(t.notes.length, 5000);
});

// ---- Library + health ----------------------------------------------------
const bm = (i, o = {}) => ({ id: `b${i}`, source: 's', browser: 'chrome', profile: 'P', url: `https://s${i}.example/`, title: `T${i}`, sourcePath: [], tags: [], ...o });
test('library filters and counts by link health, ignoring stale results', () => {
  const data = { bookmarks: [bm(1), bm(2), bm(3), bm(4)], folders: [] };
  const health = {
    b1: { url: 'https://s1.example/', status: 'working', history: [] },
    b2: { url: 'https://s2.example/', status: 'broken', reason: 'Page not found', history: [] },
    b3: { url: 'https://CHANGED.example/', status: 'broken', history: [] },   // address changed since the check
  };
  const n = (h) => lib.queryBookmarks(data, { health: h }, new Date(), health).total;
  assert.equal(n(['working']), 1);
  assert.equal(n(['broken']), 1);
  assert.equal(n(['unchecked']), 2);                      // b3 (stale) and b4
  assert.equal(n(['broken', 'working']), 2);
  assert.equal(n('broken'), 1);                           // a single string is accepted
  assert.equal(n(['nonsense']), 4);                       // unknown values are ignored
  const s = lib.stats(data, new Date(), health, { groups: 2, extra: 3 });
  assert.deepEqual([s.byHealth.working, s.byHealth.broken, s.byHealth.unchecked], [1, 1, 2]);
  assert.deepEqual(s.duplicates, { groups: 2, extra: 3 });
  const dto = lib.queryBookmarks(data, { health: ['broken'] }, new Date(), health).items[0];
  assert.equal(dto.health.label, 'Broken');
  assert.equal(dto.health.reason, 'Page not found');
});
