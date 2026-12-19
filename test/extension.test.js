'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { build, check } = require('../scripts/build-extension');
const { extensionIdFromPublicKey } = require('../scripts/make-extension-key');
const C = require('../src/main/nativehost/constants');

const root = path.join(__dirname, '..', 'extension');
const dist = (t, f) => fs.readFileSync(path.join(root, 'dist', t, f), 'utf8');
const manifest = (t) => JSON.parse(dist(t, 'manifest.json'));

test('the committed extension build is current', () => {
  assert.deepEqual(check(build()), []);
});

test('extension ID is derived from the embedded key, and matches what the host trusts', () => {
  const m = manifest('chromium');
  assert.equal(extensionIdFromPublicKey(Buffer.from(m.key, 'base64')), C.CHROMIUM_ID);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'key.json'), 'utf8')).id, C.CHROMIUM_ID);
  crypto.createPublicKey({ key: Buffer.from(m.key, 'base64'), format: 'der', type: 'spki' }); // a real public key
  assert.equal(manifest('firefox').browser_specific_settings.gecko.id, C.FIREFOX_ID);
  assert.equal(manifest('firefox').key, undefined);
});

test('permissions are minimal: no site access, no content scripts, no remote code, no exposure to web pages', () => {
  for (const t of ['chromium', 'firefox']) {
    const m = manifest(t);
    assert.equal(m.manifest_version, 3);
    assert.deepEqual([...m.permissions].sort(), ['activeTab', 'bookmarks', 'nativeMessaging']);
    for (const k of ['host_permissions', 'optional_host_permissions', 'content_scripts', 'web_accessible_resources', 'externally_connectable', 'content_security_policy', 'declarative_net_request', 'devtools_page', 'chrome_url_overrides', 'commands', 'omnibox']) {
      assert.equal(m[k], undefined, `${t} has no ${k}`);
    }
  }
  assert.equal(manifest('chromium').background.service_worker, 'background.js');
  assert.deepEqual(manifest('firefox').background.scripts, ['background.js']);
});

