'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildSampleData, ROWS } = require('../src/main/sampledata');
const lib = require('../src/main/library');
const dup = require('../src/main/duplicates');
const { VIEWS } = require('../src/main/screenshots');
const { build } = require('../scripts/build-site');

const sample = buildSampleData();

test('screenshot data can only show reserved example domains, never a real bookmark', () => {
  for (const b of sample.data.bookmarks) {
    const host = new URL(b.url).hostname.replace(/^www\./, '');
    assert.match(host, /(^|\.)example\.(com|org|net)$/, `${b.url} is not a reserved example domain`);
  }
  assert.ok(ROWS.length >= 30);
  assert.ok(sample.data.bookmarks.every((b) => !/[A-Za-z]:\\|@/.test(JSON.stringify(b))), 'no file paths or email addresses');
});

test('the sample library shows every screen with something real to look at', () => {
  const stats = lib.stats(sample.data, new Date('2026-12-14T10:00:00Z'), sample.health, dup.summarize(dup.findGroups(sample.data, sample.health)));
  assert.equal(stats.byBrowser.length, 3);
  assert.ok(stats.favorites >= 3 && stats.recentCount >= 3);
  const h = stats.byHealth;
  for (const k of ['working', 'redirected', 'broken', 'domain-unavailable', 'temporarily-unavailable', 'authentication-required', 'verification-required', 'unchecked']) {
    assert.ok(h[k] >= 1, `no sample for ${k}`);
  }
  assert.ok(h.working > h.broken, 'mostly healthy, like a real library');
  assert.ok(sample.data.folders.length === 2 && sample.data.bookmarks.some((b) => b.folderId));
});

test('sample duplicates cover all three kinds', () => {
  const tiers = dup.findGroups(sample.data, sample.health).map((g) => g.tier).sort();
  assert.deepEqual(tiers, ['exact', 'normalized', 'redirect']);
});

test('sample link results come from the real classifier and agree with each bookmark', () => {
  const byId = new Map(sample.data.bookmarks.map((b) => [b.id, b]));
  for (const [id, rec] of Object.entries(sample.health)) {
    assert.equal(rec.url, byId.get(id).url, 'a stored result belongs to the address it was checked against');
    assert.ok(rec.reason && rec.checkedAt);
  }
  const broken = Object.values(sample.health).filter((r) => r.status === 'broken');
  assert.ok(broken.every((r) => r.strikes >= 2), 'a link is only "broken" after the two checks the real rules need');
  assert.ok(Object.values(sample.health).some((r) => r.status === 'domain-unavailable'));
});

test('queries over the sample data work for every screen the screenshots visit', () => {
  assert.equal(lib.queryBookmarks(sample.data, {}).total, sample.data.bookmarks.length);
  assert.ok(lib.facets(sample.data).browsers.length === 3);
  assert.deepEqual(VIEWS.map((v) => v.name), ['overview', 'library', 'link-health', 'duplicates']);
});

test('every screenshot the tool takes is one the website knows how to show, with matching file names', () => {
  const { SHOTS } = require('../scripts/build-site');
  assert.deepEqual(VIEWS.map((v) => `${v.name}.png`).sort(), SHOTS.map((s) => s.file).sort());
  for (const v of VIEWS) assert.ok(SHOTS.find((s) => s.file === `${v.name}.png`).alt.includes('Sample data'), 'alt text says the data is sample data');
  assert.ok(typeof build === 'function');
});
