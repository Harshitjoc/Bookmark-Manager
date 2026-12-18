'use strict';
const crypto = require('node:crypto');
const { STATUSES, LABELS, NEEDS_CHECK } = require('./health/classify');

const BROWSER_NAMES = {
  chrome: 'Google Chrome', 'chrome-beta': 'Chrome Beta', edge: 'Microsoft Edge', brave: 'Brave',
  vivaldi: 'Vivaldi', opera: 'Opera', 'opera-gx': 'Opera GX', firefox: 'Mozilla Firefox', file: 'Imported file', saved: 'Saved with the extension',
};
const LIMITS = { tag: 40, tags: 20, notes: 5000, folderName: 80, folderDepth: 8, text: 200, bulk: 20000 };
const SORTS = new Set(['title', 'domain', 'addedAt', 'firstSeenAt']);
const GROUPS = new Set(['none', 'browser', 'domain', 'folder']);
const HEALTH_FILTERS = new Set([...STATUSES, 'unchecked', 'verified']);
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const DAY = 86400000;

const nameOf = (id) => BROWSER_NAMES[id] || id;
const live = (data) => data.bookmarks.filter((b) => !b.removed);
function domainOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; }
}
function normalizeTag(t) {
  return String(t == null ? '' : t).trim().replace(/\s+/g, ' ').slice(0, LIMITS.tag);
}

// ---- Query ----------------------------------------------------------------

/** Never trust the renderer: reduce any input to a known-safe query shape. */
function sanitizeQuery(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const posInt = (v) => (Number.isInteger(v) && v > 0 ? v : null);
  return {
    text: str(r.text, LIMITS.text).trim(),
    browser: str(r.browser, 40) || null,
    source: str(r.source, 200) || null,
    pathPrefix: Array.isArray(r.pathPrefix) ? r.pathPrefix.slice(0, 20).map((p) => str(p, 300)) : null,
    folderId: str(r.folderId, 40) || null,
    tag: str(r.tag, LIMITS.tag) || null,
    favorite: r.favorite === true,
    missing: r.missing === true,
    removed: r.removed === true,
    health: (Array.isArray(r.health) ? r.health : [r.health]).filter((h) => HEALTH_FILTERS.has(h)).slice(0, 12),
    recentDays: posInt(r.recentDays) ? Math.min(r.recentDays, 3650) : null,
    sort: SORTS.has(r.sort) ? r.sort : 'title',
    dir: r.dir === 'desc' ? 'desc' : 'asc',
    groupBy: GROUPS.has(r.groupBy) ? r.groupBy : 'none',
    offset: posInt(r.offset) || 0,
    limit: Number.isInteger(r.limit) ? Math.min(Math.max(r.limit, 1), 500) : 200,
  };
}

function descendantIds(folders, id) {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of folders) if (f.parentId && out.has(f.parentId) && !out.has(f.id)) { out.add(f.id); grew = true; }
  }
  return out;
}

/** The stored result only counts while it still describes this bookmark's current address. */
const healthOf = (b, health) => { const h = health && health[b.id]; return h && h.url === b.url ? h : null; };
/** A manual "I checked it" counts only while the automatic status is still the one that was confirmed. */
const isAcked = (h) => !!(h.ack && h.ack.status === h.status);
const effStatus = (h) => (h ? (isAcked(h) ? 'verified' : h.status) : 'unchecked');

function toDto(b, health) {
  const h = healthOf(b, health);
  return {
    id: b.id, title: b.title || '', url: b.url, domain: domainOf(b.url), browser: b.browser,
    browserName: nameOf(b.browser), profile: b.profile, profileName: b.profileName || b.profile,
    storage: b.storage, source: b.source, path: b.sourcePath || [], tags: b.tags || [],
    favorite: !!b.favorite, notes: b.notes || '', folderId: b.folderId || null,
    missingAtSource: !!b.missingAtSource, addedAt: b.addedAt || null, firstSeenAt: b.firstSeenAt || null,
    mergedFrom: b.mergedFrom || [], removed: !!b.removed, removedAt: b.removedAt || null, mergedInto: b.mergedInto || null,
    originDeviceId: b.originDeviceId || null, deviceIds: Array.isArray(b.deviceIds) ? b.deviceIds : [], updatedAt: b.updatedAt || null,
    health: h ? { status: effStatus(h), rawStatus: h.status, canAcknowledge: NEEDS_CHECK.has(h.status) && !isAcked(h), label: LABELS[effStatus(h)], reason: h.reason, httpStatus: h.httpStatus, checkedAt: h.checkedAt, finalUrl: h.finalUrl, redirectKind: h.redirectKind, history: h.history || [] } : null,
  };
}

