'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../src/main/library');
const dup = require('../src/main/duplicates');
const { classify, applyObservation } = require('../src/main/health/classify');

const bm = (id, o = {}) => ({ id, source: 's', browser: 'chrome', profile: 'P', storage: 'local', url: `https://${id}.example/x`, title: id, sourcePath: [], tags: [], notes: '', ...o });
const data = (list, folders = []) => ({ bookmarks: list, folders, tags: [], sources: {} });

// ---- Restore removed bookmarks and undo merges ----
test('removed bookmarks can be listed and restored', () => {
  let d = data([bm('a'), bm('b')]);
  d = lib.applyBulk(d, ['a'], 'remove', null, 'T').data;
  assert.equal(lib.queryBookmarks(d, {}).total, 1);
  const gone = lib.queryBookmarks(d, { removed: true });
  assert.deepEqual(gone.items.map((i) => [i.id, i.removed]), [['a', true]]);
  assert.equal(lib.stats(d).removedCount, 1);
  const r = lib.restoreRemoved(d, ['a', 'b', 'nope']);
  assert.equal(r.restored, 1);
  assert.equal(lib.queryBookmarks(r.data, {}).total, 2);
  assert.equal(r.data.bookmarks[0].removedAt, undefined);
});

test('undoing a merge puts the bookmark back and clears it from the keeper', () => {
  const d = data([bm('a', { url: 'https://s.example/p' }), bm('b', { url: 'https://s.example/p', browser: 'edge', profile: 'E' })]);
  const merged = dup.mergeGroup(d, ['a', 'b'], 'a', 'T').data;
  assert.equal(merged.bookmarks[0].mergedFrom.length, 1);
  const back = lib.restoreRemoved(merged, ['b']).data;
  assert.equal(back.bookmarks[0].mergedFrom.length, 0);
  assert.equal(back.bookmarks[1].mergedInto, undefined);
  assert.equal(dup.findGroups(back).length, 1);          // they are duplicates again, ready to review
});

// ---- Moving folders ----
function tree() {
  let d = data([bm('a', { folderId: null })]);
  const ids = {};
  for (const [name, parent] of [['A', null], ['B', 'A'], ['C', 'B'], ['D', null]]) { const r = lib.createFolder(d, name, parent && ids[parent]); d = r.data; ids[name] = r.id; }
  return { d, ids };
}
test('move a folder with its contents; bookmarks follow', () => {
  let { d, ids } = tree();
  d = lib.applyBulk(d, ['a'], 'moveToFolder', ids.C).data;
  d = lib.moveFolder(d, ids.B, ids.D).data;
  assert.equal(d.folders.find((f) => f.id === ids.B).parentId, ids.D);
  assert.equal(lib.queryBookmarks(d, { folderId: ids.D }).total, 1);   // via D > B > C
  assert.equal(lib.queryBookmarks(d, { folderId: ids.A }).total, 0);
  d = lib.moveFolder(d, ids.B, null).data;
  assert.equal(d.folders.find((f) => f.id === ids.B).parentId, null);
});
test('folder moves refuse cycles, missing targets, name clashes, and excess depth', () => {
  let { d, ids } = tree();
  assert.throws(() => lib.moveFolder(d, ids.A, ids.C), /inside itself/);
  assert.throws(() => lib.moveFolder(d, ids.A, ids.A), /inside itself/);
  assert.throws(() => lib.moveFolder(d, ids.A, 'f_nope'), /not found/);
  d = lib.createFolder(d, 'A', ids.D).data;                      // a second "A" under D
  assert.throws(() => lib.moveFolder(d, ids.A, ids.D), /already exists/);
  // build a deep chain, then try to hang the 3-level folder A under it
  let deep = ids.D;
  for (let i = 0; i < lib.LIMITS.folderDepth - 2; i++) deep = (d = lib.createFolder(d, `n${i}`, deep).data, d.folders.at(-1).id);
  assert.throws(() => lib.moveFolder(d, ids.A, deep), /nested up to/);
});

// ---- "I checked it" for bot-protected links ----
const obs = (status, httpStatus) => classify({ status: httpStatus, redirects: [], finalUrl: 'https://x.example/', headers: {}, snippet: '' }, 'https://x.example/');
test('confirming a flagged link counts only while the status is unchanged', () => {
  const url = 'https://a.example/x';
  let rec = applyObservation(null, url, obs('', 403), '2026-12-01T00:00:00Z');
  assert.equal(rec.status, 'access-restricted');
  let health = { a: rec };
  const d = data([bm('a')]);
  let dto = lib.queryBookmarks(d, {}, new Date(), health).items[0];
  assert.equal(dto.health.canAcknowledge, true);
  assert.equal(lib.queryBookmarks(d, { health: ['access-restricted'] }, new Date(), health).total, 1);

  rec.ack = { at: 'T', status: rec.status };
  dto = lib.queryBookmarks(d, {}, new Date(), health).items[0];
  assert.deepEqual([dto.health.status, dto.health.label, dto.health.canAcknowledge], ['verified', 'Checked by you', false]);
  assert.equal(lib.queryBookmarks(d, { health: ['verified'] }, new Date(), health).total, 1);
  assert.equal(lib.queryBookmarks(d, { health: ['access-restricted'] }, new Date(), health).total, 0);
  assert.equal(lib.stats(d, new Date(), health).byHealth.verified, 1);

  rec = applyObservation(rec, url, obs('', 403), '2026-12-08T00:00:00Z');       // same result again: confirmation stays
  assert.equal(isVerified(rec), true);
  rec = applyObservation(rec, url, obs('', 500), '2026-12-15T00:00:00Z');       // status changed: confirmation no longer applies
  assert.equal(isVerified(rec), false);
  rec = applyObservation(rec, url, obs('', 403), '2026-12-22T00:00:00Z');       // back to 403 later: asks again?
  function isVerified(r) { return lib.queryBookmarks(d, {}, new Date(), { a: r }).items[0].health.status === 'verified'; }
});
test('only bot-protection style statuses can be confirmed by hand', () => {
  const rec = applyObservation(null, 'https://a.example/x', obs('', 500), 'T');
  const dto = lib.queryBookmarks(data([bm('a')]), {}, new Date(), { a: rec }).items[0];
  assert.equal(dto.health.canAcknowledge, false);
});

// ---- Soft 404 hint ----
test('a deep link that lands on the home page is flagged as possibly removed', () => {
  const home = classify({ status: 200, finalUrl: 'https://s.example/', redirects: [{ status: 301, from: 'https://s.example/old/page', to: 'https://s.example/' }] }, 'https://s.example/old/page');
  assert.equal(home.status, 'redirected');
  assert.match(home.reason, /home page/);
  const normal = classify({ status: 200, finalUrl: 'https://s.example/new/page', redirects: [{ status: 301, from: 'a', to: 'b' }] }, 'https://s.example/old/page');
  assert.doesNotMatch(normal.reason, /home page/);
  const wwwOnly = classify({ status: 200, finalUrl: 'https://www.s.example/', redirects: [{ status: 301, from: 'a', to: 'b' }] }, 'https://s.example/');
  assert.doesNotMatch(wwwOnly.reason, /home page/);                  // the original was already the home page
  const otherSite = classify({ status: 200, finalUrl: 'https://other.example/', redirects: [{ status: 301, from: 'a', to: 'b' }] }, 'https://s.example/old');
  assert.doesNotMatch(otherSite.reason, /home page/);                // moving to another site is reported plainly
});
