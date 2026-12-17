'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { readMozLz4 } = require('./mozlz4');
const { readPlaces } = require('./places');

const ROOT_LABELS = {
  toolbarFolder: 'Bookmarks toolbar',
  bookmarksMenuFolder: 'Bookmarks menu',
  unfiledBookmarksFolder: 'Other bookmarks',
  mobileFolder: 'Mobile bookmarks',
};

function parseIni(text) {
  const sections = {};
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s[0] === ';' || s[0] === '#') continue;
    const m = s.match(/^\[(.+)\]$/);
    if (m) { cur = sections[m[1]] = {}; continue; }
    const kv = s.match(/^([^=]+)=(.*)$/);
    if (kv && cur) cur[kv[1].trim()] = kv[2].trim();
  }
  return sections;
}

async function discoverFirefoxProfiles(env = process.env) {
  if (!env.APPDATA) return [];
  const root = path.join(env.APPDATA, 'Mozilla/Firefox');
  if (!fs.existsSync(root)) return [];
  const out = [];
  const seen = new Set();
  const add = (dir, name) => {
    const key = path.resolve(dir).toLowerCase();
    if (seen.has(key) || !fs.existsSync(dir)) return;
    seen.add(key);
    out.push({ browserId: 'firefox', browserName: 'Mozilla Firefox', profileDir: path.basename(dir), profileName: name || path.basename(dir), dir });
  };
  try {
    const ini = parseIni(await fsp.readFile(path.join(root, 'profiles.ini'), 'utf8'));
    for (const [sec, v] of Object.entries(ini)) {
      if (/^Profile\d+$/.test(sec) && v.Path) add(v.IsRelative === '1' ? path.join(root, v.Path) : v.Path, v.Name);
    }
  } catch { /* fall through to folder scan */ }
  for (const e of await fsp.readdir(path.join(root, 'Profiles'), { withFileTypes: true }).catch(() => [])) {
    if (e.isDirectory()) add(path.join(root, 'Profiles', e.name), null);
  }
  return out;
}

function* walk(node, parts) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'text/x-moz-place') { yield { node, parts }; return; }
  if (node.type !== 'text/x-moz-place-container') return;
  const next = node.root ? parts : parts.concat(node.title || '');
  for (const c of node.children || []) yield* walk(c, next);
}

/**
 * Reads the newest bookmark backup in the profile. Returns null when the profile
 * has no backup (status is then decided by the caller).
 * NOTE: Firefox writes backups only after bookmark changes and at most about daily,
 * so this can trail live data. snapshotAt reports how old it is.
 */
async function readFirefoxBackup(profileDir) {
  const bdir = path.join(profileDir, 'bookmarkbackups');
  const names = (await fsp.readdir(bdir).catch(() => [])).filter((f) => /\.(jsonlz4|json)$/.test(f));
  if (!names.length) return null;
  const files = await Promise.all(names.map(async (f) => ({ f, st: await fsp.stat(path.join(bdir, f)) })));
  files.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
  const { f, st } = files[0];
  const buf = await fsp.readFile(path.join(bdir, f));
  const text = f.endsWith('.jsonlz4') ? readMozLz4(buf).toString('utf8') : buf.toString('utf8');
  const tree = JSON.parse(text);

  const bookmarks = [];
  for (const top of tree.children || []) {
    const label = ROOT_LABELS[top.root];
    if (!label) continue; // skip tag and system roots
    for (const child of top.children || []) {
      for (const { node, parts } of walk(child, [label])) {
        if (typeof node.uri !== 'string' || !node.uri || node.uri.startsWith('place:')) continue; // skip smart queries
        bookmarks.push({
          sourceId: String(node.guid || node.id || node.uri),
          url: node.uri,
          title: typeof node.title === 'string' ? node.title : '',
          sourcePath: parts,
          addedAt: node.dateAdded ? new Date(node.dateAdded / 1000).toISOString() : null,
        });
      }
    }
  }
  return { bookmarks, snapshotAt: st.mtime.toISOString() };
}

/**
 * Prefer the live database (current). If it cannot be read, fall back to the newest
 * backup and say so. Returns null when the profile has no bookmark data at all.
 */
async function readFirefoxProfile(dir) {
  let placesErr = null;
  if (fs.existsSync(path.join(dir, 'places.sqlite'))) {
    try { return { ...(await readPlaces(dir)), via: 'places' }; } catch (e) { placesErr = e.message; }
  }
  const b = await readFirefoxBackup(dir);
  if (b) return { ...b, via: 'backup', note: placesErr ? `Used the latest backup because the live database could not be read: ${placesErr}` : null };
  if (placesErr) throw new Error(placesErr);
  return null;
}

module.exports = { discoverFirefoxProfiles, readFirefoxBackup, readFirefoxProfile, parseIni };