function groupLabel(b, by) {
  if (by === 'browser') return nameOf(b.browser);
  if (by === 'domain') return domainOf(b.url) || '(no domain)';
  if (by === 'folder') return (b.sourcePath || []).join(' / ') || '(top level)';
  return '';
}

function compareBy(sort, sign) {
  const text = { title: (b) => b.title || b.url, domain: (b) => domainOf(b.url) };
  if (text[sort]) return (a, b) => sign * collator.compare(text[sort](a), text[sort](b));
  return (a, b) => { // dates: missing values sort last in either direction
    const x = a[sort] || '';
    const y = b[sort] || '';
    if (!x && !y) return 0;
    if (!x) return 1;
    if (!y) return -1;
    return sign * (x < y ? -1 : x > y ? 1 : 0);
  };
}

function queryBookmarks(data, rawQuery, now = new Date(), health = {}) {
  const q = sanitizeQuery(rawQuery);
  const tokens = q.text ? q.text.toLowerCase().split(/\s+/).filter(Boolean) : [];
  const folderSet = q.folderId ? descendantIds(data.folders || [], q.folderId) : null;
  const cutoff = q.recentDays ? new Date(now).getTime() - q.recentDays * DAY : null;
  const tagLc = q.tag ? q.tag.toLowerCase() : null;

  let list = (q.removed ? data.bookmarks.filter((b) => b.removed) : live(data)).filter((b) => {
    if (q.browser && b.browser !== q.browser) return false;
    if (q.source && b.source !== q.source) return false;
    if (q.pathPrefix && !q.pathPrefix.every((p, i) => (b.sourcePath || [])[i] === p)) return false;
    if (folderSet && !folderSet.has(b.folderId)) return false;
    if (tagLc && !(b.tags || []).some((t) => t.toLowerCase() === tagLc)) return false;
    if (q.favorite && !b.favorite) return false;
    if (q.missing && !b.missingAtSource) return false;
    if (q.health.length && !q.health.includes(effStatus(healthOf(b, health)))) return false;
    if (cutoff !== null && !(b.firstSeenAt && new Date(b.firstSeenAt).getTime() >= cutoff)) return false;
    if (tokens.length) {
      const hay = [b.title, b.url, b.notes, (b.tags || []).join(' '), (b.sourcePath || []).join(' ')].join('\n').toLowerCase();
      if (!tokens.every((t) => hay.includes(t))) return false;
    }
    return true;
  });

  const cmp = compareBy(q.sort, q.dir === 'desc' ? -1 : 1);
  const labelOf = new Map();
  if (q.groupBy !== 'none') for (const b of list) labelOf.set(b, groupLabel(b, q.groupBy));
  list.sort((a, b) => {
    if (q.groupBy !== 'none') {
      const g = collator.compare(labelOf.get(a), labelOf.get(b));
      if (g) return g;
    }
    return cmp(a, b);
  });

  const page = list.slice(q.offset, q.offset + q.limit).map((b) => ({ ...toDto(b, health), group: labelOf.get(b) || '' }));
  return { items: page, total: list.length };
}

// ---- Dashboard and navigation data ---------------------------------------

