'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { LinkMonitor } = require('../src/main/health/monitor');
const { HealthStore } = require('../src/main/health/healthStore');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const bm = (id, url, o = {}) => ({ id, url, removed: false, missingAtSource: false, ...o });
async function setup(list, checkFn, opts = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bm-mon-'));
  const health = new HealthStore(dir); await health.init();
  const store = { getBookmarks: () => ({ bookmarks: list }) };
  const calls = [];
  const checker = { check: async (url) => { calls.push(url); return checkFn(url); } };
  const monitor = new LinkMonitor({ store, health, makeChecker: () => checker, getSettings: () => ({ linkCheckConcurrency: 4, linkCheckIntervalHours: 168 }), sleep: async () => new Promise((r) => setTimeout(r, 1)), perHostDelayMs: 0, ...opts });
  return { monitor, health, calls, dir };
}
const ok = (url) => ({ status: 200, redirects: [], finalUrl: url });

test('checks each unique URL once and records a result for every bookmark', async () => {
  const { monitor, health, calls } = await setup([bm('a', 'https://x.example/1'), bm('b', 'https://x.example/1'), bm('c', 'https://y.example/2')], ok);
  const s = await monitor.run({ mode: 'all' });
  assert.equal(calls.length, 2);
  assert.equal(s.bookmarks, 3);
  assert.equal(health.results.a.status, 'working');
  assert.equal(health.results.b.status, 'working');
  assert.deepEqual(s.counts, { working: 3 });
  assert.equal(health.runs.length, 1);
});

test('skips removed and missing-at-source bookmarks, but honors an explicit selection', async () => {
  const list = [bm('a', 'https://a.example/'), bm('b', 'https://b.example/', { removed: true }), bm('c', 'https://c.example/', { missingAtSource: true })];
  const { monitor, calls } = await setup(list, ok);
  await monitor.run({ mode: 'all' });
  assert.deepEqual(calls, ['https://a.example/']);
  await monitor.run({ mode: 'selection', ids: ['c'] });
  assert.deepEqual(calls.slice(1), ['https://c.example/']);
});

test('modes: unchecked and due', async () => {
  const list = [bm('a', 'https://a.example/'), bm('b', 'https://b.example/')];
  let t = Date.parse('2026-12-01T00:00:00Z');
  const { monitor, calls } = await setup(list, ok, { now: () => t });
  await monitor.run({ mode: 'selection', ids: ['a'] });
  calls.length = 0;
  await monitor.run({ mode: 'unchecked' });
  assert.deepEqual(calls, ['https://b.example/']);
  calls.length = 0;
  await monitor.run({ mode: 'due' });
  assert.equal(calls.length, 0);                              // all fresh
  t += 169 * 3600000;
  await monitor.run({ mode: 'due' });
  assert.equal(calls.length, 2);                              // interval passed
});

test('respects the global concurrency cap and one-at-a-time per website', async () => {
  const list = [];
  for (let i = 0; i < 6; i++) list.push(bm(`s${i}`, `https://same.example/${i}`));
  for (let i = 0; i < 12; i++) list.push(bm(`o${i}`, `https://other${i}.example/`));
  let active = 0; let maxActive = 0; const perHost = {}; let maxPerHost = 0;
  const { monitor } = await setup(list, async (url) => {
    const h = new URL(url).hostname;
    active++; perHost[h] = (perHost[h] || 0) + 1;
    maxActive = Math.max(maxActive, active); maxPerHost = Math.max(maxPerHost, perHost[h]);
    await new Promise((r) => setTimeout(r, 15));
    active--; perHost[h]--;
    return ok(url);
  });
  await monitor.run({ mode: 'all' });
  assert.ok(maxActive <= 4 && maxActive > 1, `global max ${maxActive}`);
  assert.equal(maxPerHost, 1);
});

test('per-site pause is enforced between requests to the same site', async () => {
  const stamps = [];
  const { monitor } = await setup([bm('a', 'https://s.example/1'), bm('b', 'https://s.example/2')], async (url) => { stamps.push(Date.now()); return ok(url); }, { perHostDelayMs: 120 });
  await monitor.run({ mode: 'all' });
  assert.ok(stamps[1] - stamps[0] >= 110, `gap ${stamps[1] - stamps[0]}`);
});

test('cancel stops the run and still saves what was done', async () => {
  const list = Array.from({ length: 30 }, (_, i) => bm(`b${i}`, `https://h${i}.example/`));
  const { monitor, health } = await setup(list, async (url) => { await new Promise((r) => setTimeout(r, 10)); return ok(url); });
  const p = monitor.run({ mode: 'all' });
  await new Promise((r) => setTimeout(r, 40));
  monitor.cancel();
  const s = await p;
  assert.equal(s.cancelled, true);
  assert.ok(s.checked < 30 && s.checked > 0);
  assert.equal(monitor.status().running, false);
  assert.equal(Object.keys(health.results).length, s.checked);
});

test('only one run at a time; a failing check never stops the run', async () => {
  const { monitor, health } = await setup([bm('a', 'https://a.example/'), bm('b', 'https://b.example/')], async (url) => { if (url.includes('a.example')) throw new Error('boom'); return ok(url); });
  const p = monitor.run({ mode: 'all' });
  await assert.rejects(monitor.run({ mode: 'all' }), /already running/);
  await p;
  assert.equal(health.results.b.status, 'working');
  assert.equal(health.results.a.status, 'unknown');
});

test('health results persist across restarts and prune with the bookmarks', async () => {
  const { monitor, health, dir } = await setup([bm('a', 'https://a.example/')], ok);
  await monitor.run({ mode: 'all' });
  const again = new HealthStore(dir); await again.init();
  assert.equal(again.results.a.status, 'working');
  assert.equal(again.runs.length, 1);
  again.prune(new Set());
  assert.deepEqual(again.results, {});
});