test('extension code has no inline scripts, eval, network access, or remote URLs', () => {
  for (const t of ['chromium', 'firefox']) {
    for (const f of ['background.js', 'popup.js', 'popup.html', 'popup.css']) {
      const s = dist(t, f);
      assert.doesNotMatch(s, /\beval\(|new Function\(|\.innerHTML|insertAdjacentHTML|document\.write|\bfetch\(|XMLHttpRequest|WebSocket|importScripts|https?:\/\//i, `${t}/${f}`);
    }
    assert.doesNotMatch(dist(t, 'popup.html'), /<script(?![^>]*\bsrc=)|\son[a-z]+=|\sstyle=/i);
  }
});

test('the host name used by the extension is the one the app registers', () => {
  for (const f of ['background.js', 'popup.js']) assert.match(dist('chromium', f), new RegExp(`'${C.HOST_NAME.replace(/\./g, '\\.')}'`));
});

// ---- Behavior, against a fake browser API ----------------------------------------------------
function fakeChrome({ reply, lastError } = {}) {
  const sent = []; const listeners = {};
  const ev = (n) => ({ addListener: (f) => { listeners[n] = f; } });
  const chrome = {
    runtime: {
      get lastError() { return lastError ? { message: lastError } : undefined; },
      sendNativeMessage: (host, msg, cb) => { sent.push({ host, msg }); cb(typeof reply === 'function' ? reply(msg) : reply); },
    },
    bookmarks: { onCreated: ev('onCreated'), onRemoved: ev('onRemoved'), onChanged: ev('onChanged'), onMoved: ev('onMoved'), onImportEnded: ev('onImportEnded') },
    tabs: { query: (q, cb) => cb([{ url: 'https://page.example/a?x=1', title: 'A page' }]) },
  };
  return { chrome, sent, listeners };
}

test('bookmark changes send one content-free hint after a short quiet period', () => {
  const { chrome, sent, listeners } = fakeChrome({ reply: { ok: true } });
  const timers = []; let cleared = 0;
  vm.runInNewContext(dist('chromium', 'background.js'), { chrome, setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimeout: () => { cleared++; } });
  assert.deepEqual(Object.keys(listeners).sort(), ['onChanged', 'onCreated', 'onImportEnded', 'onMoved', 'onRemoved']);
  listeners.onCreated({ id: '1', title: 'SECRET TITLE', url: 'https://secret.example/' });
  listeners.onChanged('1', { title: 'x' });
  listeners.onMoved('1', {});
  assert.equal(sent.length, 0);
  assert.equal(cleared, 2, 'each change restarts the wait');
  timers.at(-1).f();
  assert.equal(sent.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(sent[0])), { host: C.HOST_NAME, msg: { type: 'syncHint' } });
  assert.ok(!JSON.stringify(sent).includes('secret'));
});

function runPopup(fake, tabs) {
  const els = {};
  const el = () => ({ hidden: false, textContent: '', value: '', className: '', disabled: false, _l: {}, addEventListener(t, f) { this._l[t] = f; } });
  for (const id of ['status', 'page', 'title', 'url', 'tags', 'save', 'result']) els[id] = el();
  els.page.hidden = true;
  if (tabs) fake.chrome.tabs.query = (q, cb) => cb(tabs);
  vm.runInNewContext(dist('chromium', 'popup.js'), { chrome: fake.chrome, document: { getElementById: (id) => els[id] }, console });
  return els;
}
const tick = () => new Promise((r) => setTimeout(r, 20));

test('popup: connected, shows the page, saves it with tags', async () => {
  const fake = fakeChrome({ reply: (m) => (m.type === 'ping' ? { ok: true, type: 'pong', appRunning: true } : { ok: true, queued: true, appRunning: true }) });
  const els = runPopup(fake); await tick();
  assert.equal(els.status.textContent, 'Connected to Bookmark Manager.');
  assert.equal(els.page.hidden, false);
  assert.equal(els.title.textContent, 'A page');
  els.tags.value = ' read , later ,, ';
  await els.save._l.click(); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(fake.sent.at(-1).msg)), { type: 'save', url: 'https://page.example/a?x=1', title: 'A page', tags: ['read', 'later'], notes: '', favorite: false });
  assert.equal(els.result.textContent, 'Saved to your library.');
});

test('popup: says so when the app is closed, and when the host is not set up', async () => {
  let fake = fakeChrome({ reply: (m) => (m.type === 'ping' ? { ok: true, appRunning: false } : { ok: true, queued: true, appRunning: false }) });
  let els = runPopup(fake); await tick();
  assert.match(els.status.textContent, /not open/);
  await els.save._l.click(); await tick();
  assert.match(els.result.textContent, /appear when Bookmark Manager opens/);

  fake = fakeChrome({ lastError: 'Specified native messaging host not found.' });
  els = runPopup(fake); await tick();
  assert.match(els.status.textContent, /Not set up yet/);
  assert.equal(els.page.hidden, true);
  fake = fakeChrome({ lastError: 'Access to the specified native messaging host is forbidden.' });
  els = runPopup(fake); await tick();
  assert.match(els.status.textContent, /not allowed/);
});

test('popup: refuses non-web pages, and shows errors from the host without losing the button', async () => {
  const ok = { reply: { ok: true, type: 'pong', appRunning: true } };
  for (const url of ['chrome://settings', 'file:///c:/a.txt', 'about:blank', undefined]) {
    const els = runPopup(fakeChrome(ok), [{ url, title: 't' }]); await tick();
    assert.equal(els.page.hidden, true, String(url));
    assert.match(els.result.textContent, /Only web pages/);
  }
  const fake = fakeChrome({ reply: (m) => (m.type === 'ping' ? { ok: true, appRunning: true } : { ok: false, error: 'inbox-full' }) });
  const els = runPopup(fake); await tick();
  await els.save._l.click(); await tick();
  assert.match(els.result.textContent, /inbox-full/);
  assert.equal(els.result.className, 'result bad');
  assert.equal(els.save.disabled, false);
});
