'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const inst = require('../src/main/nativehost/install');
const C = require('../src/main/nativehost/constants');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bm-inst-'));
const HOST_SRC = path.join(__dirname, '../src/native-host/host.js');
function fakeReg() {
  const keys = new Map(); const calls = [];
  const reg = async (args) => {
    calls.push(args);
    if (args[0] === 'add') { keys.set(args[1], args[args.indexOf('/d') + 1]); return { stdout: '' }; }
    if (args[0] === 'delete') { if (!keys.delete(args[1])) throw new Error('not found'); return { stdout: '' }; }
    if (args[0] === 'query') { if (!keys.has(args[1])) throw new Error('not found'); return { stdout: `\r\n${args[1]}\r\n    (Default)    REG_SZ    ${keys.get(args[1])}\r\n` }; }
    throw new Error('unexpected');
  };
  return { reg, keys, calls };
}

test('constants follow Chrome\'s naming rules, and the extension ID is a valid one', () => {
  assert.match(C.HOST_NAME, /^[a-z0-9_]+(\.[a-z0-9_]+)*$/);
  assert.match(C.CHROMIUM_ID, /^[a-p]{32}$/);
  assert.match(C.FIREFOX_ID, /@/);
});

test('registers one host per browser at the documented current-user locations', async () => {
  const userData = tmp(); const { reg, keys } = fakeReg();
  const r = await inst.install({ userData, dataDir: path.join(userData, 'data'), appExe: 'C:\\Apps\\BM\\Bookmark Manager.exe', hostSource: HOST_SRC, reg });
  assert.deepEqual(r.registered.map((x) => [x.id, x.ok]), [['chrome', true], ['edge', true], ['brave', true], ['firefox', true]]);
  const n = C.HOST_NAME;
  assert.deepEqual([...keys.keys()].sort(), [
    `HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\${n}`,
    `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${n}`,
    `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${n}`,
    `HKCU\\Software\\Mozilla\\NativeMessagingHosts\\${n}`,
  ].sort());
  const p = inst.paths(userData);
  assert.equal(keys.get(`HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${n}`), p.manifest.chromium);
  assert.equal(keys.get(`HKCU\\Software\\Mozilla\\NativeMessagingHosts\\${n}`), p.manifest.firefox);
  assert.ok([...keys.keys()].every((k) => k.startsWith('HKCU\\')), 'nothing needs administrator rights');
});

test('manifests allow exactly one extension, with no wildcards', async () => {
  const userData = tmp(); const { reg } = fakeReg();
  const r = await inst.install({ userData, dataDir: '/d', appExe: 'C:\\a\\b.exe', hostSource: HOST_SRC, reg });
  const chromium = JSON.parse(fs.readFileSync(r.paths.manifest.chromium, 'utf8'));
  const firefox = JSON.parse(fs.readFileSync(r.paths.manifest.firefox, 'utf8'));
  assert.deepEqual(chromium.allowed_origins, [`chrome-extension://${C.CHROMIUM_ID}/`]);
  assert.deepEqual(firefox.allowed_extensions, [C.FIREFOX_ID]);
  for (const m of [chromium, firefox]) { assert.equal(m.type, 'stdio'); assert.equal(m.name, C.HOST_NAME); assert.equal(m.path, r.paths.bat); assert.ok(!JSON.stringify(m).includes('*')); }
  assert.equal(chromium.allowed_extensions, undefined);
  assert.equal(firefox.allowed_origins, undefined);
  const cfg = JSON.parse(fs.readFileSync(r.paths.config, 'utf8'));
  assert.deepEqual(cfg.allowedOrigins, [`chrome-extension://${C.CHROMIUM_ID}/`]);
});

test('launcher quotes paths with spaces, escapes %, and refuses quotes', () => {
  const out = inst.batchFile({ runtime: 'electron', exe: 'C:\\Users\\A B\\100%\\App.exe', hostJs: 'C:\\x y\\host.js' });
  assert.equal(out, '@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"C:\\Users\\A B\\100%%\\App.exe" "C:\\x y\\host.js" %*\r\nexit /b %ERRORLEVEL%\r\n');
  assert.ok(!inst.batchFile({ runtime: 'node', exe: 'C:\\n\\node.exe', hostJs: 'h.js' }).includes('ELECTRON_RUN_AS_NODE'));
  assert.throws(() => inst.batchFile({ runtime: 'electron', exe: 'C:\\a"b.exe', hostJs: 'h.js' }), /cannot be used/);
  assert.throws(() => inst.batchFile({ runtime: 'electron', exe: 'C:\\a\r\nb.exe', hostJs: 'h.js' }), /cannot be used/);
});

test('a registry failure for one browser does not stop the others, and is reported', async () => {
  const userData = tmp(); const { reg } = fakeReg();
  const flaky = async (a) => { if (a[1].includes('Brave')) throw Object.assign(new Error('x'), { stderr: 'Access is denied.' }); return reg(a); };
  const r = await inst.install({ userData, dataDir: '/d', appExe: 'C:\\a.exe', hostSource: HOST_SRC, reg: flaky });
  assert.deepEqual(r.registered.map((x) => x.ok), [true, true, false, true]);
  assert.match(r.registered[2].error, /Access is denied/);
});

