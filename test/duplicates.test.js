'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const dup = require('../src/main/duplicates');

const bm = (id, url, o = {}) => ({ id, url, title: id, browser: 'chrome', profile: 'P', profileName: 'P', storage: 'local', sourcePath: [], addedAt: null, favorite: false, tags: [], notes: '', ...o });
const data = (list, extra = {}) => ({ bookmarks: list, folders: [], tags: [], sources: {}, ...extra });

test('normalizeUrl: trivial differences collapse, real differences stay', () => {
  const n = dup.normalizeUrl;
  assert.equal(n('https://www.Example.com/a/?utm_source=x&b=2&a=1#top'), n('http://example.com/a?a=1&b=2'));
  assert.equal(n('https://example.com:443/'), n('https://example.com'));
  assert.notEqual(n('https://example.com/Page'), n('https://example.com/page'));          // path case matters
  assert.notEqual(n('https://example.com/?id=1'), n('https://example.com/?id=2'));        // real parameters matter
  assert.notEqual(n('https://example.com/a'), n('https://example.com/a/b'));
  assert.equal(n('chrome://settings'), null);
  assert.equal(n('javascript:alert(1)'), null);
  assert.equal(n('not a url'), null);
});

test('exact, normalized, and mixed groups get the right tier and reasons', () => {
  const d = data([
    bm('a', 'https://a.example/x'), bm('b', 'https://a.example/x', { browser: 'edge' }),
    bm('c', 'https://c.example/p'), bm('d', 'http://www.c.example/p/?utm_campaign=z'),
    bm('e', 'https://e.example/only'),
  ]);
  const g = dup.findGroups(d);
  assert.equal(g.length, 2);
  const ex = g.find((x) => x.members.some((m) => m.id === 'a'));
  assert.equal(ex.tier, 'exact');
  const nm = g.find((x) => x.members.some((m) => m.id === 'c'));
  assert.equal(nm.tier, 'normalized');
  assert.ok(nm.reasons.some((r) => /http and https/.test(r)));
  assert.ok(nm.reasons.some((r) => /www/.test(r)));
  assert.ok(nm.reasons.some((r) => /tracking/.test(r)));
  assert.deepEqual(dup.summarize(g), { groups: 2, extra: 2 });
});

test('different pages are never grouped', () => {
  const g = dup.findGroups(data([bm('a', 'https://x.example/watch?v=1'), bm('b', 'https://x.example/watch?v=2'), bm('c', 'https://x.example/Watch?v=1')]));
  assert.equal(g.length, 0);
});

test('redirect tier uses link-check results, and only when the checked URL still matches', () => {
  const d = data([bm('a', 'https://old.example/'), bm('b', 'https://new.example/page')]);
  assert.equal(dup.findGroups(d).length, 0);
  const health = { a: { url: 'https://old.example/', finalUrl: 'https://new.example/page' } };
  const g = dup.findGroups(d, health);
  assert.equal(g.length, 1);
  assert.equal(g[0].tier, 'redirect');
  assert.ok(g[0].reasons[0].includes('redirect'));
  assert.equal(dup.findGroups(d, { a: { url: 'https://stale.example/', finalUrl: 'https://new.example/page' } }).length, 0);
});

test('removed bookmarks and non-web links are ignored', () => {
  const g = dup.findGroups(data([bm('a', 'https://a.example/'), bm('b', 'https://a.example/', { removed: true }), bm('c', 'chrome://x'), bm('d', 'chrome://x')]));
  assert.equal(g.length, 0);
});

test('suggested keeper prefers user-curated bookmarks', () => {
  const g = dup.findGroups(data([bm('a', 'https://a.example/'), bm('b', 'https://a.example/', { favorite: true, tags: ['t'] })]))[0];
  assert.equal(g.suggestedKeepId, 'b');
});

test('merge keeps user data from both, records sources, soft-removes the rest', () => {
  const d = data([
    bm('a', 'https://a.example/', { tags: ['x'], notes: 'first', sourcePath: ['Bar'] }),
    bm('b', 'https://a.example/', { browser: 'firefox', tags: ['X', 'y'], notes: 'second', favorite: true, folderId: 'f1', sourcePath: ['Menu'] }),
  ]);
  const { data: out, merged } = dup.mergeGroup(d, ['a', 'b'], 'a', 'T');
  assert.equal(merged, 1);
  const a = out.bookmarks.find((b) => b.id === 'a');
  assert.deepEqual(a.tags, ['x', 'y']);
  assert.equal(a.notes, 'first\n\nsecond');
  assert.equal(a.favorite, true);
  assert.equal(a.folderId, 'f1');
  assert.equal(a.mergedFrom[0].browser, 'firefox');
  const b = out.bookmarks.find((x) => x.id === 'b');
  assert.equal(b.removed, true);
  assert.equal(b.mergedInto, 'a');
  assert.equal(d.bookmarks[1].removed, undefined, 'input untouched');
  assert.equal(dup.findGroups(out).length, 0);
});

test('merge validates its input', () => {
  const d = data([bm('a', 'https://a.example/'), bm('b', 'https://a.example/')]);
  assert.throws(() => dup.mergeGroup(d, ['a'], 'a'), /Invalid/);
  assert.throws(() => dup.mergeGroup(d, ['a', 'b'], 'zzz'), /Invalid/);
  assert.throws(() => dup.mergeGroup(d, ['a', 'ghost'], 'a'), /no longer exists/);
});

test('"not duplicates" hides a group until its membership changes', () => {
  let d = data([bm('a', 'https://a.example/'), bm('b', 'https://a.example/')]);
  const g = dup.findGroups(d)[0];
  d = dup.dismissGroup(d, g.members.map((m) => m.id)).data;
  assert.equal(dup.findGroups(d).length, 0);
  d = { ...d, bookmarks: [...d.bookmarks, bm('c', 'https://a.example/')] };
  assert.equal(dup.findGroups(d).length, 1);
});