function stats(data, now = new Date(), health = {}, dup = { groups: 0, extra: 0 }) {
  const items = live(data);
  const byBrowser = new Map();
  const bySource = new Map();
  for (const b of items) {
    byBrowser.set(b.browser, (byBrowser.get(b.browser) || 0) + 1);
    const s = bySource.get(b.source) || { source: b.source, browser: b.browser, browserName: nameOf(b.browser), profileName: b.profileName || b.profile, storage: b.storage, count: 0 };
    s.count++;
    bySource.set(b.source, s);
  }
  const byHealth = Object.fromEntries([...STATUSES, 'unchecked', 'verified'].map((k) => [k, 0]));
  for (const b of items) byHealth[effStatus(healthOf(b, health))]++;
  const recent = [...items].sort((a, b) => (b.firstSeenAt || '').localeCompare(a.firstSeenAt || '')).slice(0, 8).map((b) => toDto(b, health));
  const scans = Object.values(data.sources || {}).map((s) => s.lastScanAt).filter(Boolean).sort();
  return {
    total: items.length,
    favorites: items.filter((b) => b.favorite).length,
    missing: items.filter((b) => b.missingAtSource).length,
    removedCount: data.bookmarks.filter((b) => b.removed).length,
    recentCount: items.filter((b) => b.firstSeenAt && new Date(b.firstSeenAt).getTime() >= new Date(now).getTime() - 30 * DAY).length,
    byBrowser: [...byBrowser].map(([id, count]) => ({ id, name: nameOf(id), count })).sort((a, b) => b.count - a.count),
    bySource: [...bySource.values()].sort((a, b) => b.count - a.count),
    recent,
    byHealth,
    duplicates: dup,
    lastScanAt: scans.length ? scans[scans.length - 1] : null,
  };
}

function facets(data) {
  const items = live(data);
  const browsers = new Map();
  const tags = new Map();
  const folderCount = new Map();

  for (const b of items) {
    const br = browsers.get(b.browser) || { id: b.browser, name: nameOf(b.browser), count: 0, sources: new Map() };
    br.count++;
    browsers.set(b.browser, br);
    const src = br.sources.get(b.source) || { source: b.source, name: b.profileName || b.profile, storage: b.storage, count: 0, kids: new Map() };
    src.count++;
    br.sources.set(b.source, src);
    let node = src;
    const trail = [];
    for (const part of b.sourcePath || []) {
      trail.push(part);
      let kid = node.kids.get(part);
      if (!kid) { kid = { name: part || '(unnamed)', path: [...trail], count: 0, kids: new Map() }; node.kids.set(part, kid); }
      kid.count++;
      node = kid;
    }
    for (const t of b.tags || []) {
      const k = t.toLowerCase();
      const e = tags.get(k) || { name: t, count: 0 };
      e.count++;
      tags.set(k, e);
    }
    if (b.folderId) folderCount.set(b.folderId, (folderCount.get(b.folderId) || 0) + 1);
  }

  const finish = (m) => [...m.values()].map((n) => ({ ...n, kids: undefined, children: finish(n.kids) })).sort((a, b) => collator.compare(a.name, b.name));
  const browserList = [...browsers.values()]
    .map((br) => ({ id: br.id, name: br.name, count: br.count, sources: finish(br.sources).map((s) => ({ ...s, path: [] })) }))
    .sort((a, b) => collator.compare(a.name, b.name));

  const folders = data.folders || [];
  const build = (parentId) => folders.filter((f) => (f.parentId || null) === parentId)
    .map((f) => {
      const children = build(f.id);
      const direct = folderCount.get(f.id) || 0;
      return { id: f.id, name: f.name, count: direct + children.reduce((n, c) => n + c.count, 0), children };
    })
    .sort((a, b) => collator.compare(a.name, b.name));

  return {
    browsers: browserList,
    folders: build(null),
    tags: [...tags.values()].sort((a, b) => b.count - a.count || collator.compare(a.name, b.name)),
  };
}

// ---- Mutations (pure: return new data) -------------------------------------

function clone(data) {
  return { ...data, bookmarks: data.bookmarks.map((b) => ({ ...b })), folders: (data.folders || []).map((f) => ({ ...f })) };
}

