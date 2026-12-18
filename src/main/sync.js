'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const SNAPSHOT_PREFIX = 'bookmark-sync-';
const SNAPSHOT_EXT = '.json';

function safeName(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'device';
}

function snapshotFileName(deviceId) {
  return `${SNAPSHOT_PREFIX}${safeName(deviceId)}${SNAPSHOT_EXT}`;
}

function buildSnapshot(data, settings) {
  const now = new Date().toISOString();
  return {
    kind: 'bookmark-manager-sync-snapshot',
    schemaVersion: 1,
    exportedAt: now,
    deviceId: settings.deviceId || '',
    deviceName: settings.deviceName || '',
    data: {
      bookmarks: (data.bookmarks || []).map((b) => ({ ...b })),
      folders: (data.folders || []).map((f) => ({ ...f })),
      sources: { ...(data.sources || {}) },
    },
  };
}

function encryptSnapshot(snapshot, passphrase) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(passphrase), salt, 32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(snapshot), 'utf8');
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { kind: 'bookmark-manager-sync-snapshot-encrypted', v: 1, salt: salt.toString('base64'), iv: iv.toString('base64'), tag: tag.toString('base64'), data: enc.toString('base64') };
}

function decryptSnapshot(envelope, passphrase) {
  const key = crypto.scryptSync(String(passphrase), Buffer.from(envelope.salt, 'base64'), 32);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const dec = Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]);
  return JSON.parse(dec.toString('utf8'));
}

async function writeSnapshotToFolder(data, settings, folderPath) {
  if (!folderPath) throw new Error('Choose a sync folder first.');
  await fs.mkdir(folderPath, { recursive: true });
  const snapshot = buildSnapshot(data, settings);
  const pass = settings && settings.syncPassphrase ? String(settings.syncPassphrase) : '';
  const payload = pass ? encryptSnapshot(snapshot, pass) : snapshot;
  const file = path.join(folderPath, snapshotFileName(settings.deviceId));
  const tmp = file + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(payload, null, 2), 'utf8');
  await fs.rename(tmp, file);
  return { file, exportedAt: snapshot.exportedAt, deviceId: settings.deviceId, encrypted: !!pass };
}

async function readSnapshotsFromFolder(folderPath, settings = {}) {
  if (!folderPath) return [];
  let entries;
  try { entries = await fs.readdir(folderPath, { withFileTypes: true }); }
  catch (e) { if (e && e.code === 'ENOENT') return []; throw e; }
  const out = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const name = e.name.toLowerCase();
    if (!name.startsWith(SNAPSHOT_PREFIX) || !name.endsWith(SNAPSHOT_EXT)) continue;
    const full = path.join(folderPath, e.name);
    try {
      const raw = JSON.parse(await fs.readFile(full, 'utf8'));
      let snap = raw;
      if (raw && raw.kind === 'bookmark-manager-sync-snapshot-encrypted') {
        const pass = settings && settings.syncPassphrase ? String(settings.syncPassphrase) : '';
        if (!pass) continue; // can't decrypt without passphrase
        snap = decryptSnapshot(raw, pass);
      }
      if (!snap || snap.kind !== 'bookmark-manager-sync-snapshot' || !snap.deviceId || !snap.data) continue;
      out.push({ file: full, snapshot: snap });
    } catch { /* ignore bad/partial files */ }
  }
  return out;
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  const out = [];
  const seen = new Set();
  for (const t of tags) {
    const v = String(t == null ? '' : t).trim().replace(/\s+/g, ' ').slice(0, 40);
    const k = v.toLowerCase();
    if (!v || seen.has(k)) continue;
    seen.add(k); out.push(v);
    if (out.length >= 20) break;
  }
  return out;
}

function mergeUserFields(local, incoming) {
  // Non-destructive union: keep local user data, fill gaps from incoming, union tags.
  const tags = normalizeTags([...(local.tags || []), ...(incoming.tags || [])]);
  const localT = Date.parse(local.updatedAt || 0) || 0;
  const incT = Date.parse(incoming.updatedAt || 0) || 0;
  const preferIncoming = incT > localT;
  const pickText = (l, i) => {
    if (preferIncoming) return (i || l || '');
    if (incT < localT) return (l || i || '');
    return (l || i || ''); // no timestamp winner: keep non-empty
  };
  return {
    ...local,
    title: pickText(local.title, incoming.title),
    notes: pickText(local.notes, incoming.notes),
    favorite: preferIncoming ? !!incoming.favorite : (incT < localT ? !!local.favorite : !!(local.favorite || incoming.favorite)),
    folderId: preferIncoming ? (incoming.folderId || local.folderId || null) : (local.folderId || incoming.folderId || null),
    tags,
    updatedAt: incT > localT ? incoming.updatedAt : (local.updatedAt || incoming.updatedAt || null),
    // keep removed if either side removed (safer than resurrecting unexpectedly)
    removed: !!(local.removed || incoming.removed),
    removedAt: local.removedAt || incoming.removedAt || null,
    mergedInto: local.mergedInto || incoming.mergedInto || null,
    missingAtSource: !!local.missingAtSource, // source-status is local to the scanning device
    missingSince: local.missingSince || null,
    deviceIds: Array.from(new Set([...(local.deviceIds || []), ...(incoming.deviceIds || []), incoming.originDeviceId].filter(Boolean))),
    originDeviceId: local.originDeviceId || incoming.originDeviceId || null,
  };
}

