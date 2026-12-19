'use strict';
/*
 * Bookmark Manager native-messaging host. Zero dependencies; copied next to host-config.json at setup time.
 *
 * The browser starts this process and talks to it over stdin/stdout using length-prefixed JSON.
 * The host never opens a network port and never reads bookmark data. It does two things:
 *   save      - queue a page the user chose to save (written as a small file in the app's inbox folder)
 *   syncHint  - tell the app "bookmarks changed, rescan soon" (contains no bookmark data)
 * The desktop app picks the files up. If the app is closed they wait there until it opens.
 *
 * Everything on stdout must be a framed message. Diagnostics go to stderr only.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const HOST_VERSION = 1;
const MAX_IN = 64 * 1024;          // far below the browser's own 64 MiB limit: we only ever need tiny messages
const MAX_URL = 8192;
const MAX_TITLE = 1000;
const MAX_TAGS = 20;
const MAX_TAG = 40;
const MAX_NOTES = 5000;
const MAX_INBOX_FILES = 500;
const HINT_MIN_GAP_MS = 2000;
const IDLE_EXIT_MS = 30000;
const APP_ALIVE_MS = 30000;
const LE = os.endianness() === 'LE';

function loadConfig() {
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'host-config.json'), 'utf8'));
  if (!cfg || typeof cfg.dataDir !== 'string' || !path.isAbsolute(cfg.dataDir)) throw new Error('Bad host-config.json');
  return {
    dataDir: cfg.dataDir,
    allowedOrigins: Array.isArray(cfg.allowedOrigins) ? cfg.allowedOrigins.filter((x) => typeof x === 'string') : [],
    allowedFirefoxIds: Array.isArray(cfg.allowedFirefoxIds) ? cfg.allowedFirefoxIds.filter((x) => typeof x === 'string') : [],
  };
}

/** The browser passes the caller as an argument: chrome-extension://ID/ (Chromium) or the add-on ID (Firefox). */
function callerAllowed(args, cfg) {
  return args.some((a) => cfg.allowedOrigins.includes(a) || cfg.allowedFirefoxIds.includes(a));
}

function frame(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  if (LE) head.writeUInt32LE(body.length); else head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
}
const reply = (obj) => process.stdout.write(frame(obj));

function cleanText(v, max) {
  return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
}

/** Returns { ok:true, item } or { ok:false, error }. Only plain web addresses are accepted. */
function validateSave(m) {
  if (typeof m.url !== 'string' || m.url.length > MAX_URL) return { ok: false, error: 'bad-url' };
  let u;
  try { u = new URL(m.url); } catch { return { ok: false, error: 'bad-url' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: 'bad-url' };
  const tags = [];
  if (m.tags !== undefined) {
    if (!Array.isArray(m.tags)) return { ok: false, error: 'bad-tags' };
    for (const t of m.tags.slice(0, MAX_TAGS)) {
      const c = cleanText(t, MAX_TAG);
      if (c && !tags.some((x) => x.toLowerCase() === c.toLowerCase())) tags.push(c);
    }
  }
  const notes = cleanText(m.notes, MAX_NOTES);
  const favorite = m.favorite === true;
  return { ok: true, item: { url: u.href, title: cleanText(m.title, MAX_TITLE), tags, notes, favorite } };
}

function inboxDir(cfg) { return path.join(cfg.dataDir, 'inbox'); }

function appRunning(cfg) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(cfg.dataDir, 'native', 'app-running.json'), 'utf8'));
    return typeof j.at === 'number' && Date.now() - j.at < APP_ALIVE_MS;
  } catch { return false; }
}

function atomicWrite(dir, name, text) {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.tmp-${crypto.randomBytes(6).toString('hex')}`);
  fs.writeFileSync(tmp, text, { flag: 'wx' });
  fs.renameSync(tmp, path.join(dir, name));
}

function handle(m, cfg) {
  if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.type !== 'string') return { ok: false, error: 'bad-message' };
  switch (m.type) {
    case 'ping':
      return { ok: true, type: 'pong', hostVersion: HOST_VERSION, appRunning: appRunning(cfg) };
    case 'save': {
      const v = validateSave(m);
      if (!v.ok) return v;
      const dir = inboxDir(cfg);
      let count = 0;
      try { count = fs.readdirSync(dir).filter((f) => !f.startsWith('.')).length; } catch { /* created on write */ }
      if (count >= MAX_INBOX_FILES) return { ok: false, error: 'inbox-full' };
      atomicWrite(dir, `save-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.json`, JSON.stringify({ v: 1, type: 'save', at: new Date().toISOString(), ...v.item }));
      return { ok: true, queued: true, appRunning: appRunning(cfg) };
    }
    case 'syncHint': {
      const dir = inboxDir(cfg);
      const hint = path.join(dir, 'rescan.hint');
      try { if (Date.now() - fs.statSync(hint).mtimeMs < HINT_MIN_GAP_MS) return { ok: true, skipped: true }; } catch { /* none yet */ }
      atomicWrite(dir, 'rescan.hint', JSON.stringify({ v: 1, at: new Date().toISOString() }));
      return { ok: true, appRunning: appRunning(cfg) };
    }
    default:
      return { ok: false, error: 'unknown-type' };
  }
}

function main() {
  let cfg;
  try { cfg = loadConfig(); } catch (e) { process.stderr.write(`host: ${e.message}\n`); process.exit(2); }
  const args = process.argv.slice(2);
  const allowed = callerAllowed(args, cfg);
  let buf = Buffer.alloc(0);
  let idle = setTimeout(() => process.exit(0), IDLE_EXIT_MS);

  process.stdin.on('data', (chunk) => {
    clearTimeout(idle);
    idle = setTimeout(() => process.exit(0), IDLE_EXIT_MS);
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const len = LE ? buf.readUInt32LE(0) : buf.readUInt32BE(0);
      if (len > MAX_IN) { reply({ ok: false, error: 'message-too-large' }); process.exit(3); }
      if (buf.length < 4 + len) break;
      const raw = buf.subarray(4, 4 + len);
      buf = buf.subarray(4 + len);
      if (!allowed) { reply({ ok: false, error: 'caller-not-allowed' }); process.exit(4); }
      let msg;
      try { msg = JSON.parse(raw.toString('utf8')); } catch { reply({ ok: false, error: 'bad-json' }); continue; }
      let out;
      try { out = handle(msg, cfg); } catch (e) { process.stderr.write(`host: ${e.message}\n`); out = { ok: false, error: 'host-error' }; }
      reply(out);
    }
  });
  process.stdin.on('end', () => process.exit(0));
}

if (require.main === module) main();
module.exports = { frame, validateSave, callerAllowed, handle, MAX_IN, MAX_INBOX_FILES };
