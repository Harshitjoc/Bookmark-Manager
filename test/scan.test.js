'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { scanAll } = require('../src/main/browsers/scanner');
const { webkitToIso } = require('../src/main/browsers/chromium');
const { mergeScan } = require('../src/main/importer');
const { mozlz4Literal, write, url, folder, chromeFile, mkEnv } = require('./helpers');

const empty = () => ({ bookmarks: [], folders: [], tags: [], sources: {} });

/** A machine shaped like the real discovery report. */
function realisticMachine() {
  const { env } = mkEnv();
  const chrome = path.join(env.LOCALAPPDATA, 'Google/Chrome/User Data');
  write(path.join(chrome, 'Local State'), JSON.stringify({ profile: { info_cache: {
    Default: { name: 'Person 1' }, 'Profile 12': { name: 'Harsh' }, 'Profile 13': { name: 'Your Chrome', user_name: 'x@y.z' } } } }));
  fs.mkdirSync(path.join(chrome, 'Default'), { recursive: true });          // no Bookmarks file
  fs.mkdirSync(path.join(chrome, 'Profile 12'), { recursive: true });       // no Bookmarks file
  write(path.join(chrome, 'Profile 13/Bookmarks'), chromeFile({
    bookmark_bar: folder('Bookmarks bar', [url('A', 'https://a.example/', 'g1'), folder('Dev', [url('B', 'https://b.example/', 'g2')])]),
    other: folder('Other bookmarks', [url('C', 'https://c.example/', 'g3')]),
    synced: folder('Mobile bookmarks', []),
  }, { sync_metadata: 'abc' }));

  const edge = path.join(env.LOCALAPPDATA, 'Microsoft/Edge/User Data');
  write(path.join(edge, 'Local State'), JSON.stringify({ profile: { info_cache: { Default: { name: 'Profile 1' } } } }));
  write(path.join(edge, 'Default/Bookmarks'), chromeFile({
    bookmark_bar: folder('Favorites bar', [url('E', 'https://e.example/', 'e1')]),
    workspaces_v2: folder('Workspaces', [{ type: 'workspace', name: 'W' }]),
  }));

  const opera = path.join(env.APPDATA, 'Opera Software/Opera Stable');
  write(path.join(opera, 'Local State'), JSON.stringify({ profile: { info_cache: { Default: {}, 'Opera Stable': {} } } }));
  write(path.join(opera, 'Default/Bookmarks'), chromeFile({
    bookmark_bar: folder('Bookmarks bar', []),
    custom_root: { speedDial: folder('Speed dial', [url('SD', 'https://sd.example/', 'o1')]), trash: folder('Trash', [url('T', 'https://trash.example/', 'o2')]) },
  }));

  const ff = path.join(env.APPDATA, 'Mozilla/Firefox');
  write(path.join(ff, 'profiles.ini'), '[Profile0]\nName=default\nIsRelative=1\nPath=Profiles/aaa.default\n\n[Profile1]\nName=default-release\nIsRelative=1\nPath=Profiles/bbb.default-release\nDefault=1\n');
  fs.mkdirSync(path.join(ff, 'Profiles/aaa.default'), { recursive: true }); // unused profile
  write(path.join(ff, 'Profiles/bbb.default-release/places.sqlite'), 'x');
  const moz = { root: 'placesRoot', type: 'text/x-moz-place-container', children: [
    { root: 'toolbarFolder', type: 'text/x-moz-place-container', children: [
      { type: 'text/x-moz-place', guid: 'f1', uri: 'https://f.example/', title: 'F', dateAdded: 1700000000000000 },
      { type: 'text/x-moz-place-separator' },
      { type: 'text/x-moz-place', guid: 'q', uri: 'place:sort=8', title: 'Most visited' },
      { type: 'text/x-moz-place-container', title: 'Sub', children: [{ type: 'text/x-moz-place', guid: 'f2', uri: 'https://g.example/', title: 'G' }] },
    ] },
    { root: 'tagsFolder', type: 'text/x-moz-place-container', children: [{ type: 'text/x-moz-place', guid: 'tg', uri: 'https://tag.example/' }] },
  ] };
  write(path.join(ff, 'Profiles/bbb.default-release/bookmarkbackups/bookmarks-2026-01-01_2_x.jsonlz4'), mozlz4Literal(Buffer.from(JSON.stringify(moz))));
  return { env, chrome, edge, opera };
}

test('webkit timestamps convert; junk becomes null', () => {
  assert.ok(webkitToIso('13300000000000000').startsWith('2022-06-18'));
  assert.equal(webkitToIso('0'), null);
  assert.equal(webkitToIso('abc'), null);
});

test('scan handles the real-world layout', async () => {
  const { env } = realisticMachine();
  const scan = await scanAll(env);
  const by = Object.fromEntries(scan.sources.map((s) => [s.sourceKey, s]));
  // Empty Chrome profiles and the stale Opera entry produce no source.
  assert.deepEqual(Object.keys(by).sort(), ['chrome|Profile 13|local', 'edge|Default|local', 'firefox|bbb.default-release|places', 'opera|Default|local']);
  assert.equal(by['chrome|Profile 13|local'].bookmarks.length, 3);
  const dev = by['chrome|Profile 13|local'].bookmarks.find((b) => b.title === 'B');
  assert.deepEqual(dev.sourcePath, ['Bookmarks bar', 'Dev']);
  assert.equal(by['edge|Default|local'].bookmarks.length, 1);          // workspaces ignored
  const sd = by['opera|Default|local'].bookmarks;
  assert.equal(sd.length, 1);                                           // custom_root read, trash skipped
  assert.equal(sd[0].url, 'https://sd.example/');
  const ff = by['firefox|bbb.default-release|places'];
  assert.deepEqual(ff.bookmarks.map((b) => b.url).sort(), ['https://f.example/', 'https://g.example/']); // no place:, no tags
  assert.deepEqual(ff.bookmarks.find((b) => b.title === 'G').sourcePath, ['Bookmarks toolbar', 'Sub']);
  assert.ok(ff.snapshotAt);
});

