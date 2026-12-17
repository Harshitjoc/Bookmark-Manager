'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { isBlockedIp, hostBlockReason, makeLookup } = require('../src/main/health/urlGuard');
const { createChecker } = require('../src/main/health/linkChecker');
const { classify, applyObservation, recheckAfterHours } = require('../src/main/health/classify');

test('isBlockedIp: private, local, reserved, and mapped addresses are blocked; public ones are not', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1', '2002:7f00:1::1', '2001:db8::1', 'garbage']) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '172.15.255.255', '93.184.216.34', '2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8']) {
    assert.equal(isBlockedIp(ip), false, ip);
  }
});

test('hostBlockReason: local names and single-word hosts are refused', () => {
  for (const h of ['localhost', 'app.localhost', 'printer.local', 'wiki', 'nas.lan', 'x.internal', '127.0.0.1', '[::1]']) assert.ok(hostBlockReason(h), h);
  for (const h of ['example.com', 'www.example.co.uk', '8.8.8.8']) assert.equal(hostBlockReason(h), null, h);
});

test('safe lookup: rejects rebinding to private addresses, even mixed with public ones', async () => {
  const run = (answers, opts = {}) => new Promise((resolve) => makeLookup({ dnsLookup: (h, o, cb) => cb(null, answers), ...opts })('site.example', {}, (err, addr) => resolve({ err, addr })));
  assert.equal((await run([{ address: '127.0.0.1', family: 4 }])).err.code, 'EBLOCKED');
  assert.equal((await run([{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.1', family: 4 }])).err.code, 'EBLOCKED');
  assert.equal((await run([{ address: '93.184.216.34', family: 4 }])).addr, '93.184.216.34');
  assert.equal((await run([{ address: '127.0.0.1', family: 4 }], { allowedHosts: new Set(['site.example']) })).addr, '127.0.0.1');
  const all = await new Promise((r) => makeLookup({ dnsLookup: (h, o, cb) => cb(null, [{ address: '8.8.8.8', family: 4 }]) })('a.example', { all: true }, (e, a) => r(a)));
  assert.deepEqual(all, [{ address: '8.8.8.8', family: 4 }]);
});

// ---- Real HTTP behavior against a local server ------------------------------------

function startServer() {
  const server = http.createServer((req, res) => {
    const u = req.url;
    const send = (code, headers = {}, body = '') => { res.writeHead(code, headers); res.end(req.method === 'HEAD' ? undefined : body); };
    if (u === '/ok') return send(200, {}, 'hi');
    if (u === '/head405') return req.method === 'HEAD' ? send(405) : send(200, {}, 'hi');
    if (u === '/head-reset') { if (req.method === 'HEAD') return req.socket.destroy(); return send(200, {}, 'hi'); }
    if (u === '/404') return send(404);
    if (u === '/410') return send(410);
    if (u === '/500') return send(500);
    if (u === '/401') return send(401);
    if (u === '/429') return send(429, { 'retry-after': '7' });
    if (u === '/forbidden') return send(403, {}, 'Forbidden');
    if (u === '/challenge') return send(403, { 'content-type': 'text/html' }, '<title>Just a moment...</title>');
    if (u === '/r301') return send(301, { location: '/ok' });
    if (u === '/r302') return send(302, { location: '/ok' });
    if (u === '/go') return send(302, { location: '/login?next=/x' });
    if (u.startsWith('/login')) return send(200, {}, 'sign in');
    if (u === '/loop') return send(302, { location: '/loop' });
    if (u === '/chain') return send(301, { location: '/r302' });
    if (u === '/to-private') return send(302, { location: `http://127.0.0.2:${server.address().port}/ok` });
    if (u === '/reset') return req.socket.destroy();
    if (u === '/slow') return; // never answers
    send(404);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, base: `http://127.0.0.1:${server.address().port}` })));
}
const fast = { allowPrivate: true, retries: 0, timeoutMs: 400, sleep: async () => {} };

test('checker + classifier against real responses', async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const c = createChecker(fast);
  const run = async (p) => { const r = await c.check(base + p); return { r, o: classify(r, base + p) }; };

  assert.equal((await run('/ok')).o.status, 'working');
  const m = await run('/head405');
  assert.equal(m.o.status, 'working'); assert.equal(m.r.method, 'GET');                      // HEAD refused, GET confirms
  assert.equal((await run('/head-reset')).o.status, 'working');                              // HEAD reset, GET confirms
  const b = (await run('/404')).o; assert.deepEqual([b.status, b.hard], ['broken', 'not-found']);
  assert.equal((await run('/410')).o.hard, 'gone');
  assert.equal((await run('/500')).o.status, 'temporarily-unavailable');
  assert.equal((await run('/401')).o.status, 'authentication-required');
  assert.equal((await run('/forbidden')).o.status, 'access-restricted');
  assert.equal((await run('/challenge')).o.status, 'verification-required');
  const t429 = (await run('/429')).o; assert.deepEqual([t429.status, t429.retryAfterSec], ['temporarily-unavailable', 7]);
  const r301 = (await run('/r301')).o; assert.deepEqual([r301.status, r301.redirectKind], ['redirected', 'permanent']);
  assert.equal((await run('/r302')).o.redirectKind, 'temporary');
  assert.equal((await run('/chain')).o.redirectKind, 'temporary');                           // mixed chain is not "permanent"
  assert.equal((await run('/go')).o.status, 'authentication-required');
  assert.equal((await run('/loop')).o.status, 'unknown');
  assert.equal((await run('/reset')).o.status, 'temporarily-unavailable');
  assert.equal((await run('/slow')).o.reason, 'The site did not answer in time.');
});

test('retries transient failures before giving up', async (t) => {
  let hits = 0;
  const server = http.createServer((req, res) => { hits++; if (hits < 3) return req.socket.destroy(); res.writeHead(200); res.end('ok'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const c = createChecker({ ...fast, retries: 2 });
  const r = await c.check(`http://127.0.0.1:${server.address().port}/`);
  assert.equal(classify(r, 'x').status, 'working');
});

test('SSRF: private targets are refused by default, before any connection is made', async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  let touched = false;
  server.on('request', () => { touched = true; });
  const c = createChecker({ retries: 0, sleep: async () => {} });
  const urls = [`${base}/ok`, base.replace('127.0.0.1', 'localhost') + '/ok', 'http://[::1]:1/', 'http://intranet/', 'http://10.0.0.5/', 'http://2130706433/ok', 'http://169.254.169.254/latest/meta-data/'];
  for (const u of urls) {
    const o = classify(await c.check(u), u);
    assert.equal(o.status, 'unknown', u);
    assert.match(o.reason, /private or local/, u);
  }
  assert.equal(touched, false);
  const ftp = classify(await c.check('ftp://example.com/x'), 'ftp://example.com/x');
  assert.match(ftp.reason, /only web links/);
  const js = classify(await c.check('javascript:alert(1)'), 'javascript:alert(1)');
  assert.match(js.reason, /only web links/);
});

test('SSRF: a redirect to a private address is refused even when the first host was allowed', async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const c = createChecker({ ...fast, allowPrivate: false, allowedHosts: new Set(['127.0.0.1']) });
  assert.equal(classify(await c.check(base + '/ok'), 'x').status, 'working');               // allow-listed host works
  const o = classify(await c.check(base + '/to-private'), 'x');
  assert.equal(o.status, 'unknown');
  assert.match(o.reason, /private or local/);
});

test('unknown host is a DNS failure (hard signal)', async () => {
  const c = createChecker({ ...fast, dnsLookup: (h, o, cb) => { const e = new Error('nx'); e.code = 'ENOTFOUND'; cb(e); } });
  const o = classify(await c.check('http://gone.example.com/'), 'http://gone.example.com/');
  assert.deepEqual([o.status, o.hard], ['domain-unavailable', 'dns-failure']);
});

// ---- Combining results over time ------------------------------------------------

const H = (h) => new Date(Date.UTC(2026, 11, 1) + h * 3600000).toISOString();
const obs404 = classify({ status: 404, redirects: [], finalUrl: 'u' }, 'u');

test('a single 404 is not called broken; it needs confirmation after the gap', () => {
  let rec = applyObservation(null, 'u', obs404, H(0));
  assert.equal(rec.status, 'temporarily-unavailable');
  assert.match(rec.reason, /not marked broken yet/);
  rec = applyObservation(rec, 'u', obs404, H(3));           // too soon
  assert.equal(rec.status, 'temporarily-unavailable');
  assert.equal(rec.strikes, 1);
  rec = applyObservation(rec, 'u', obs404, H(13));          // confirmed
  assert.equal(rec.status, 'broken');
  assert.equal(rec.strikes, 2);
  rec = applyObservation(rec, 'u', obs404, H(40));          // stays broken
  assert.equal(rec.status, 'broken');
});

test('recovery clears strikes; 410 is immediate; DNS failures also need confirmation', () => {
  let rec = applyObservation(null, 'u', obs404, H(0));
  rec = applyObservation(rec, 'u', classify({ status: 200, redirects: [], finalUrl: 'u' }, 'u'), H(5));
  assert.equal(rec.status, 'working'); assert.equal(rec.strikes, 0);
  rec = applyObservation(rec, 'u', obs404, H(30));
  assert.equal(rec.status, 'temporarily-unavailable');       // strikes restarted
  assert.equal(applyObservation(null, 'u', classify({ status: 410, redirects: [], finalUrl: 'u' }, 'u'), H(0)).status, 'broken');
  const dnsObs = classify({ error: { code: 'ENOTFOUND' } }, 'u');
  let d = applyObservation(null, 'u', dnsObs, H(0));
  assert.equal(d.status, 'temporarily-unavailable');
  d = applyObservation(d, 'u', dnsObs, H(24));
  assert.equal(d.status, 'domain-unavailable');
});

test('soft failures stay temporary, and say how long they have lasted', () => {
  const o = classify({ status: 503, redirects: [], finalUrl: 'u', snippet: '' }, 'u');
  let rec = null;
  for (let i = 0; i < 4; i++) rec = applyObservation(rec, 'u', o, H(i * 24));
  assert.equal(rec.status, 'temporarily-unavailable');
  assert.match(rec.reason, /4 checks in a row/);
});

test('a changed URL starts fresh, history is capped, and uncertain links are rechecked sooner', () => {
  let rec = applyObservation(null, 'old', obs404, H(0));
  rec = applyObservation(rec, 'new', classify({ status: 200, redirects: [], finalUrl: 'new' }, 'new'), H(1));
  assert.equal(rec.history.length, 1);
  for (let i = 0; i < 20; i++) rec = applyObservation(rec, 'new', classify({ status: 200, redirects: [], finalUrl: 'new' }, 'new'), H(2 + i));
  assert.equal(rec.history.length, 10);
  const unsure = applyObservation(null, 'u', obs404, H(0));
  assert.equal(recheckAfterHours(unsure, 168), 12);
  assert.equal(recheckAfterHours(rec, 168), 168);
});