function mergeSnapshot(data, snapshot, localDeviceId) {
  if (!snapshot || !snapshot.data) return { data, added: 0, updated: 0, devices: 0 };
  const remoteDeviceId = String(snapshot.deviceId || '');
  if (!remoteDeviceId || remoteDeviceId === localDeviceId) return { data, added: 0, updated: 0, devices: 0 };
  const next = { ...data, bookmarks: (data.bookmarks || []).map((b) => ({ ...b, tags: Array.isArray(b.tags) ? [...b.tags] : [] })), folders: (data.folders || []).map((f) => ({ ...f })), sources: { ...(data.sources || {}) } };
  const byKey = new Map(next.bookmarks.map((b) => [b.sourceKey, b]));
  let added = 0; let updated = 0;

  // Merge folders by name+parentId path (simple top-level name match for safety).
  const folderById = new Map(next.folders.map((f) => [f.id, f]));
  const topByName = new Map(next.folders.filter((f) => !f.parentId).map((f) => [String(f.name).toLowerCase(), f]));
  const remoteFolderMap = new Map(); // remote folderId -> local folderId
  for (const rf of (snapshot.data.folders || [])) {
    if (!rf || !rf.name) continue;
    if (rf.parentId) continue; // only map top-level safely in v1
    const k = String(rf.name).toLowerCase();
    let local = topByName.get(k);
    if (!local) {
      local = { id: rf.id && !folderById.has(rf.id) ? rf.id : ('f_' + require('node:crypto').randomBytes(6).toString('hex')), name: String(rf.name).slice(0, 80), parentId: null };
      next.folders.push(local);
      folderById.set(local.id, local);
      topByName.set(k, local);
    }
    remoteFolderMap.set(rf.id, local.id);
  }

  for (const rb of (snapshot.data.bookmarks || [])) {
    if (!rb || !rb.sourceKey || !rb.url) continue;
    const incoming = { ...rb, tags: normalizeTags(rb.tags), originDeviceId: rb.originDeviceId || remoteDeviceId, deviceIds: Array.from(new Set([...(rb.deviceIds || []), remoteDeviceId].filter(Boolean))) };
    if (incoming.folderId && remoteFolderMap.has(incoming.folderId)) incoming.folderId = remoteFolderMap.get(incoming.folderId);
    else if (incoming.folderId && !folderById.has(incoming.folderId)) incoming.folderId = null;

    const cur = byKey.get(incoming.sourceKey);
    if (!cur) {
      next.bookmarks.push({ ...incoming, deviceIds: Array.from(new Set([remoteDeviceId, ...(incoming.deviceIds || [])])) });
      byKey.set(incoming.sourceKey, next.bookmarks[next.bookmarks.length - 1]);
      added++;
      continue;
    }
    // Merge: keep local source-owned freshness but union user fields and provenance.
    const merged = mergeUserFields(cur, incoming);
    // prefer newer lastSeenAt/source info from the record that has it
    if (!cur.lastSeenAt && incoming.lastSeenAt) merged.lastSeenAt = incoming.lastSeenAt;
    if (!cur.firstSeenAt && incoming.firstSeenAt) merged.firstSeenAt = incoming.firstSeenAt;
    // if local was never seen but incoming has source path/url info, fill gaps
    if (!cur.url && incoming.url) merged.url = incoming.url;
    if ((!cur.sourcePath || !cur.sourcePath.length) && Array.isArray(incoming.sourcePath) && incoming.sourcePath.length) merged.sourcePath = incoming.sourcePath;
    Object.assign(cur, merged);
    updated++;
  }

  // Merge source metadata (namespaced by device for visibility)
  const remoteSources = snapshot.data.sources || {};
  for (const [k, v] of Object.entries(remoteSources)) {
    const nk = `remote|${remoteDeviceId}|${k}`;
    if (!next.sources[nk]) next.sources[nk] = { ...v, remoteDeviceId, remoteDeviceName: snapshot.deviceName || '' };
  }

  return { data: next, added, updated, devices: 1 };
}

async function syncFolder(data, settings, folderPath) {
  const folder = folderPath || settings.syncFolderPath;
  if (!folder) throw new Error('Choose a sync folder first.');
  // Publish our snapshot first so other devices can see it, then merge theirs.
  await writeSnapshotToFolder(data, settings, folder);
  const snapshots = await readSnapshotsFromFolder(folder, settings);
  let cur = data;
  let added = 0; let updated = 0; let devices = 0;
  for (const { snapshot } of snapshots) {
    const r = mergeSnapshot(cur, snapshot, settings.deviceId);
    cur = r.data; added += r.added; updated += r.updated; devices += r.devices;
  }
  // If we merged anything, write an updated snapshot that includes merged data.
  const write = (added + updated > 0)
    ? await writeSnapshotToFolder(cur, settings, folder)
    : await writeSnapshotToFolder(data, settings, folder);
  return { folder, wrote: write.file, exportedAt: write.exportedAt, snapshots: snapshots.length, added, updated, devices, data: cur };
}

module.exports = { buildSnapshot, writeSnapshotToFolder, readSnapshotsFromFolder, mergeSnapshot, syncFolder, snapshotFileName };
