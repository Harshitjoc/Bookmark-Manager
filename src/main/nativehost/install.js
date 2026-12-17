'use strict';
// One-click setup for the browser extension's connection to the app: writes the native-messaging host files and
// registers them for each browser under the current user's registry (no administrator rights).
const fsp = require('node:fs/promises');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { HOST_NAME, HOST_DESCRIPTION, FIREFOX_ID, CHROMIUM_ID, CHROMIUM_IDS } = require('./constants');

const NM = (vendorPath) => `HKCU\\Software\\${vendorPath}\\NativeMessagingHosts\\${HOST_NAME}`;
// Registry locations for Chrome, Edge and Firefox are from each vendor's documentation. Brave's is from memory and unverified.
const BROWSERS = [
  { id: 'chrome', name: 'Google Chrome', family: 'chromium', key: NM('Google\\Chrome'), exe: 'chrome.exe', page: 'chrome://extensions', documented: true },
  { id: 'edge', name: 'Microsoft Edge', family: 'chromium', key: NM('Microsoft\\Edge'), exe: 'msedge.exe', page: 'edge://extensions', documented: true },
  { id: 'brave', name: 'Brave', family: 'chromium', key: NM('BraveSoftware\\Brave-Browser'), exe: 'brave.exe', page: 'brave://extensions', documented: false },
  { id: 'firefox', name: 'Mozilla Firefox', family: 'firefox', key: NM('Mozilla'), exe: 'firefox.exe', page: 'about:debugging#/runtime/this-firefox', documented: true },
];
const origin = () => `chrome-extension://${CHROMIUM_ID}/`;
const origins = (ids = CHROMIUM_IDS) => ids.map((id) => `chrome-extension://${id}/`);

function defaultReg(args) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return reject(new Error('Browser registration is only available on Windows.'));
    execFile('reg', args, { windowsHide: true }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve({ stdout })));
  });
}

function paths(userData) {
  const dir = path.join(userData, 'native-host');
  return {
    dir, hostJs: path.join(dir, 'host.js'), config: path.join(dir, 'host-config.json'), bat: path.join(dir, 'host.bat'),
    manifest: { chromium: path.join(dir, 'manifest-chromium.json'), firefox: path.join(dir, 'manifest-firefox.json') },
  };
}

/** The launcher the browser runs. The app itself acts as the Node runtime, so users need to install nothing. */
function batchFile({ runtime, exe, hostJs }) {
  const q = (p) => {
    if (/["\r\n\0]/.test(p)) throw new Error('A path contains a character that cannot be used here.');
    return `"${p.replace(/%/g, '%%')}"`;
  };
  const lines = ['@echo off', 'setlocal'];
  if (runtime === 'electron') lines.push('set ELECTRON_RUN_AS_NODE=1');
  lines.push(`${q(exe)} ${q(hostJs)} %*`, 'exit /b %ERRORLEVEL%');
  return lines.join('\r\n') + '\r\n';
}

function manifests(batPath, ids = CHROMIUM_IDS) {
  const base = { name: HOST_NAME, description: HOST_DESCRIPTION, path: batPath, type: 'stdio' };
  return {
    chromium: { ...base, allowed_origins: origins(ids) },
    firefox: { ...base, allowed_extensions: [FIREFOX_ID] },
  };
}

/** Writes the helper, its launcher and the manifests. Touches no registry, so it is safe to use for testing. */
async function writeHostFiles({ userData, dataDir, appExe, hostSource, runtime = 'electron', nodeExe = null }) {
  const p = paths(userData);
  const exe = runtime === 'node' ? nodeExe : appExe;
  if (!exe) throw new Error('No program available to run the host.');
  await fsp.mkdir(p.dir, { recursive: true });
  await fsp.writeFile(p.hostJs, await fsp.readFile(hostSource));
  await fsp.writeFile(p.config, JSON.stringify({ dataDir, allowedOrigins: origins(), allowedFirefoxIds: [FIREFOX_ID], runtime }, null, 2));
  await fsp.writeFile(p.bat, batchFile({ runtime, exe, hostJs: p.hostJs }));
  const m = manifests(p.bat);
  await fsp.writeFile(p.manifest.chromium, JSON.stringify(m.chromium, null, 2));
  await fsp.writeFile(p.manifest.firefox, JSON.stringify(m.firefox, null, 2));
  return p;
}

async function install({ reg = defaultReg, ...opts }) {
  const p = await writeHostFiles(opts);
  const registered = [];
  for (const b of BROWSERS) {
    try { await reg(['add', b.key, '/ve', '/t', 'REG_SZ', '/d', p.manifest[b.family], '/f']); registered.push({ id: b.id, ok: true }); }
    catch (e) { registered.push({ id: b.id, ok: false, error: String(e.stderr || e.message).trim().slice(0, 200) }); }
  }
  return { paths: p, registered };
}

async function uninstall({ userData, reg = defaultReg }) {
  for (const b of BROWSERS) { try { await reg(['delete', b.key, '/f']); } catch { /* not registered */ } }
  await fsp.rm(paths(userData).dir, { recursive: true, force: true });
}

async function status({ userData, reg = defaultReg, appExe }) {
  const p = paths(userData);
  const exists = async (f) => fsp.access(f).then(() => true, () => false);
  const filesOk = (await exists(p.hostJs)) && (await exists(p.config)) && (await exists(p.bat));
  let bat = '';
  try { bat = await fsp.readFile(p.bat, 'utf8'); } catch { /* not installed */ }
  const pointsAtThisApp = !!appExe && bat.includes(`"${appExe.replace(/%/g, '%%')}"`);
  const browsers = [];
  for (const b of BROWSERS) {
    let registeredTo = null;
    try { registeredTo = ((await reg(['query', b.key, '/ve'])).stdout.match(/REG_SZ\s+(.+?)\s*$/m) || [])[1] || null; } catch { /* not registered */ }
    browsers.push({ id: b.id, name: b.name, documented: b.documented, registered: !!registeredTo && registeredTo === p.manifest[b.family] });
  }
  const anyRegistered = browsers.some((b) => b.registered);
  return { installed: filesOk && anyRegistered, needsRepair: filesOk && anyRegistered && !pointsAtThisApp, browsers, hostDir: p.dir };
}

function frame(obj) {
  const body = Buffer.from(JSON.stringify(obj));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
}

/** Starts the host exactly the way a browser would and checks that it answers a ping. */
function defaultLaunch({ bat, origin: o }) {
  if (process.platform !== 'win32') throw new Error('Launching the host is only supported on Windows.');
  return spawn('cmd.exe', ['/d', '/s', '/c', `""${bat}" "${o}""`], { windowsHide: true, windowsVerbatimArguments: true, stdio: ['pipe', 'pipe', 'pipe'] });
}
function verify({ userData, launch = defaultLaunch, timeoutMs = 10000 }) {
  const p = paths(userData);
  return new Promise((resolve) => {
    let child; let done = false; let buf = Buffer.alloc(0); let err = '';
    const finish = (ok, detail) => { if (done) return; done = true; clearTimeout(timer); try { child.kill(); } catch { /* gone */ } resolve({ ok, detail }); };
    const timer = setTimeout(() => finish(false, `The helper did not answer within ${timeoutMs / 1000} seconds.${err ? ` ${err.trim().slice(0, 200)}` : ''}`), timeoutMs);
    try { child = launch({ bat: p.bat, origin: origin(), hostJs: p.hostJs }); } catch (e) { return finish(false, e.message); }
    child.on('error', (e) => finish(false, `The helper could not be started: ${e.message}`));
    child.stderr.on('data', (d) => { err += d; });
    child.stdout.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
        try {
          const r = JSON.parse(buf.subarray(4, 4 + buf.readUInt32LE(0)).toString());
          finish(r.ok === true && r.type === 'pong', r.ok ? 'The helper answered.' : `The helper refused: ${r.error}`);
        } catch { finish(false, 'The helper sent an unreadable reply.'); }
      }
    });
    child.on('close', (code) => finish(false, `The helper exited (code ${code}) before answering.${err ? ` ${err.trim().slice(0, 200)}` : ''}`));
    child.stdin.write(frame({ type: 'ping' }));
  });
}

