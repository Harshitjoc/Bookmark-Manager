'use strict';
const crypto = require('node:crypto');

const bookmarkId = (key) => 'bm_' + crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
const SOURCE_FIELDS = ['url', 'title', 'sourcePath', 'addedAt', 'profileName'];

/**
 * Pure merge of a scan into stored data. Rules:
 * - Source-owned fields (url, title, path) refresh; user fields (tags, notes, favorite) never change.
 * - A bookmark that vanishes from a source that was read successfully is flagged
 *   missingAtSource, never deleted. It is unflagged if it reappears.
 * - A source that failed to read changes nothing.
 */
function mergeScan(data, scan, now) {
  const next = { ...data, bookmarks: data.bookmarks.map((b) => ({ ...b })), sources: { ...(data.sources || {}) } };
  const byKey = new Map(next.bookmarks.map((b) => [b.sourceKey, b]));
  const summary = [];

  for (const src of scan.sources) {
    const entry = { sourceKey: src.sourceKey, browser: src.browser, browserName: src.browserName, profile: src.profile, profileName: src.profileName, storage: src.storage, status: src.status, via: src.via || null, note: src.note || null, total: 0, added: 0, updated: 0, missing: 0 };
    if (src.status !== 'ok') {
      entry.error = src.error;
      if (next.sources[src.sourceKey]) next.sources[src.sourceKey] = { ...next.sources[src.sourceKey], lastError: src.error, lastErrorAt: now };
      summary.push(entry);
      continue;
    }

    const seen = new Set();
    for (const raw of src.bookmarks) {
      const key = `${src.sourceKey}|${raw.sourceId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entry.total++;
      const incoming = { url: raw.url, title: raw.title, sourcePath: raw.sourcePath, addedAt: raw.addedAt, profileName: src.profileName };
      const cur = byKey.get(key);
      if (!cur) {
        const rec = {
          id: bookmarkId(key), sourceKey: key, source: src.sourceKey,
          browser: src.browser, profile: src.profile, storage: src.storage, ...incoming,
          firstSeenAt: now, lastSeenAt: now, missingAtSource: false, missingSince: null,
          favorite: raw.favorite === true,
          tags: Array.isArray(raw.tags) ? raw.tags.filter((t) => typeof t === 'string' && t.trim()).slice(0, 20).map((t) => t.trim().slice(0, 40)) : [],
          notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 5000) : '',
        };
        next.bookmarks.push(rec);
        byKey.set(key, rec);
        entry.added++;
        continue;
      }
      if (SOURCE_FIELDS.some((f) => JSON.stringify(cur[f]) !== JSON.stringify(incoming[f]))) entry.updated++;
      Object.assign(cur, incoming, { lastSeenAt: now, missingAtSource: false, missingSince: null });
    }

    for (const b of next.bookmarks) {
      if (b.source === src.sourceKey && !seen.has(b.sourceKey) && !b.missingAtSource) {
        b.missingAtSource = true;
        b.missingSince = now;
        entry.missing++;
      }
    }
    next.sources[src.sourceKey] = { browser: src.browser, profile: src.profile, profileName: src.profileName, storage: src.storage, lastScanAt: now, snapshotAt: src.snapshotAt || null, via: src.via || null, count: entry.total, lastError: null };
    summary.push(entry);
  }
  return { data: next, summary };
}

module.exports = { mergeScan, bookmarkId };
