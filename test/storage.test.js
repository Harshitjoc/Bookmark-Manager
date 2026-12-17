'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/main/storage/store');
const { readEnvelope, writeEnvelopeAtomic } = require('../src/main/storage/atomicFile');

async function tmpDir() { return fs.mkdtemp(path.join(os.tmpdir(), 'bm-test-')); }
const sample = (n) => ({ bookmarks: Array.from({ length: n }, (_, i) => ({ id: `b${i}`, url: `https://e.com/${i}` })), folders: [], tags: [] });

test('init creates directories and default files', async () => {
  const dir = path.join(await tmpDir(), 'data');
  const s = new Store(dir);
  await s.init();
  for (const sub of ['backups', 'exports', 'health']) await fs.access(path.join(dir, sub));
  assert.equal((await readEnvelope(path.join(dir, 'bookmarks.json'))).ok, true);
  assert.equal(s.getSettings().autoBackup, true);
});

test('data round-trips across restart', async () => {
  const dir = await tmpDir();
  const a = new Store(dir); await a.init();
  await a.saveBookmarks(sample(3));
  const b = new Store(dir); await b.init();
  assert.equal(b.getBookmarks().bookmarks.length, 3);
});

test('corrupt primary recovers from .bak and is quarantined', async () => {
  const dir = await tmpDir();
  const a = new Store(dir); await a.init();
  await a.saveBookmarks(sample(2));
  await a.saveBookmarks(sample(5)); // .bak now holds the 2-item version
  await fs.writeFile(path.join(dir, 'bookmarks.json'), '{"truncated":', 'utf8');
  const b = new Store(dir); const st = await b.init();
  assert.deepEqual(st.recovered, ['bookmarks.json']);
  assert.equal(b.getBookmarks().bookmarks.length, 2);
  const files = await fs.readdir(dir);
  assert.ok(files.some((f) => f.startsWith('bookmarks.json.corrupt-')));
});

test('checksum mismatch is detected', async () => {
  const dir = await tmpDir();
  const f = path.join(dir, 'x.json');
  await writeEnvelopeAtomic(f, 1, { a: 1 });
  const env = JSON.parse(await fs.readFile(f, 'utf8'));
  env.data.a = 2;
  await fs.writeFile(f, JSON.stringify(env));
  const r = await readEnvelope(f);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'checksum-mismatch');
});

test('leftover .tmp from a crashed write is ignored', async () => {
  const dir = await tmpDir();
  const a = new Store(dir); await a.init();
  await a.saveBookmarks(sample(4));
  await fs.writeFile(path.join(dir, 'bookmarks.json.tmp'), '{"half', 'utf8');
  const b = new Store(dir); await b.init();
  assert.equal(b.getBookmarks().bookmarks.length, 4);
});

test('a corrupt primary never overwrites a good .bak', async () => {
  const dir = await tmpDir();
  const f = path.join(dir, 'x.json');
  await writeEnvelopeAtomic(f, 1, { v: 1 });
  await writeEnvelopeAtomic(f, 1, { v: 2 });
  await fs.writeFile(f, 'garbage');
  await writeEnvelopeAtomic(f, 1, { v: 3 });
  const bak = await readEnvelope(`${f}.bak`);
  assert.equal(bak.envelope.data.v, 1);
});

test('concurrent saves are serialized and last write wins', async () => {
  const dir = await tmpDir();
  const s = new Store(dir); await s.init();
  await Promise.all([1, 2, 3, 4, 5, 6].map((n) => s.saveBookmarks(sample(n))));
  const r = await readEnvelope(path.join(dir, 'bookmarks.json'));
  assert.equal(r.envelope.data.bookmarks.length, 6);
});

test('backup, prune, and restore', async () => {
  const dir = await tmpDir();
  const s = new Store(dir); await s.init();
  await s.saveSettings({ ...s.getSettings(), backupRetention: 2 });
  await s.saveBookmarks(sample(1));
  const first = await s.createBackup('one');
  await new Promise((r) => setTimeout(r, 5));
  await s.saveBookmarks(sample(9));
  await s.createBackup('two');
  await new Promise((r) => setTimeout(r, 5));
  await s.createBackup('three');
  const names = await s.listBackups();
  assert.equal(names.length, 2);
  assert.ok(!names.includes(first));
});

test('restore replaces live data and takes a pre-restore backup', async () => {
  const dir = await tmpDir();
  const s = new Store(dir); await s.init();
  await s.saveBookmarks(sample(2));
  const name = await s.createBackup('good');
  await s.saveBookmarks(sample(7));
  await s.restoreBackup(name);
  assert.equal(s.getBookmarks().bookmarks.length, 2);
  assert.ok((await s.listBackups()).some((n) => n.endsWith('_pre-restore')));
});

test('damaged backup is rejected and live data untouched', async () => {
  const dir = await tmpDir();
  const s = new Store(dir); await s.init();
  await s.saveBookmarks(sample(3));
  const name = await s.createBackup('x');
  await fs.writeFile(path.join(dir, 'backups', name, 'bookmarks.json'), 'nope');
  await assert.rejects(s.restoreBackup(name), /damaged/);
  assert.equal(s.getBookmarks().bookmarks.length, 3);
});

test('restore rejects path-traversal names', async () => {
  const s = new Store(await tmpDir()); await s.init();
  await assert.rejects(s.restoreBackup('../../etc'), /Invalid backup name/);
});

test('newer schema is refused rather than overwritten', async () => {
  const dir = await tmpDir();
  const a = new Store(dir); await a.init();
  await writeEnvelopeAtomic(path.join(dir, 'bookmarks.json'), 99, sample(1));
  const b = new Store(dir);
  await assert.rejects(b.init(), /newer version/);
});

test('export writes bookmarks and settings', async () => {
  const dir = await tmpDir();
  const s = new Store(dir); await s.init();
  await s.saveBookmarks(sample(2));
  const out = path.join(dir, 'out.json');
  await s.exportTo(out);
  const j = JSON.parse(await fs.readFile(out, 'utf8'));
  assert.equal(j.bookmarks.length, 2);
  assert.ok(j.settings);
});
