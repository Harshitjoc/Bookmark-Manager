'use strict';
// The whole path, with the real host process: extension message -> host -> inbox -> app -> library.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/main/storage/store');
const inst = require('../src/main/nativehost/install');
const { processInbox, startHeartbeat } = require('../src/main/nativehost/inbox');
const lib = require('../src/main/library');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const noReg = async () => ({ stdout: '' });

/** Behaves like a browser: starts the installed host.js with the registered origin and exchanges framed messages. */
function talk(userData, messages, origin = inst.origin()) {
  return new Promise((resolve) => {
    const p = inst.paths(userData);
    const child = spawn(process.execPath, [p.hostJs, origin], { stdio: 'pipe' });
    let buf = Buffer.alloc(0);
    child.stdout.on('data', (d) => { buf = Buffer.concat([buf, d]); });
    child.on('close', () => {
      const out = []; let off = 0;
      while (off + 4 <= buf.length) { const n = buf.readUInt32LE(off); out.push(JSON.parse(buf.subarray(off + 4, off + 4 + n))); off += 4 + n; }
      resolve(out);
    });
    for (const m of messages) child.stdin.write(inst.frame(m));
    child.stdin.end();
  });
}

test('save from the browser reaches the library, with the app open or closed', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-e2e-'));
  const store = new Store(path.join(userData, 'data')); await store.init();
  await inst.install({ userData, dataDir: store.dataDir, appExe: 'C:\\x.exe', hostSource: path.join(__dirname, '../src/native-host/host.js'), reg: noReg });

  // App closed: the host says so, and the page waits in the inbox.
  let [pong] = await talk(userData, [{ type: 'ping' }]);
  assert.equal(pong.appRunning, false);
  const [saved] = await talk(userData, [{ type: 'save', url: 'https://example.com/article?id=7', title: 'An article', tags: ['read'] }]);
  assert.deepEqual([saved.ok, saved.queued, saved.appRunning], [true, true, false]);
  assert.equal(lib.queryBookmarks(store.getBookmarks(), {}).total, 0);

  // App opens: it collects what was waiting.
  const hb = startHeartbeat(store.nativeDir, 1000);
  [pong] = await talk(userData, [{ type: 'ping' }]);
  assert.equal(pong.appRunning, true);
  const r = await processInbox({ dir: store.inboxDir, store });
  assert.equal(r.added, 1);
  const found = lib.queryBookmarks(store.getBookmarks(), { text: 'article', browser: 'saved' });
  assert.equal(found.total, 1);
  assert.deepEqual([found.items[0].browserName, found.items[0].tags, found.items[0].url], ['Saved with the extension', ['read'], 'https://example.com/article?id=7']);
  assert.deepEqual(fs.readdirSync(store.inboxDir), []);

  // While the app is open the host reports it, and a second save of the same page does not duplicate it.
  const [again] = await talk(userData, [{ type: 'save', url: 'https://example.com/article?id=7', tags: ['later'] }]);
  assert.equal(again.appRunning, true);
  await processInbox({ dir: store.inboxDir, store });
  const b = store.getBookmarks().bookmarks.filter((x) => x.browser === 'saved');
  assert.equal(b.length, 1);
  assert.deepEqual(b[0].tags, ['read', 'later']);
  hb.stop();
});

test('a bookmark-change hint reaches the app as a rescan request, without any bookmark data', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-e2e-'));
  const store = new Store(path.join(userData, 'data')); await store.init();
  await inst.install({ userData, dataDir: store.dataDir, appExe: 'C:\\x.exe', hostSource: path.join(__dirname, '../src/native-host/host.js'), reg: noReg });
  await talk(userData, [{ type: 'syncHint', title: 'SECRET', url: 'https://secret.example/' }]);
  assert.ok(!fs.readFileSync(path.join(store.inboxDir, 'rescan.hint'), 'utf8').includes('secret'));
  let rescans = 0;
  await processInbox({ dir: store.inboxDir, store, onRescan: () => rescans++ });
  assert.equal(rescans, 1);
  assert.equal(store.getBookmarks().bookmarks.length, 0);
});

test('a different extension or program cannot use the host to write into the library', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-e2e-'));
  const store = new Store(path.join(userData, 'data')); await store.init();
  await inst.install({ userData, dataDir: store.dataDir, appExe: 'C:\\x.exe', hostSource: path.join(__dirname, '../src/native-host/host.js'), reg: noReg });
  const [r] = await talk(userData, [{ type: 'save', url: 'https://evil.example/' }], 'chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba/');
  assert.equal(r.error, 'caller-not-allowed');
  assert.deepEqual(fs.readdirSync(store.inboxDir), []);
});

test('junk dropped straight into the inbox folder is rejected by the app too', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-e2e-'));
  const store = new Store(path.join(userData, 'data')); await store.init();
  fs.writeFileSync(path.join(store.inboxDir, 'save-1-aa.json'), JSON.stringify({ type: 'save', url: 'file:///c:/windows/system32/config/sam' }));
  fs.writeFileSync(path.join(store.inboxDir, 'save-2-bb.json'), JSON.stringify({ type: 'save', url: 'javascript:alert(1)' }));
  const r = await processInbox({ dir: store.inboxDir, store });
  assert.equal(r.added, 0);
  assert.equal(store.getBookmarks().bookmarks.length, 0);
  assert.deepEqual(fs.readdirSync(store.inboxDir), []);
});
