'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../src/main/library');
const { Store } = require('../src/main/storage/store');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const NOW = new Date('2026-12-12T00:00:00Z');
function bm(i, over = {}) {
  return {
    id: `bm_${i}`, sourceKey: `s|${i}`, source: 'chrome|P|local', browser: 'chrome', profile: 'P', profileName: 'Work', storage: 'local',
    url: `https://site${i}.example/page`, title: `Title ${i}`, sourcePath: ['Bookmarks bar'], addedAt: `2024-01-0${(i % 9) + 1}T00:00:00Z`,
    firstSeenAt: '2026-12-01T00:00:00Z', favorite: false, tags: [], notes: '', missingAtSource: false, ...over,
  };
}
const data = (list, folders = []) => ({ bookmarks: list, folders, tags: [], sources: {} });

test('search: all terms must match across title, url, notes, tags, path', () => {
  const d = data([bm(1, { title: 'Rust book', tags: ['learn'] }), bm(2, { title: 'Cooking', notes: 'rust remover recipe' }), bm(3)]);
  assert.equal(lib.queryBookmarks(d, { text: 'rust' }).total, 2);
  assert.equal(lib.queryBookmarks(d, { text: 'rust learn' }).total, 1);
  assert.equal(lib.queryBookmarks(d, { text: 'SITE3.EXAMPLE' }).total, 1);
});

test('filters: browser, source path prefix, favorite, missing, tag, recent', () => {
  const d = data([
    bm(1, { browser: 'firefox', source: 'firefox|x|places' }),
    bm(2, { sourcePath: ['Bookmarks bar', 'Dev'], favorite: true }),
    bm(3, { missingAtSource: true, tags: ['Read'] }),
    bm(4, { firstSeenAt: '2025-01-01T00:00:00Z' }),
  ]);
  const n = (q) => lib.queryBookmarks(d, q, NOW).total;
  assert.equal(n({ browser: 'firefox' }), 1);
  assert.equal(n({ pathPrefix: ['Bookmarks bar', 'Dev'] }), 1);
  assert.equal(n({ pathPrefix: ['Bookmarks bar'] }), 4);
  assert.equal(n({ favorite: true }), 1);
  assert.equal(n({ missing: true }), 1);
  assert.equal(n({ tag: 'read' }), 1);
  assert.equal(n({ recentDays: 30 }), 3);
});

test('sort and group: dates sort missing last; grouping orders by group first', () => {
  const d = data([bm(1, { addedAt: null }), bm(2, { addedAt: '2020-01-01T00:00:00Z' }), bm(3, { addedAt: '2021-01-01T00:00:00Z' })]);
  assert.deepEqual(lib.queryBookmarks(d, { sort: 'addedAt', dir: 'asc' }).items.map((i) => i.id), ['bm_2', 'bm_3', 'bm_1']);
  assert.deepEqual(lib.queryBookmarks(d, { sort: 'addedAt', dir: 'desc' }).items.map((i) => i.id), ['bm_3', 'bm_2', 'bm_1']);
  const g = lib.queryBookmarks(data([bm(1, { browser: 'firefox' }), bm(2), bm(3, { browser: 'firefox' })]), { groupBy: 'browser' });
  assert.deepEqual(g.items.map((i) => i.group), ['Google Chrome', 'Mozilla Firefox', 'Mozilla Firefox']);
});

test('pagination reports the full total', () => {
  const d = data(Array.from({ length: 30 }, (_, i) => bm(i)));
  const r = lib.queryBookmarks(d, { limit: 10, offset: 20 });
  assert.equal(r.items.length, 10);
  assert.equal(r.total, 30);
});

test('hostile query input is reduced to safe defaults', () => {
  const q = lib.sanitizeQuery({ sort: '__proto__', dir: 5, groupBy: {}, limit: 1e9, offset: -4, pathPrefix: 'x', text: 7, favorite: 'yes' });
  assert.equal(q.sort, 'title'); assert.equal(q.dir, 'asc'); assert.equal(q.groupBy, 'none');
  assert.equal(q.limit, 500); assert.equal(q.offset, 0); assert.equal(q.pathPrefix, null);
  assert.equal(q.text, ''); assert.equal(q.favorite, false);
});

test('removed bookmarks disappear from queries, stats, and facets', () => {
  const d = data([bm(1), bm(2, { removed: true })]);
  assert.equal(lib.queryBookmarks(d, {}).total, 1);
  assert.equal(lib.stats(d, NOW).total, 1);
  assert.equal(lib.facets(d).browsers[0].count, 1);
});

test('stats: distribution, favorites, missing, recent, last scan', () => {
  const d = data([bm(1, { favorite: true }), bm(2, { browser: 'edge', source: 'edge|D|local', missingAtSource: true })]);
  d.sources = { a: { lastScanAt: '2026-12-10T00:00:00Z' }, b: { lastScanAt: '2026-12-11T00:00:00Z' } };
  const s = lib.stats(d, NOW);
  assert.equal(s.total, 2); assert.equal(s.favorites, 1); assert.equal(s.missing, 1); assert.equal(s.recentCount, 2);
  assert.equal(s.byBrowser.length, 2); assert.equal(s.lastScanAt, '2026-12-11T00:00:00Z');
});

test('facets: nested source tree with cumulative counts, tags merged case-insensitively', () => {
  const d = data([bm(1, { sourcePath: ['Bookmarks bar', 'Dev'], tags: ['Read'] }), bm(2, { sourcePath: ['Bookmarks bar'], tags: ['read'] })]);
  const f = lib.facets(d);
  const src = f.browsers[0].sources[0];
  assert.equal(src.count, 2);
  assert.equal(src.children[0].name, 'Bookmarks bar'); assert.equal(src.children[0].count, 2);
  assert.deepEqual(src.children[0].children[0].path, ['Bookmarks bar', 'Dev']);
  assert.equal(f.tags.length, 1); assert.equal(f.tags[0].count, 2);
});

