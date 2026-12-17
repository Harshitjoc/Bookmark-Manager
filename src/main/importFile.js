'use strict';
// Fallback import: bookmark files exported from any browser (Netscape HTML) and this app's own JSON export.
const crypto = require('node:crypto');

const MAX_BOOKMARKS = 200000;
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k[0] === '#') {
      const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[k];
  });
}

function parseAttrs(s) {
  const out = {};
  for (const m of s.matchAll(/([a-z_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

function toIso(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ms = n < 1e11 ? n * 1000 : n < 1e14 ? n : n / 1000; // seconds, milliseconds, or microseconds
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function parseNetscapeHtml(html) {
  const lower = html.toLowerCase();
  const re = /<(\/?)(dl|h3|a)\b([^>]*)>/gi;
  const stack = [];
  const seen = new Map();
  const bookmarks = [];
  let pending = null;
  let m;
  while ((m = re.exec(html))) {
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    if (tag === 'dl') {
      if (closing) stack.pop(); else { stack.push(pending); pending = null; }
      continue;
    }
    if (closing) continue;
    const end = lower.indexOf(`</${tag}>`, re.lastIndex);
    if (end < 0) continue;
    const text = decodeEntities(html.slice(re.lastIndex, end).replace(/<[^>]*>/g, '')).trim();
    re.lastIndex = end;
    if (tag === 'h3') { pending = text; continue; }
    const attrs = parseAttrs(m[3]);
    const url = (attrs.href || '').trim();
    if (!url || url.length > 8192) continue;
    if (bookmarks.length >= MAX_BOOKMARKS) throw new Error('This file has too many bookmarks to import.');
    const path = stack.filter((x) => x);
    const key = `${path.join('/')}|${url}`;
    const n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    bookmarks.push({
      sourceId: sha1(`${key}|${n}`),
      url, title: text.slice(0, 1000), sourcePath: path.map((p) => p.slice(0, 300)).slice(0, 20),
      addedAt: toIso(attrs.add_date),
      tags: attrs.tags ? attrs.tags.split(',').map((t) => t.trim()).filter(Boolean) : [],
    });
  }
  return bookmarks;
}

function parseJsonExport(text) {
  let j;
  try { j = JSON.parse(text); } catch { throw new Error('That file is not valid JSON.'); }
  if (!j || !Array.isArray(j.bookmarks)) throw new Error('That JSON file is not a Bookmark Manager export.');
  const out = [];
  for (const r of j.bookmarks) {
    if (!r || typeof r.url !== 'string' || !r.url || r.removed) continue;
    if (out.length >= MAX_BOOKMARKS) throw new Error('This file has too many bookmarks to import.');
    const path = Array.isArray(r.sourcePath) ? r.sourcePath.filter((p) => typeof p === 'string').map((p) => p.slice(0, 300)).slice(0, 20) : [];
    out.push({
      sourceId: sha1(`${r.id || ''}|${path.join('/')}|${r.url}`),
      url: r.url.slice(0, 8192), title: str(r.title, 1000), sourcePath: path, addedAt: typeof r.addedAt === 'string' ? r.addedAt : null,
      tags: Array.isArray(r.tags) ? r.tags : [], notes: str(r.notes, 5000), favorite: r.favorite === true,
    });
  }
  return out;
}

/** Returns a scan "source" that the normal importer merges. Re-importing the same file name updates it in place. */
function parseBookmarkFile(text, filename) {
  const name = String(filename || 'bookmarks').slice(0, 120);
  const bookmarks = /^\s*\{/.test(text) ? parseJsonExport(text) : parseNetscapeHtml(text);
  return {
    sourceKey: `file|${sha1(name.toLowerCase()).slice(0, 10)}|import`,
    browser: 'file', browserName: 'Imported file', profile: name, profileName: name, storage: 'file',
    status: 'ok', bookmarks, snapshotAt: new Date().toISOString(),
  };
}

module.exports = { parseBookmarkFile, parseNetscapeHtml, parseJsonExport };
