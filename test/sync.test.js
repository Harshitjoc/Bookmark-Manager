'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { buildSnapshot, writeSnapshotToFolder, readSnapshotsFromFolder, mergeSnapshot, syncFolder } = require('../src/main/sync');

const settings = (id, name) => ({ deviceId: id, deviceName: name, syncFolderPath: '' });

test('buildSnapshot includes device identity and data', () => {
  const snap = buildSnapshot({ bookmarks: [{ id: '1', sourceKey: 'k', url: 'https://a.com' }], folders: [], sources: {} }, settings('dev-a', 'Laptop'));
  assert.equal(snap.kind, 'bookmark-manager-sync-snapshot');
  assert.equal(snap.deviceId, 'dev-a');
  assert.equal(snap.deviceName, 'Laptop');
  assert.equal(snap.data.bookmarks.length, 1);
});

test('mergeSnapshot adds new bookmarks from another device and is non-destructive', () => {
  const local = { bookmarks: [{ id: '1', sourceKey: 'k1', url: 'https://a.com', title: 'A', tags: ['x'], favorite: false, notes: '' }], folders: [], sources: {} };
  const snapshot = { deviceId: 'dev-b', deviceName: 'Phone', data: { bookmarks: [
    { id: '2', sourceKey: 'k2', url: 'https://b.com', title: 'B', tags: ['y'], favorite: true, notes: '' },
    { id: '1r', sourceKey: 'k1', url: 'https://a.com', title: 'A2', tags: ['z'], favorite: true, notes: 'note' },
  ], folders: [], sources: {} } };
  const r = mergeSnapshot(local, snapshot, 'dev-a');
  assert.equal(r.added, 1);
  assert.equal(r.updated, 1);
  const k1 = r.data.bookmarks.find((b) => b.sourceKey === 'k1');
  const k2 = r.data.bookmarks.find((b) => b.sourceKey === 'k2');
  assert.ok(k2);
  // union tags, keep favorite/notes non-destructively
  assert.deepEqual(new Set(k1.tags), new Set(['x', 'z']));
  assert.equal(k1.favorite, true);
  assert.equal(k1.notes, 'note');
  assert.ok(k1.deviceIds.includes('dev-b'));
});

test('mergeSnapshot ignores same-device snapshot', () => {
  const local = { bookmarks: [], folders: [], sources: {} };
  const snapshot = { deviceId: 'dev-a', data: { bookmarks: [{ id: '1', sourceKey: 'k', url: 'https://a.com' }], folders: [], sources: {} } };
  const r = mergeSnapshot(local, snapshot, 'dev-a');
  assert.equal(r.added, 0);
  assert.equal(r.data.bookmarks.length, 0);
});

test('syncFolder writes local snapshot and merges remote snapshots', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bm-sync-'));
  try {
    // remote device snapshot already in folder
    const remote = buildSnapshot({ bookmarks: [{ id: 'r1', sourceKey: 'rk', url: 'https://remote.com', title: 'Remote', tags: ['tech'] }], folders: [], sources: {} }, settings('dev-b', 'Phone'));
    await fs.writeFile(path.join(dir, 'bookmark-sync-dev-b.json'), JSON.stringify(remote), 'utf8');

    const localData = { bookmarks: [{ id: 'l1', sourceKey: 'lk', url: 'https://local.com', title: 'Local', tags: [] }], folders: [], sources: {} };
    const r = await syncFolder(localData, settings('dev-a', 'Laptop'), dir);
    assert.equal(r.added, 1);
    assert.equal(r.data.bookmarks.length, 2);
    // local snapshot was written
    const files = await fs.readdir(dir);
    assert.ok(files.includes('bookmark-sync-dev-a.json'));
    // idempotent: second sync adds nothing
    const r2 = await syncFolder(r.data, settings('dev-a', 'Laptop'), dir);
    assert.equal(r2.added, 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});


test('syncFolder encrypts snapshots when passphrase is set', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bm-sync-enc-'));
  try {
    const localData = { bookmarks: [{ id: 'l1', sourceKey: 'lk', url: 'https://local.com', title: 'Local', tags: [] }], folders: [], sources: {} };
    const r = await syncFolder(localData, { deviceId: 'dev-a', deviceName: 'Laptop', syncPassphrase: 'secret123' }, dir);
    assert.equal(r.added, 0);
    const raw = JSON.parse(await fs.readFile(path.join(dir, 'bookmark-sync-dev-a.json'), 'utf8'));
    assert.equal(raw.kind, 'bookmark-manager-sync-snapshot-encrypted');
    // wrong/no passphrase cannot read it
    const snaps = await readSnapshotsFromFolder(dir, { syncPassphrase: '' });
    assert.equal(snaps.length, 0);
    const snaps2 = await readSnapshotsFromFolder(dir, { syncPassphrase: 'secret123' });
    assert.equal(snaps2.length, 1);
    assert.equal(snaps2[0].snapshot.data.bookmarks[0].url, 'https://local.com');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
