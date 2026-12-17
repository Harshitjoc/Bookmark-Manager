'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const BROWSERS = [
  { id: 'chrome', name: 'Google Chrome', base: 'LOCALAPPDATA', rel: 'Google/Chrome/User Data' },
  { id: 'chrome-beta', name: 'Chrome Beta', base: 'LOCALAPPDATA', rel: 'Google/Chrome Beta/User Data' },
  { id: 'edge', name: 'Microsoft Edge', base: 'LOCALAPPDATA', rel: 'Microsoft/Edge/User Data' },
  { id: 'brave', name: 'Brave', base: 'LOCALAPPDATA', rel: 'BraveSoftware/Brave-Browser/User Data' },
  { id: 'vivaldi', name: 'Vivaldi', base: 'LOCALAPPDATA', rel: 'Vivaldi/User Data' },
  { id: 'opera', name: 'Opera', base: 'APPDATA', rel: 'Opera Software/Opera Stable' },
  { id: 'opera-gx', name: 'Opera GX', base: 'APPDATA', rel: 'Opera Software/Opera GX Stable' },
];
// "Bookmarks" is the classic file; "AccountBookmarks" appears for some signed-in profiles.
const STORAGE_FILES = [
  { file: 'Bookmarks', storage: 'local' },
  { file: 'AccountBookmarks', storage: 'account' },
];
const ROOT_LABELS = { bookmark_bar: 'Bookmarks bar', other: 'Other bookmarks', synced: 'Mobile bookmarks' };
const WEBKIT_EPOCH_MS = 11644473600000; // 1601-01-01 to 1970-01-01
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function webkitToIso(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ms = n / 1000 - WEBKIT_EPOCH_MS;
  const d = new Date(ms);
  return ms < 0 || Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Profiles that exist on disk. Stale Local State entries (no folder) are ignored. */
async function discoverChromiumProfiles(env = process.env) {
  const found = [];
  for (const def of BROWSERS) {
    if (!env[def.base]) continue;
    const root = path.join(env[def.base], def.rel);
    if (!fs.existsSync(root)) continue;

    let cache = {};
    try {
      const ls = JSON.parse(await fsp.readFile(path.join(root, 'Local State'), 'utf8'));
      cache = (ls.profile && ls.profile.info_cache) || {};
    } catch { /* Local State unreadable: fall back to folder scan */ }

    const dirs = new Set(Object.keys(cache));
    for (const e of await fsp.readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory() && /^(Default|Profile \d+)$/.test(e.name)) dirs.add(e.name);
    }
    for (const d of [...dirs].sort()) {
      const dir = path.join(root, d);
      if (!fs.existsSync(dir)) continue;
      const c = cache[d] || {};
      found.push({ browserId: def.id, browserName: def.name, profileDir: d, profileName: c.name || d, dir });
    }
    if (STORAGE_FILES.some((s) => fs.existsSync(path.join(root, s.file)))) {
      found.push({ browserId: def.id, browserName: def.name, profileDir: '(root)', profileName: def.name, dir: root });
    }
  }
  return found;
}

async function readJsonWithRetry(file) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      return JSON.parse(await fsp.readFile(file, 'utf8'));
    } catch (e) {
      last = e;
      const transient = e instanceof SyntaxError || e.code === 'EBUSY' || e.code === 'EPERM';
      if (!transient) break;
      await sleep(150); // the browser may be mid-write
    }
  }
  if (last instanceof SyntaxError) throw new Error('Bookmark file is not valid JSON (it may have been mid-write). Try again.');
  if (last && (last.code === 'EBUSY' || last.code === 'EPERM')) throw new Error('Bookmark file is locked by the browser. Try again.');
  throw new Error(`Could not read bookmark file (${(last && last.code) || last}).`);
}

/** Roots are usually folders, but some browsers nest extra objects (e.g. Opera custom_root). */
function collectRoots(roots) {
  const out = [];
  const visit = (key, val) => {
    if (!val || typeof val !== 'object' || Array.isArray(val)) return;
    if (val.type === 'folder') {
      if (/^trash$/i.test(key)) return;
      out.push([ROOT_LABELS[key] || val.name || key, val]);
      return;
    }
    if (val.type) return; // other node types (e.g. workspaces) are not bookmarks
    for (const [k, v] of Object.entries(val)) visit(k, v);
  };
  for (const [k, v] of Object.entries(roots || {})) visit(k, v);
  return out;
}

function* walk(node, parts) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'url') { yield { node, parts }; return; }
  if (node.type !== 'folder') return;
  const next = parts.concat(node.name || '');
  for (const c of node.children || []) yield* walk(c, next);
}

async function readChromiumFile(filePath) {
  const json = await readJsonWithRetry(filePath);
  if (!json || typeof json !== 'object' || typeof json.roots !== 'object') throw new Error('Unrecognized bookmark file layout.');
  const bookmarks = [];
  for (const [label, rootNode] of collectRoots(json.roots)) {
    for (const child of rootNode.children || []) {
      for (const { node, parts } of walk(child, [label])) {
        if (typeof node.url !== 'string' || !node.url) continue;
        bookmarks.push({
          sourceId: String(node.guid || node.id || node.url),
          url: node.url,
          title: typeof node.name === 'string' ? node.name : '',
          sourcePath: parts,
          addedAt: webkitToIso(node.date_added),
        });
      }
    }
  }
  return { bookmarks };
}

module.exports = { BROWSERS, STORAGE_FILES, discoverChromiumProfiles, readChromiumFile, webkitToIso };