async function findNode(run = (cmd, args) => new Promise((res) => execFile(cmd, args, { windowsHide: true }, (e, out) => res(e ? '' : out)))) {
  const out = await run('where', ['node']);
  return out.split(/\r?\n/).map((l) => l.trim()).find((l) => /node\.exe$/i.test(l)) || null;
}

/** Copy bundled extension folders somewhere permanent, so the browser keeps working after app updates. Works inside asar. */
async function copyDir(src, dest) {
  await fsp.mkdir(dest, { recursive: true });
  for (const e of await fsp.readdir(src, { withFileTypes: true })) {
    const s = path.join(src, e.name); const d = path.join(dest, e.name);
    if (e.isDirectory()) await copyDir(s, d); else await fsp.writeFile(d, await fsp.readFile(s));
  }
}
async function prepareExtensionFolders({ srcDir, destDir }) {
  await fsp.rm(destDir, { recursive: true, force: true });
  await copyDir(srcDir, destDir);
  return { chromium: path.join(destDir, 'chromium'), firefox: path.join(destDir, 'firefox') };
}

async function findBrowserExe(browserId, reg = defaultReg) {
  const b = BROWSERS.find((x) => x.id === browserId);
  if (!b) throw new Error('Unknown browser.');
  for (const root of ['HKCU', 'HKLM']) {
    try {
      const out = (await reg(['query', `${root}\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${b.exe}`, '/ve'])).stdout;
      const m = out.match(/REG_SZ\s+(.+?)\s*$/m);
      if (m) return m[1].replace(/^"|"$/g, '');
    } catch { /* try next */ }
  }
  return null;
}
async function openBrowserPage(browserId, { reg = defaultReg, start = spawn } = {}) {
  const b = BROWSERS.find((x) => x.id === browserId);
  if (!b) throw new Error('Unknown browser.');
  const exe = await findBrowserExe(browserId, reg);
  if (!exe) return { opened: false, page: b.page };
  start(exe, [b.page], { detached: true, stdio: 'ignore' }).unref();
  return { opened: true, page: b.page };
}

module.exports = { origins, writeHostFiles, BROWSERS, paths, batchFile, manifests, install, uninstall, status, verify, findNode, prepareExtensionFolders, findBrowserExe, openBrowserPage, frame, origin };
