'use strict';
// Receives what the native host queued. The inbox is treated as untrusted input and re-validated here.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { bookmarkId } = require('../importer');

const MAX_FILE = 64 * 1024;
const MAX_PER_PASS = 200;
const SAVED = { sourceKey: 'saved|extension|save', browser: 'saved', profile: 'extension', profileName: 'Saved with the extension', storage: 'saved' };

const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');

function validateSaved(j) {
  if (!j || typeof j !== 'object' || j.type !== 'save' || typeof j.url !== 'string' || j.url.length > 8192) return null;
  let u;
  try { u = new URL(j.url); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const tags = [];
  for (const t of (Array.isArray(j.tags) ? j.tags : []).slice(0, 20)) {
    const c = clean(t, 40);
    if (c && !tags.some((x) => x.toLowerCase() === c.toLowerCase())) tags.push(c);
  }
  const at = typeof j.at === 'string' && !Number.isNaN(Date.parse(j.at)) ? new Date(j.at).toISOString() : null;
  const notes = clean(j.notes, 5000);
  const favorite = j.favorite === true;
  return { url: u.href, title: clean(j.title, 1000), tags, at, notes, favorite };
}

/** Reads the inbox without changing it. `handled` lists every file that can be deleted once the saves are stored. */
async function readInbox(dir) {
  const out = { saves: [], rescan: false, handled: [] };
  let names;
  try { names = await fsp.readdir(dir); } catch { return out; }
  for (const name of names.sort()) {
    if (name.startsWith('.')) continue; // a write in progress
    const file = path.join(dir, name);
    if (name === 'rescan.hint') { out.rescan = true; out.handled.push(name); continue; }
    if (!/^save-[\w-]+\.json$/.test(name)) { out.handled.push(name); continue; } // not ours: remove
    if (out.saves.length >= MAX_PER_PASS) continue; // next pass
    try {
      const st = await fsp.stat(file);
      if (st.size > MAX_FILE) { out.handled.push(name); continue; }
      const item = validateSaved(JSON.parse(await fsp.readFile(file, 'utf8')));
      if (item) out.saves.push({ name, item });
      out.handled.push(name); // valid or invalid, it is done with
    } catch { out.handled.push(name); }
  }
  return out;
}

/** Pure: adds pages saved with the extension. Saving a page again refreshes it, merges tags, and brings it back if it was removed. */
function applySaves(data, items, nowIso) {
  const next = { ...data, bookmarks: data.bookmarks.map((b) => ({ ...b })) };
  const byKey = new Map(next.bookmarks.map((b) => [b.sourceKey, b]));
  let added = 0; let updated = 0;
  for (const it of items) {
    const key = `${SAVED.sourceKey}|${it.url}`;
    const cur = byKey.get(key);
    if (!cur) {
      const rec = {
        id: bookmarkId(key), sourceKey: key, source: SAVED.sourceKey, browser: SAVED.browser, profile: SAVED.profile, storage: SAVED.storage,
        profileName: SAVED.profileName, url: it.url, title: it.title, sourcePath: [SAVED.profileName], addedAt: it.at || nowIso,
        firstSeenAt: nowIso, lastSeenAt: nowIso, missingAtSource: false, missingSince: null, favorite: !!it.favorite, tags: it.tags, notes: it.notes || '',
      };
      next.bookmarks.push(rec);
      byKey.set(key, rec);
      added++;
      continue;
    }
    if (it.title) cur.title = it.title;
    cur.tags = [...(cur.tags || [])];
    for (const t of it.tags) if (cur.tags.length < 20 && !cur.tags.some((x) => x.toLowerCase() === t.toLowerCase())) cur.tags.push(t);
    if (it.notes && !cur.notes) cur.notes = it.notes;
    if (it.favorite) cur.favorite = true;
    if (cur.removed) { cur.removed = false; delete cur.removedAt; delete cur.mergedInto; }
    cur.lastSeenAt = nowIso;
    updated++;
  }
  return { data: next, added, updated };
}

async function processInbox({ dir, store, now = () => new Date().toISOString(), onRescan = () => {} }) {
  const inbox = await readInbox(dir);
  let result = { added: 0, updated: 0 };
  if (inbox.saves.length) {
    result = await store.updateBookmarks(async (data) => {
      const r = applySaves(data, inbox.saves.map((s) => s.item), now());
      return { data: r.data, result: { added: r.added, updated: r.updated } };
    });
  }
  for (const name of inbox.handled) await fsp.rm(path.join(dir, name), { force: true }); // only after the data is safely stored
  if (inbox.rescan) onRescan();
  return { ...result, rescan: inbox.rescan, removedFiles: inbox.handled.length };
}

/** Watches the inbox and also polls, because file watching can miss events. Returns { stop }. */
function startInbox({ dir, run, pollMs = 30000, debounceMs = 500 }) {
  fs.mkdirSync(dir, { recursive: true });
  let timer = null; let busy = false; let again = false;
  const pass = async () => {
    if (busy) { again = true; return; }
    busy = true;
    try { await run(); } catch (e) { console.error('Inbox pass failed:', e.message); } finally { busy = false; }
    if (again) { again = false; pass(); }
  };
  const kick = () => { clearTimeout(timer); timer = setTimeout(pass, debounceMs); };
  let watcher = null;
  try { watcher = fs.watch(dir, { persistent: false }, kick); watcher.on('error', () => {}); } catch { /* polling still works */ }
  const poll = setInterval(pass, pollMs);
  if (poll.unref) poll.unref();
  kick();
  return { stop() { clearTimeout(timer); clearInterval(poll); if (watcher) watcher.close(); } };
}

/** Tells the host whether the app is open (it then says "saved" instead of "saved, will appear when the app opens"). */
function startHeartbeat(nativeDir, intervalMs = 10000) {
  fs.mkdirSync(nativeDir, { recursive: true });
  const file = path.join(nativeDir, 'app-running.json');
  const beat = () => { try { fs.writeFileSync(file, JSON.stringify({ at: Date.now(), pid: process.pid })); } catch { /* not critical */ } };
  beat();
  const t = setInterval(beat, intervalMs);
  if (t.unref) t.unref();
  return { stop() { clearInterval(t); try { fs.rmSync(file, { force: true }); } catch { /* ignore */ } } };
}

module.exports = { readInbox, applySaves, processInbox, startInbox, startHeartbeat, validateSaved, SAVED };