function applyBulk(data, ids, op, value, nowIso = new Date().toISOString()) {
  if (!Array.isArray(ids) || ids.length > LIMITS.bulk || ids.some((i) => typeof i !== 'string')) throw new Error('Invalid selection.');
  const next = clone(data);
  const wanted = new Set(ids);
  let tag = null;
  if (op === 'addTag' || op === 'removeTag') {
    tag = normalizeTag(value);
    if (!tag) throw new Error('Enter a tag.');
  } else if (op === 'setFavorite') {
    if (typeof value !== 'boolean') throw new Error('Invalid value.');
  } else if (op === 'moveToFolder') {
    if (value !== null && !next.folders.some((f) => f.id === value)) throw new Error('That folder no longer exists.');
  } else if (op === 'setNotes') {
    if (typeof value !== 'string' || value.length > LIMITS.notes) throw new Error(`Notes can be up to ${LIMITS.notes} characters.`);
  } else if (op !== 'remove') {
    throw new Error('Unknown action.');
  }

  let changed = 0;
  for (const b of next.bookmarks) {
    if (!wanted.has(b.id) || b.removed) continue;
    b.tags = b.tags || [];
    let did = false;
    if (op === 'addTag') {
      if (!b.tags.some((t) => t.toLowerCase() === tag.toLowerCase()) && b.tags.length < LIMITS.tags) { b.tags.push(tag); did = true; }
    } else if (op === 'removeTag') {
      const n = b.tags.length;
      b.tags = b.tags.filter((t) => t.toLowerCase() !== tag.toLowerCase());
      did = b.tags.length !== n;
    } else if (op === 'setFavorite') {
      did = !!b.favorite !== value; b.favorite = value;
    } else if (op === 'moveToFolder') {
      did = (b.folderId || null) !== value; b.folderId = value;
    } else if (op === 'setNotes') {
      did = (b.notes || '') !== value; b.notes = value;
    } else if (op === 'remove') {
      // Soft removal keeps a marker so the next browser scan does not re-add it.
      b.removed = true; b.removedAt = nowIso; did = true;
    }
    if (did) { b.updatedAt = nowIso; changed++; }
  }
  return { data: next, changed };
}

/** Undo for removals and merges. A restored merged bookmark is also taken off its keeper's "also saved in" list. */
function restoreRemoved(data, ids) {
  if (!Array.isArray(ids) || ids.length > LIMITS.bulk || ids.some((i) => typeof i !== 'string')) throw new Error('Invalid selection.');
  const next = clone(data);
  const byId = new Map(next.bookmarks.map((b) => [b.id, b]));
  let restored = 0;
  for (const id of ids) {
    const b = byId.get(id);
    if (!b || !b.removed) continue;
    const keeper = b.mergedInto && byId.get(b.mergedInto);
    if (keeper && keeper.mergedFrom) {
      const i = keeper.mergedFrom.findIndex((m) => m.url === b.url && m.browser === b.browser && m.profile === b.profile && m.storage === b.storage);
      if (i >= 0) keeper.mergedFrom = keeper.mergedFrom.filter((_, k) => k !== i);
    }
    b.removed = false; delete b.removedAt; delete b.mergedInto;
    restored++;
  }
  return { data: next, restored };
}

function folderDepth(folders, id) {
  let d = 0;
  for (let cur = folders.find((f) => f.id === id); cur; cur = folders.find((f) => f.id === cur.parentId)) { d++; if (d > 64) break; }
  return d;
}
function cleanFolderName(name) {
  const n = String(name == null ? '' : name).trim().replace(/\s+/g, ' ');
  if (!n || n.length > LIMITS.folderName) throw new Error(`Folder names need 1 to ${LIMITS.folderName} characters.`);
  return n;
}
function assertUnique(folders, name, parentId, exceptId) {
  if (folders.some((f) => f.id !== exceptId && (f.parentId || null) === parentId && f.name.toLowerCase() === name.toLowerCase())) {
    throw new Error('A folder with that name already exists here.');
  }
}