test('status reports registration, and flags a stale launcher after the app moves', async () => {
  const userData = tmp(); const { reg } = fakeReg();
  const exe = 'C:\\Apps\\BM\\Bookmark Manager.exe';
  assert.equal((await inst.status({ userData, reg, appExe: exe })).installed, false);
  await inst.install({ userData, dataDir: '/d', appExe: exe, hostSource: HOST_SRC, reg });
  let s = await inst.status({ userData, reg, appExe: exe });
  assert.deepEqual([s.installed, s.needsRepair, s.browsers.every((b) => b.registered)], [true, false, true]);
  s = await inst.status({ userData, reg, appExe: 'D:\\Moved\\Bookmark Manager.exe' });
  assert.deepEqual([s.installed, s.needsRepair], [true, true]);
});

test('uninstall removes registrations and files, and tolerates a half-installed state', async () => {
  const userData = tmp(); const { reg, keys } = fakeReg();
  await inst.install({ userData, dataDir: '/d', appExe: 'C:\\a.exe', hostSource: HOST_SRC, reg });
  keys.delete([...keys.keys()][0]);                                  // one already gone
  await inst.uninstall({ userData, reg });
  assert.equal(keys.size, 0);
  assert.equal(fs.existsSync(inst.paths(userData).dir), false);
  await inst.uninstall({ userData, reg });                           // again: no error
});

// Launches the real installed host.js with plain node, the way the batch file would launch it.
const nodeLaunch = ({ hostJs, origin }) => spawn(process.execPath, [hostJs, origin], { stdio: ['pipe', 'pipe', 'pipe'] });

test('verify talks to the real installed host and sees a pong', async () => {
  const userData = tmp(); const { reg } = fakeReg();
  await inst.install({ userData, dataDir: path.join(userData, 'data'), appExe: 'C:\\a.exe', hostSource: HOST_SRC, reg });
  const r = await inst.verify({ userData, launch: nodeLaunch });
  assert.deepEqual([r.ok, r.detail], [true, 'The helper answered.']);
});

test('verify explains failures: refusal, a launcher that exits, and one that never answers', async () => {
  const userData = tmp(); const { reg } = fakeReg();
  await inst.install({ userData, dataDir: path.join(userData, 'data'), appExe: 'C:\\a.exe', hostSource: HOST_SRC, reg });
  const wrongOrigin = await inst.verify({ userData, launch: ({ hostJs }) => spawn(process.execPath, [hostJs, 'chrome-extension://zzzz/'], { stdio: 'pipe' }) });
  assert.match(wrongOrigin.detail, /refused: caller-not-allowed/);
  const exits = await inst.verify({ userData, launch: () => spawn(process.execPath, ['-e', 'process.stderr.write("boom"); process.exit(9)'], { stdio: 'pipe' }) });
  assert.match(exits.detail, /exited \(code 9\).*boom/);
  const silent = await inst.verify({ userData, timeoutMs: 300, launch: () => spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 5000)'], { stdio: 'pipe' }) });
  assert.match(silent.detail, /did not answer/);
  const cannot = await inst.verify({ userData, launch: () => { throw new Error('nope'); } });
  assert.equal(cannot.ok, false);
});

test('findNode reads the first node.exe from "where node"', async () => {
  assert.equal(await inst.findNode(async () => 'C:\\Program Files\\nodejs\\node.exe\r\nC:\\other\\node.exe\r\n'), 'C:\\Program Files\\nodejs\\node.exe');
  assert.equal(await inst.findNode(async () => ''), null);
});

test('extension folders are copied to a permanent place and replaced cleanly on update', async () => {
  const root = tmp(); const dest = path.join(root, 'extension');
  const src = path.join(__dirname, '../extension/dist');
  let f = await inst.prepareExtensionFolders({ srcDir: src, destDir: dest });
  assert.ok(fs.existsSync(path.join(f.chromium, 'manifest.json')));
  assert.ok(fs.existsSync(path.join(f.firefox, 'icons', '128.png')));
  fs.writeFileSync(path.join(f.chromium, 'stale.txt'), 'x');
  f = await inst.prepareExtensionFolders({ srcDir: src, destDir: dest });
  assert.equal(fs.existsSync(path.join(f.chromium, 'stale.txt')), false);
});

test('opening a browser page uses the browser found in the registry, and only known browsers', async () => {
  const reg = async (a) => { if (a[1].startsWith('HKLM') && a[1].endsWith('chrome.exe')) return { stdout: '    (Default)    REG_SZ    "C:\\Program Files\\Chrome\\chrome.exe"\r\n' }; throw new Error('nf'); };
  const started = [];
  const start = (exe, args, o) => { started.push([exe, args, o.detached]); return { unref() {} }; };
  assert.deepEqual(await inst.openBrowserPage('chrome', { reg, start }), { opened: true, page: 'chrome://extensions' });
  assert.deepEqual(started, [['C:\\Program Files\\Chrome\\chrome.exe', ['chrome://extensions'], true]]);
  assert.deepEqual(await inst.openBrowserPage('edge', { reg, start }), { opened: false, page: 'edge://extensions' });
  await assert.rejects(inst.openBrowserPage('evil', { reg, start }), /Unknown browser/);
});

test('store-assigned extension IDs are trusted too, but only well-formed ones', () => {
  const store = 'p'.repeat(32);
  const m = inst.manifests('C:\\h.bat', [C.CHROMIUM_ID, store]);
  assert.deepEqual(m.chromium.allowed_origins, [`chrome-extension://${C.CHROMIUM_ID}/`, `chrome-extension://${store}/`]);
  assert.ok(m.chromium.allowed_origins.every((o) => /^chrome-extension:\/\/[a-p]{32}\/$/.test(o)), 'no wildcards');
  assert.ok(C.CHROMIUM_IDS.includes(C.CHROMIUM_ID));
  assert.ok(C.CHROMIUM_IDS.every((id) => /^[a-p]{32}$/.test(id)));
});
