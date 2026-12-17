'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { frame, validateSave } = require('../src/native-host/host');

const ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/';
const FFID = 'bookmarkmanager@local.invalid';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-host-'));
  const hostDir = path.join(root, 'native-host');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(hostDir); fs.mkdirSync(dataDir);
  fs.copyFileSync(path.join(__dirname, '../src/native-host/host.js'), path.join(hostDir, 'host.js'));
  fs.writeFileSync(path.join(hostDir, 'host-config.json'), JSON.stringify({ dataDir, allowedOrigins: [ORIGIN], allowedFirefoxIds: [FFID] }));
  return { hostDir, dataDir, inbox: path.join(dataDir, 'inbox') };
}

/** Runs the real host as the browser would: args, framed stdin, framed stdout. */
function run(env, args, chunks, { endStdin = true, waitMs = 1500 } = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(env.hostDir, 'host.js'), ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = []; let err = '';
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => {
      const buf = Buffer.concat(out); const replies = []; let off = 0;
      while (off + 4 <= buf.length) { const n = buf.readUInt32LE(off); replies.push(JSON.parse(buf.subarray(off + 4, off + 4 + n).toString())); off += 4 + n; }
      resolve({ replies, code, err, leftover: buf.length - off });
    });
    (async () => {
      for (const c of chunks) { p.stdin.write(c); await new Promise((r) => setTimeout(r, 15)); }
      if (endStdin) p.stdin.end();
      else setTimeout(() => p.kill(), waitMs);
    })();
  });
}
const msg = (o) => frame(o);

test('ping answers with a pong and says whether the app is running', async () => {
  const env = setup();
  let r = await run(env, [ORIGIN], [msg({ type: 'ping' })]);
  assert.deepEqual(r.replies, [{ ok: true, type: 'pong', hostVersion: 1, appRunning: false }]);
  assert.equal(r.leftover, 0, 'stdout holds only framed messages');
  fs.mkdirSync(path.join(env.dataDir, 'native'));
  fs.writeFileSync(path.join(env.dataDir, 'native', 'app-running.json'), JSON.stringify({ at: Date.now() }));
  r = await run(env, [ORIGIN], [msg({ type: 'ping' })]);
  assert.equal(r.replies[0].appRunning, true);
  fs.writeFileSync(path.join(env.dataDir, 'native', 'app-running.json'), JSON.stringify({ at: Date.now() - 120000 }));
  assert.equal((await run(env, [ORIGIN], [msg({ type: 'ping' })])).replies[0].appRunning, false);   // stale heartbeat
});

test('save queues a clean file in the inbox; nothing is left half-written', async () => {
  const env = setup();
  const r = await run(env, [ORIGIN], [msg({ type: 'save', url: 'https://example.com/a?b=1#c', title: '  Hello\u0000\nWorld  ', tags: ['Read', 'read', ' later ', '', 5] })]);
  assert.deepEqual(r.replies, [{ ok: true, queued: true, appRunning: false }]);
  const files = fs.readdirSync(env.inbox);
  assert.equal(files.length, 1);
  assert.match(files[0], /^save-\d+-[0-9a-f]{8}\.json$/);
  const saved = JSON.parse(fs.readFileSync(path.join(env.inbox, files[0]), 'utf8'));
  assert.equal(saved.url, 'https://example.com/a?b=1#c');
  assert.equal(saved.title, 'Hello  World');
  assert.deepEqual(saved.tags, ['Read', 'later']);
});

test('only plain web addresses are accepted', () => {
  for (const bad of ['javascript:alert(1)', 'file:///c:/x', 'chrome://settings', 'data:text/html,hi', 'ftp://x.example/', 'not a url', '', 'https://' + 'a'.repeat(9000) + '.example/']) {
    assert.equal(validateSave({ url: bad }).ok, false, bad.slice(0, 30));
  }
  assert.equal(validateSave({ url: 5 }).ok, false);
  assert.equal(validateSave({ url: 'https://a.example/', tags: 'x' }).error, 'bad-tags');
  const long = validateSave({ url: 'https://a.example/', title: 'x'.repeat(5000), tags: Array.from({ length: 50 }, (_, i) => String(i).padStart(3, '0') + 't'.repeat(100)) });
  assert.equal(long.item.title.length, 1000);
  assert.equal(long.item.tags.length, 20);
  assert.ok(long.item.tags.every((t) => t.length <= 40));
});

