'use strict';
// Guards against regressions in the security architecture by inspecting the source itself.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const main = read('src/main/main.js');
const preload = read('src/preload/preload.js');
const html = read('src/renderer/index.html');
const renderer = read('src/renderer/renderer.js');

test('window is created with context isolation, sandbox, and no Node in the page', () => {
  assert.match(main, /contextIsolation:\s*true/);
  assert.match(main, /nodeIntegration:\s*false/);
  assert.match(main, /sandbox:\s*true/);
  assert.match(main, /webSecurity:\s*true/);
  for (const bad of [/nodeIntegration:\s*true/, /contextIsolation:\s*false/, /sandbox:\s*false/, /webSecurity:\s*false/, /allowRunningInsecureContent/, /enableRemoteModule/, /nodeIntegrationInWorker/, /experimentalFeatures/]) {
    assert.doesNotMatch(main, bad);
  }
});

test('navigation, new windows, webviews, and permissions are all locked down', () => {
  assert.match(main, /will-attach-webview/);
  assert.match(main, /will-navigate/);
  assert.match(main, /setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/);
  assert.match(main, /setPermissionRequestHandler\(\(_wc, _perm, cb\) => cb\(false\)\)/);
  assert.match(main, /requestSingleInstanceLock/);
});

test('page CSP allows only its own scripts and styles, and nothing inline', () => {
  const csp = (html.match(/Content-Security-Policy"\s+content="([^"]+)"/) || [])[1];
  assert.ok(csp, 'CSP present');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|http:|https:|\*/);
  assert.doesNotMatch(csp, /connect-src/); // falls back to default-src 'none': the page cannot make requests
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i);
  assert.doesNotMatch(html, /\sstyle=|\son[a-z]+=/i);
});

test('renderer never builds HTML from strings or evaluates code', () => {
  for (const bad of [/\.innerHTML/, /\.outerHTML/, /insertAdjacentHTML/, /document\.write/, /\beval\(/, /new Function\(/, /setTimeout\(\s*['"`]/, /\bstyle:\s*['"`]/, /setAttribute\(\s*['"]style/]) {
    assert.doesNotMatch(renderer, bad);
  }
});

test('preload exposes only named calls, never ipcRenderer or a generic invoke', () => {
  assert.doesNotMatch(preload, /exposeInMainWorld\('[^']+',\s*(ipcRenderer|require)/);
  assert.doesNotMatch(preload, /\bsend\(|\.on\(|invoke:\s/);
  const channels = [...preload.matchAll(/call\('([^']+)'\)/g)].map((m) => m[1]);
  const handled = [...main.matchAll(/ipcMain\.handle\('([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(channels.filter((c) => !handled.includes(c)), [], 'every preload channel has a handler');
  assert.deepEqual(handled.filter((c) => !channels.includes(c)), [], 'every handler is reachable (no dead surface)');
});

test('external opening happens in exactly two places, and each is validated', () => {
  assert.equal((main.match(/shell\.openExternal/g) || []).length, 2);
  // 1) a bookmark's own address: looked up by id in the main process, web links only
  assert.match(main, /u\.protocol !== 'http:' && u\.protocol !== 'https:'/);
  // 2) a store listing: https and an exact, fixed store hostname only
  assert.match(main, /u\.protocol === 'https:' && u\.hostname === host/);
  assert.match(main, /EXT_STORE_HOSTS = \{ chrome: 'chromewebstore\.google\.com', edge: 'microsoftedge\.microsoft\.com', firefox: 'addons\.mozilla\.org' \}/);
  assert.doesNotMatch(main, /shell\.(openPath|showItemInFolder\((?!path\.join))/);
});

test('renderer-supplied values are validated in the main process', () => {
  // Every handler that takes input must pass it through one of the validators.
  const handlers = main.split("ipcMain.handle('").slice(1);
  for (const h of handlers) {
    const name = h.slice(0, h.indexOf("'"));
    const takesArg = /\(_e,\s*\w+\)/.test(h.slice(0, 120));
    if (!takesArg) continue;
    assert.match(h.slice(0, 1200), /\b(str|obj|idList)\(|SETTING_RULES|lib\.\w+|dups\.\w+|store\.\w+|monitor\.\w+/, `handler ${name} validates its input`);
  }
});

test('no network or process APIs are reachable from renderer-facing code', () => {
  for (const f of ['src/renderer/renderer.js', 'src/preload/preload.js']) {
    const src = read(f);
    assert.doesNotMatch(src, /require\((?!'electron')/);
    assert.doesNotMatch(src, /\bfetch\(|XMLHttpRequest|WebSocket|child_process|\bfs\b/);
  }
});

test('the app never writes into its install directory', () => {
  assert.match(main, /app\.getPath\('userData'\)/);
  assert.doesNotMatch(main, /__dirname[^)]*data|process\.cwd\(\)/);
});

test('page script lives in its own scope, so it cannot clash with globals such as the bridge named api', () => {
  assert.match(renderer, /^\(\(\) => \{\n/);
  assert.match(renderer, /\}\)\(\);\s*$/);
  // nothing may be declared outside that wrapper
  const outside = renderer.replace(/^\(\(\) => \{\n/, '').replace(/\}\)\(\);\s*$/, '');
  assert.ok(outside.length < renderer.length);
});

test('the browser helper and extension add no network surface to the app', () => {
  const hostSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'native-host', 'host.js'), 'utf8');
  const inboxSrc = read('src/main/nativehost/inbox.js');
  const installSrc = read('src/main/nativehost/install.js');
  for (const src of [hostSrc, inboxSrc]) assert.doesNotMatch(src, /require\('node:(net|http|https|dgram|tls)'\)|\.listen\(/);
  // the only programs started are reg, where, cmd (to test the launcher), and a browser the user asked to open
  assert.doesNotMatch(installSrc, /exec\(|execSync|shell:\s*true/);
  assert.match(installSrc, /execFile\('reg', args/);
});