function createFolder(data, name, parentId = null) {
  const next = clone(data);
  const clean = cleanFolderName(name);
  if (parentId !== null) {
    if (!next.folders.some((f) => f.id === parentId)) throw new Error('Parent folder not found.');
    if (folderDepth(next.folders, parentId) >= LIMITS.folderDepth) throw new Error(`Folders can be nested up to ${LIMITS.folderDepth} levels.`);
  }
  assertUnique(next.folders, clean, parentId, null);
  const id = 'f_' + crypto.randomBytes(6).toString('hex');
  next.folders.push({ id, name: clean, parentId });
  return { data: next, id };
}

function renameFolder(data, id, name) {
  const next = clone(data);
  const f = next.folders.find((x) => x.id === id);
  if (!f) throw new Error('Folder not found.');
  const clean = cleanFolderName(name);
  assertUnique(next.folders, clean, f.parentId || null, id);
  f.name = clean;
  return { data: next };
}

const subtreeHeight = (folders, id) => 1 + Math.max(0, ...folders.filter((f) => f.parentId === id).map((f) => subtreeHeight(folders, f.id)));

/** Move a folder (with everything inside it) under another folder, or to the top level with parentId = null. */
function moveFolder(data, id, parentId) {
  const next = clone(data);
  const f = next.folders.find((x) => x.id === id);
  if (!f) throw new Error('Folder not found.');
  if (parentId !== null) {
    if (!next.folders.some((x) => x.id === parentId)) throw new Error('Destination folder not found.');
    if (descendantIds(next.folders, id).has(parentId)) throw new Error('A folder cannot be moved inside itself.');
    if (folderDepth(next.folders, parentId) + subtreeHeight(next.folders, id) > LIMITS.folderDepth) throw new Error(`Folders can be nested up to ${LIMITS.folderDepth} levels.`);
  }
  assertUnique(next.folders, f.name, parentId, id);
  f.parentId = parentId;
  return { data: next };
}

/** Deleting a folder never deletes bookmarks: they and any subfolders move up one level. */
function deleteFolder(data, id) {
  const next = clone(data);
  const f = next.folders.find((x) => x.id === id);
  if (!f) throw new Error('Folder not found.');
  const parent = f.parentId || null;
  for (const c of next.folders) if (c.parentId === id) c.parentId = parent;
  for (const b of next.bookmarks) if (b.folderId === id) b.folderId = parent;
  next.folders = next.folders.filter((x) => x.id !== id);
  return { data: next };
}

// ---- Export ---------------------------------------------------------------

function toNetscapeHtml(data) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const root = { kids: new Map(), items: [] };
  for (const b of live(data)) {
    let node = root;
    for (const part of [nameOf(b.browser), b.profileName || b.profile, ...(b.sourcePath || [])]) {
      if (!node.kids.has(part)) node.kids.set(part, { kids: new Map(), items: [] });
      node = node.kids.get(part);
    }
    node.items.push(b);
  }
  const lines = [];
  const emit = (node, pad) => {
    for (const [name, kid] of node.kids) {
      lines.push(`${pad}<DT><H3>${esc(name)}</H3>`, `${pad}<DL><p>`);
      emit(kid, pad + '    ');
      lines.push(`${pad}</DL><p>`);
    }
    for (const b of node.items) {
      const added = b.addedAt ? ` ADD_DATE="${Math.floor(new Date(b.addedAt).getTime() / 1000)}"` : '';
      const tags = (b.tags || []).length ? ` TAGS="${esc(b.tags.join(','))}"` : '';
      lines.push(`${pad}<DT><A HREF="${esc(b.url)}"${added}${tags}>${esc(b.title || b.url)}</A>`);
    }
  };
  emit(root, '    ');
  return ['<!DOCTYPE NETSCAPE-Bookmark-file-1>', '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>Bookmarks</TITLE>', '<H1>Bookmarks</H1>', '<DL><p>', ...lines, '</DL><p>', ''].join('\n');
}

module.exports = { toDto, sanitizeQuery, queryBookmarks, stats, facets, applyBulk, restoreRemoved, moveFolder, createFolder, renameFolder, deleteFolder, toNetscapeHtml, normalizeTag, domainOf, LIMITS };