test('account storage is read as its own source', async () => {
  const { env, chrome } = realisticMachine();
  write(path.join(chrome, 'Profile 13/AccountBookmarks'), chromeFile({ bookmark_bar: folder('Bookmarks bar', [url('Z', 'https://z.example/', 'z1')]) }));
  const scan = await scanAll(env);
  const acc = scan.sources.find((s) => s.sourceKey === 'chrome|Profile 13|account');
  assert.equal(acc.bookmarks.length, 1);
});

test('import is idempotent and preserves user data', async () => {
  const { env } = realisticMachine();
  const t1 = mergeScan(empty(), await scanAll(env), '2026-12-12T00:00:00Z');
  assert.equal(t1.data.bookmarks.length, 7);
  assert.ok(t1.summary.every((s) => s.added === s.total));
  t1.data.bookmarks[0].favorite = true;
  t1.data.bookmarks[0].tags = ['keep'];
  const ids = t1.data.bookmarks.map((b) => b.id);
  const t2 = mergeScan(t1.data, await scanAll(env), '2026-12-13T00:00:00Z');
  assert.equal(t2.data.bookmarks.length, 7);
  assert.ok(t2.summary.every((s) => !s.added && !s.updated && !s.missing));
  assert.deepEqual(t2.data.bookmarks.map((b) => b.id), ids);
  assert.equal(t2.data.bookmarks[0].favorite, true);
  assert.deepEqual(t2.data.bookmarks[0].tags, ['keep']);
});

test('removed bookmarks are flagged, never deleted, and recover', async () => {
  const { env, chrome } = realisticMachine();
  const t1 = mergeScan(empty(), await scanAll(env), 'T1');
  const file = path.join(chrome, 'Profile 13/Bookmarks');
  const original = fs.readFileSync(file, 'utf8');
  write(file, chromeFile({ bookmark_bar: folder('Bookmarks bar', [url('A', 'https://a.example/', 'g1')]), other: folder('Other bookmarks', []) }));
  const t2 = mergeScan(t1.data, await scanAll(env), 'T2');
  const chromeSum = t2.summary.find((s) => s.sourceKey === 'chrome|Profile 13|local');
  assert.equal(chromeSum.missing, 2);
  assert.equal(t2.data.bookmarks.length, 7);
  const gone = t2.data.bookmarks.filter((b) => b.missingAtSource);
  assert.equal(gone.length, 2);
  assert.equal(gone[0].missingSince, 'T2');
  write(file, original);
  const t3 = mergeScan(t2.data, await scanAll(env), 'T3');
  assert.equal(t3.data.bookmarks.filter((b) => b.missingAtSource).length, 0);
});

test('a source that fails to read flags nothing missing', async () => {
  const { env, chrome } = realisticMachine();
  const t1 = mergeScan(empty(), await scanAll(env), 'T1');
  write(path.join(chrome, 'Profile 13/Bookmarks'), '{ half-written');
  const scan = await scanAll(env);
  const bad = scan.sources.find((s) => s.sourceKey === 'chrome|Profile 13|local');
  assert.equal(bad.status, 'error');
  const t2 = mergeScan(t1.data, scan, 'T2');
  assert.equal(t2.data.bookmarks.filter((b) => b.missingAtSource).length, 0);
  assert.match(t2.summary.find((s) => s.status === 'error').error, /not valid JSON/);
});

test('title and folder changes update in place', async () => {
  const { env, chrome } = realisticMachine();
  const t1 = mergeScan(empty(), await scanAll(env), 'T1');
  write(path.join(chrome, 'Profile 13/Bookmarks'), chromeFile({
    bookmark_bar: folder('Bookmarks bar', [url('A renamed', 'https://a.example/', 'g1'), folder('Moved', [url('B', 'https://b.example/', 'g2')])]),
    other: folder('Other bookmarks', [url('C', 'https://c.example/', 'g3')]),
  }));
  const t2 = mergeScan(t1.data, await scanAll(env), 'T2');
  const s = t2.summary.find((x) => x.sourceKey === 'chrome|Profile 13|local');
  assert.equal(s.updated, 2);
  assert.equal(s.added, 0);
  assert.equal(t2.data.bookmarks.find((b) => b.sourceId === undefined && b.title === 'A renamed').title, 'A renamed');
});

test('Firefox profile with an unreadable places.sqlite and no backup is an error, not silent', async () => {
  const { env } = mkEnv();
  const ff = path.join(env.APPDATA, 'Mozilla/Firefox');
  write(path.join(ff, 'profiles.ini'), '[Profile0]\nName=p\nIsRelative=1\nPath=Profiles/x.p\n');
  write(path.join(ff, 'Profiles/x.p/places.sqlite'), 'x');
  const scan = await scanAll(env);
  assert.equal(scan.sources[0].status, 'error');
});

test('Firefox falls back to the backup, and says so, when the database is unreadable', async () => {
  const { env } = realisticMachine();
  const ff = (await scanAll(env)).sources.find((s) => s.browser === 'firefox');
  assert.equal(ff.via, 'backup');
  assert.match(ff.note, /latest backup/);
});