test('invalid saves are refused and write nothing', async () => {
  const env = setup();
  const r = await run(env, [ORIGIN], [msg({ type: 'save', url: 'javascript:alert(1)' }), msg({ type: 'save' }), msg({ type: 'nope' }), msg([1, 2]), msg('str')]);
  assert.deepEqual(r.replies.map((x) => x.error), ['bad-url', 'bad-url', 'unknown-type', 'bad-message', 'bad-message']);
  assert.equal(fs.existsSync(env.inbox) ? fs.readdirSync(env.inbox).length : 0, 0);
});

test('a caller that is not the one allowed extension is refused', async () => {
  const env = setup();
  for (const args of [[], ['chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba/'], ['https://evil.example/'], [ORIGIN.replace(/\/$/, '')]]) {
    const r = await run(env, args, [msg({ type: 'save', url: 'https://a.example/' })]);
    assert.deepEqual(r.replies, [{ ok: false, error: 'caller-not-allowed' }], JSON.stringify(args));
    assert.equal(r.code, 4);
  }
  assert.equal(fs.existsSync(env.inbox), false);
});

test('Firefox passes the manifest path and the add-on ID; the ID is what counts', async () => {
  const env = setup();
  assert.equal((await run(env, ['C:\\x\\manifest.json', FFID], [msg({ type: 'ping' })])).replies[0].ok, true);
  assert.equal((await run(env, ['C:\\x\\manifest.json', 'other@example.org'], [msg({ type: 'ping' })])).replies[0].error, 'caller-not-allowed');
});

test('messages split across reads, and several in one read, are framed correctly', async () => {
  const env = setup();
  const a = msg({ type: 'ping' }); const b = msg({ type: 'save', url: 'https://a.example/' });
  const all = Buffer.concat([a, b]);
  const r = await run(env, [ORIGIN], [all.subarray(0, 2), all.subarray(2, 9), all.subarray(9, a.length + 3), all.subarray(a.length + 3)]);
  assert.deepEqual(r.replies.map((x) => x.ok), [true, true]);
  assert.equal(r.replies[1].queued, true);
});

test('a message over the size limit is refused before it is read, and bad JSON does not kill the host', async () => {
  const env = setup();
  const huge = Buffer.alloc(4); huge.writeUInt32LE(10 * 1024 * 1024);
  const r = await run(env, [ORIGIN], [huge]);
  assert.deepEqual(r.replies, [{ ok: false, error: 'message-too-large' }]);
  assert.equal(r.code, 3);
  const junk = Buffer.from('{nope'); const head = Buffer.alloc(4); head.writeUInt32LE(junk.length);
  const r2 = await run(env, [ORIGIN], [Buffer.concat([head, junk]), msg({ type: 'ping' })]);
  assert.deepEqual(r2.replies.map((x) => x.ok), [false, true]);
});

test('the inbox cannot be flooded', async () => {
  const env = setup();
  fs.mkdirSync(env.inbox, { recursive: true });
  for (let i = 0; i < 500; i++) fs.writeFileSync(path.join(env.inbox, `save-${i}.json`), '{}');
  const r = await run(env, [ORIGIN], [msg({ type: 'save', url: 'https://a.example/' })]);
  assert.equal(r.replies[0].error, 'inbox-full');
  assert.equal(fs.readdirSync(env.inbox).length, 500);
});

test('rescan hints are coalesced instead of piling up', async () => {
  const env = setup();
  const r = await run(env, [ORIGIN], [msg({ type: 'syncHint' }), msg({ type: 'syncHint' }), msg({ type: 'syncHint' })]);
  assert.deepEqual(r.replies.map((x) => !!x.skipped), [false, true, true]);
  assert.deepEqual(fs.readdirSync(env.inbox), ['rescan.hint']);
  assert.ok(!('url' in JSON.parse(fs.readFileSync(path.join(env.inbox, 'rescan.hint'), 'utf8'))), 'hint carries no bookmark data');
});

test('a missing or broken config makes the host exit cleanly without output', async () => {
  const env = setup();
  fs.writeFileSync(path.join(env.hostDir, 'host-config.json'), '{"dataDir":"relative/path"}');
  const r = await run(env, [ORIGIN], [msg({ type: 'ping' })]);
  assert.equal(r.code, 2);
  assert.equal(r.replies.length, 0);
  assert.match(r.err, /Bad host-config/);
});

test('the host sources never open a network port or run other programs', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/native-host/host.js'), 'utf8');
  assert.doesNotMatch(src, /require\('node:(net|http|https|dgram|child_process|dns|tls)'\)|\beval\(|new Function\(/);
});