test('bulk: tags, favorite, notes, move, and validation', () => {
  let d = data([bm(1), bm(2)]);
  d = lib.applyBulk(d, ['bm_1', 'bm_2'], 'addTag', '  Work  stuff ').data;
  assert.deepEqual(d.bookmarks[0].tags, ['Work stuff']);
  assert.equal(lib.applyBulk(d, ['bm_1'], 'addTag', 'work STUFF').changed, 0); // case-insensitive duplicate
  d = lib.applyBulk(d, ['bm_1'], 'removeTag', 'WORK stuff').data;
  assert.deepEqual(d.bookmarks[0].tags, []);
  d = lib.applyBulk(d, ['bm_1'], 'setFavorite', true).data;
  assert.equal(d.bookmarks[0].favorite, true);
  d = lib.applyBulk(d, ['bm_1'], 'setNotes', 'hello').data;
  assert.equal(d.bookmarks[0].notes, 'hello');
  assert.throws(() => lib.applyBulk(d, ['bm_1'], 'addTag', '   '), /Enter a tag/);
  assert.throws(() => lib.applyBulk(d, ['bm_1'], 'explode', 1), /Unknown action/);
  assert.throws(() => lib.applyBulk(d, 'bm_1', 'remove'), /Invalid selection/);
  assert.throws(() => lib.applyBulk(d, ['bm_1'], 'moveToFolder', 'f_nope'), /no longer exists/);
});

test('bulk does not mutate the input data', () => {
  const d = data([bm(1)]);
  lib.applyBulk(d, ['bm_1'], 'setFavorite', true);
  assert.equal(d.bookmarks[0].favorite, false);
});

test('folders: create, nest, unique names, rename, delete moves contents up', () => {
  let d = data([bm(1)]);
  let r = lib.createFolder(d, 'Work'); d = r.data; const work = r.id;
  r = lib.createFolder(d, 'Docs', work); d = r.data; const docs = r.id;
  assert.throws(() => lib.createFolder(d, 'work'), /already exists/);
  assert.throws(() => lib.createFolder(d, ' '), /Folder names/);
  assert.throws(() => lib.createFolder(d, 'x', 'f_missing'), /not found/);
  d = lib.applyBulk(d, ['bm_1'], 'moveToFolder', docs).data;
  assert.equal(lib.queryBookmarks(d, { folderId: work }).total, 1); // includes subfolders
  d = lib.renameFolder(d, docs, 'Documents').data;
  d = lib.deleteFolder(d, docs).data;
  assert.equal(d.bookmarks[0].folderId, work);
  assert.equal(d.bookmarks.length, 1); // bookmarks survive
  assert.equal(lib.facets(d).folders[0].count, 1);
});

test('folder nesting depth is limited', () => {
  let d = data([]); let parent = null;
  for (let i = 0; i < lib.LIMITS.folderDepth; i++) { const r = lib.createFolder(d, `f${i}`, parent); d = r.data; parent = r.id; }
  assert.throws(() => lib.createFolder(d, 'too deep', parent), /nested up to/);
});

test('soft remove survives a rescan so the bookmark is not re-added', () => {
  const { mergeScan } = require('../src/main/importer');
  const d0 = data([bm(1, { sourceKey: 'chrome|P|local|g1', source: 'chrome|P|local' })]);
  const removed = lib.applyBulk(d0, ['bm_1'], 'remove', null, 'T').data;
  const scan = { sources: [{ sourceKey: 'chrome|P|local', browser: 'chrome', profile: 'P', profileName: 'Work', storage: 'local', status: 'ok', bookmarks: [{ sourceId: 'g1', url: 'https://site1.example/page', title: 'Title 1', sourcePath: ['Bookmarks bar'], addedAt: null }] }] };
  const merged = mergeScan(removed, scan, 'T2');
  assert.equal(merged.data.bookmarks.length, 1);
  assert.equal(merged.summary[0].added, 0);
  assert.equal(lib.queryBookmarks(merged.data, {}).total, 0);
});

test('netscape export nests by browser/profile/folder and escapes markup', () => {
  const d = data([bm(1, { title: 'A <b>&"x"</b>', url: 'https://e.example/?a=1&b="2"', tags: ['t1', 't2'], sourcePath: ['Bookmarks bar', 'Dev'] })]);
  const html = lib.toNetscapeHtml(d);
  assert.match(html, /<H3>Google Chrome<\/H3>/);
  assert.match(html, /<H3>Dev<\/H3>/);
  assert.match(html, /HREF="https:\/\/e\.example\/\?a=1&amp;b=&quot;2&quot;"/);
  assert.match(html, /TAGS="t1,t2"/);
  assert.ok(!html.includes('<b>'));
});

test('store.updateBookmarks serializes concurrent read-modify-write', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bm-upd-'));
  const s = new Store(dir); await s.init();
  await s.saveBookmarks(data([bm(1)]));
  await Promise.all(Array.from({ length: 10 }, (_, i) => s.updateBookmarks(async (cur) => ({
    data: { ...cur, bookmarks: [...cur.bookmarks, bm(100 + i)] }, result: null,
  }))));
  assert.equal(s.getBookmarks().bookmarks.length, 11); // no lost updates
  await s.updateBookmarks(async (cur) => ({ data: { ...cur, bookmarks: [] }, write: false, result: null }));
  assert.equal(s.getBookmarks().bookmarks.length, 11); // write:false leaves data alone
});
