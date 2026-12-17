#!/usr/bin/env node
'use strict';
/**
 * Phase 2 discovery spike. READ-ONLY. Lists browsers, profiles and bookmark
 * storage, and writes a report with structure and counts only.
 * The report contains NO bookmark URLs, titles, or account emails.
 * Usage: node spike/discover.js
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { readMozLz4 } = require('./lz4');

const CHROMIUM = [
  { id: 'chrome', name: 'Google Chrome', base: 'LOCALAPPDATA', rel: 'Google/Chrome/User Data' },
  { id: 'chrome-beta', name: 'Chrome Beta', base: 'LOCALAPPDATA', rel: 'Google/Chrome Beta/User Data' },
  { id: 'edge', name: 'Microsoft Edge', base: 'LOCALAPPDATA', rel: 'Microsoft/Edge/User Data' },
  { id: 'brave', name: 'Brave', base: 'LOCALAPPDATA', rel: 'BraveSoftware/Brave-Browser/User Data' },
  { id: 'vivaldi', name: 'Vivaldi', base: 'LOCALAPPDATA', rel: 'Vivaldi/User Data' },
  { id: 'opera', name: 'Opera', base: 'APPDATA', rel: 'Opera Software/Opera Stable' },
  { id: 'opera-gx', name: 'Opera GX', base: 'APPDATA', rel: 'Opera Software/Opera GX Stable' },
];
const BOOKMARK_FILES = ['Bookmarks', 'AccountBookmarks'];
const PROCESS_NAMES = ['chrome.exe', 'msedge.exe', 'firefox.exe', 'brave.exe', 'vivaldi.exe', 'opera.exe'];

const safe = (fn, fallback = null) => { try { return fn(); } catch { return fallback; } };
const iso = (d) => d.toISOString();

function makeRedactor(env) {
  const user = env.USERNAME || safe(() => os.userInfo().username) || '';
  return (s) => (user ? String(s).split(user).join('<user>') : String(s));
}

function statInfo(p) {
  const st = safe(() => fs.statSync(p));
  return st ? { exists: true, size: st.size, modified: iso(st.mtime) } : { exists: false };
}

// ---- Chromium ---------------------------------------------------------

function summarizeNode(node, acc = { urls: 0, folders: 0, maxDepth: 0 }, depth = 0) {
  acc.maxDepth = Math.max(acc.maxDepth, depth);
  if (node.type === 'url') acc.urls++;
  else if (node.type === 'folder') acc.folders++;
  for (const c of node.children || []) summarizeNode(c, acc, depth + 1);
  return acc;
}

function probeChromiumFile(file) {
  const info = statInfo(file);
  if (!info.exists) return info;
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { return { ...info, readable: false, error: e.code || String(e) }; }
  try {
    const j = JSON.parse(raw);
    const roots = {};
    for (const [k, v] of Object.entries(j.roots || {})) {
      if (v && typeof v === 'object' && v.type) roots[k] = summarizeNode(v);
      else roots[k] = { note: `non-folder entry (${typeof v})` };
    }
    return {
      ...info, readable: true, parseOk: true,
      topLevelKeys: Object.keys(j), hasChecksum: 'checksum' in j, version: j.version ?? null, roots,
    };
  } catch { return { ...info, readable: true, parseOk: false }; }
}

function discoverChromium(def, env, redact) {
  const root = path.join(env[def.base] || '', def.rel);
  const out = { id: def.id, name: def.name, root: redact(root), installed: fs.existsSync(root), profiles: [] };
  if (!out.installed) return out;

  const localState = safe(() => JSON.parse(fs.readFileSync(path.join(root, 'Local State'), 'utf8')));
  out.localStateReadable = !!localState;
  const cache = (localState && localState.profile && localState.profile.info_cache) || {};
  out.lastVersion = safe(() => fs.readFileSync(path.join(root, 'Last Version'), 'utf8').trim());

  const dirs = new Set(Object.keys(cache));
  for (const e of safe(() => fs.readdirSync(root, { withFileTypes: true }), [])) {
    if (e.isDirectory() && /^(Default|Profile \d+)$/.test(e.name)) dirs.add(e.name);
  }
  const names = [...dirs];
  if (BOOKMARK_FILES.some((f) => fs.existsSync(path.join(root, f)))) names.push('.'); // Opera-style layout

  for (const dir of names.sort()) {
    const p = path.join(root, dir);
    const entry = cache[dir] || {};
    const files = {};
    for (const f of BOOKMARK_FILES) files[f] = probeChromiumFile(path.join(p, f));
    out.profiles.push({
      dir: dir === '.' ? '(browser root)' : dir,
      inLocalState: dir in cache,
      displayName: entry.name || null,
      signedIn: !!entry.user_name, // boolean only; the account name is never recorded
      files,
      hasBackupFile: fs.existsSync(path.join(p, 'Bookmarks.bak')),
    });
  }
  return out;
}

// ---- Firefox ----------------------------------------------------------

function parseIni(text) {
  const sections = {};
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith(';') || s.startsWith('#')) continue;
    const m = s.match(/^\[(.+)\]$/);
    if (m) { cur = sections[m[1]] = {}; continue; }
    const kv = s.match(/^([^=]+)=(.*)$/);
    if (kv && cur) cur[kv[1].trim()] = kv[2].trim();
  }
  return sections;
}

function summarizeMoz(node, acc = { bookmarks: 0, folders: 0 }) {
  if (node.type === 'text/x-moz-place') acc.bookmarks++;
  else if (node.type === 'text/x-moz-place-container') acc.folders++;
  for (const c of node.children || []) summarizeMoz(c, acc);
  return acc;
}

function probeFirefoxProfile(dir) {
  const places = statInfo(path.join(dir, 'places.sqlite'));
  const wal = statInfo(path.join(dir, 'places.sqlite-wal'));
  const res = { places, wal };

  if (places.exists) {
    const tmp = path.join(os.tmpdir(), `bm-spike-${process.pid}-${Date.now()}.sqlite`);
    try { fs.copyFileSync(path.join(dir, 'places.sqlite'), tmp); res.canCopyPlaces = true; }
    catch (e) { res.canCopyPlaces = false; res.copyError = e.code || String(e); }
    finally { safe(() => fs.rmSync(tmp, { force: true })); }
  }

  const bdir = path.join(dir, 'bookmarkbackups');
  const files = safe(() => fs.readdirSync(bdir), [])
    .filter((f) => /\.(jsonlz4|json)$/.test(f))
    .map((f) => ({ f, st: fs.statSync(path.join(bdir, f)) }))
    .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
  res.backupCount = files.length;
  res.newestBackups = files.slice(0, 3).map(({ f, st }) => ({ ext: path.extname(f), size: st.size, modified: iso(st.mtime) }));

  const newest = files.find((x) => x.f.endsWith('.jsonlz4'));
  if (newest) {
    try {
      const json = JSON.parse(readMozLz4(fs.readFileSync(path.join(bdir, newest.f))).toString('utf8'));
      res.newestBackupDecode = { ok: true, ...summarizeMoz(json) };
    } catch (e) { res.newestBackupDecode = { ok: false, error: String(e.message || e) }; }
    if (places.exists) {
      const lagMin = Math.round((fs.statSync(path.join(dir, 'places.sqlite')).mtimeMs - newest.st.mtimeMs) / 60000);
      res.placesMinusBackupMinutes = lagMin; // large positive = backups may lag live data
    }
  }
  return res;
}

function discoverFirefox(env, redact) {
  const root = path.join(env.APPDATA || '', 'Mozilla/Firefox');
  const out = { root: redact(root), installed: fs.existsSync(root), profiles: [] };
  if (!out.installed) return out;

  const ini = safe(() => parseIni(fs.readFileSync(path.join(root, 'profiles.ini'), 'utf8')));
  out.profilesIniReadable = !!ini;
  const seen = new Set();
  const add = (abs, meta) => {
    const key = path.resolve(abs).toLowerCase();
    if (seen.has(key) || !fs.existsSync(abs)) return;
    seen.add(key);
    out.profiles.push({ ...meta, dir: redact(abs), ...probeFirefoxProfile(abs) });
  };
  for (const [name, sec] of Object.entries(ini || {})) {
    if (!/^Profile\d+$/.test(name) || !sec.Path) continue;
    const abs = sec.IsRelative === '1' ? path.join(root, sec.Path) : sec.Path;
    add(abs, { name: sec.Name || null, listedInIni: true, isDefault: sec.Default === '1' });
  }
  const profilesDir = path.join(root, 'Profiles');
  for (const e of safe(() => fs.readdirSync(profilesDir, { withFileTypes: true }), [])) {
    if (e.isDirectory()) add(path.join(profilesDir, e.name), { name: null, listedInIni: false });
  }
  return out;
}

// ---- Runner -----------------------------------------------------------

function runningBrowsers() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(null);
    execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true }, (err, stdout) => {
      if (err) return resolve(null);
      const names = new Set(stdout.split(/\r?\n/).map((l) => (l.match(/^"([^"]+)"/) || [])[1]).filter(Boolean).map((n) => n.toLowerCase()));
      resolve(PROCESS_NAMES.filter((n) => names.has(n)));
    });
  });
}

async function run(env = process.env) {
  const redact = makeRedactor(env);
  return {
    generatedAt: new Date().toISOString(),
    platform: `${process.platform} ${os.release()}`,
    node: process.version,
    runningBrowsers: await runningBrowsers(),
    chromium: CHROMIUM.map((d) => discoverChromium(d, env, redact)),
    firefox: discoverFirefox(env, redact),
  };
}

function printSummary(r) {
  console.log('\nBookmark discovery (read-only)\n');
  console.log('Running browsers:', r.runningBrowsers ? r.runningBrowsers.join(', ') || 'none' : 'unknown');
  for (const b of r.chromium) {
    if (!b.installed) { console.log(`- ${b.name}: not found`); continue; }
    console.log(`- ${b.name}: ${b.profiles.length} profile(s)`);
    for (const p of b.profiles) {
      const found = BOOKMARK_FILES.filter((f) => p.files[f].exists).join(' + ') || 'no bookmark file';
      console.log(`    ${p.dir}: ${found}`);
    }
  }
  const ff = r.firefox;
  console.log(ff.installed ? `- Firefox: ${ff.profiles.length} profile(s)` : '- Firefox: not found');
  for (const p of ff.profiles || []) {
    const d = p.newestBackupDecode;
    console.log(`    ${p.name || '(unlisted)'}: places.sqlite ${p.places.exists ? 'yes' : 'no'}, backups ${p.backupCount}, newest decode ${d ? (d.ok ? `ok (${d.bookmarks} bookmarks)` : 'FAILED') : 'n/a'}`);
  }
}

if (require.main === module) {
  run().then((r) => {
    printSummary(r);
    const out = path.join(process.cwd(), 'bookmark-discovery-report.json');
    fs.writeFileSync(out, JSON.stringify(r, null, 2));
    console.log(`\nReport written to ${out}`);
    console.log('It contains structure and counts only: no URLs, titles, or account names.');
  });
}

module.exports = { run, probeChromiumFile, parseIni };
