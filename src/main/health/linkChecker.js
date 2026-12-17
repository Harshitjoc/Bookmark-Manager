'use strict';
const http = require('node:http');
const https = require('node:https');
const { makeLookup, assertAllowed } = require('./urlGuard');

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const TRANSIENT = new Set(['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNREFUSED', 'EPIPE', 'ENETUNREACH', 'EHOSTUNREACH']);
const HEAD_FALLBACK = new Set(['ECONNRESET', 'EPIPE']);
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

const DEFAULTS = {
  timeoutMs: 15000, maxRedirects: 5, retries: 2, retryDelaysMs: [800, 2500], maxSnippet: 16384,
  userAgent: 'Mozilla/5.0 (compatible; BookmarkManager/0.1; local link check)',
  allowPrivate: false, allowedHosts: new Set(), dnsLookup: undefined, sleep: sleepMs,
};

function request(urlObj, method, cfg, lookup) {
  return new Promise((resolve, reject) => {
    const mod = urlObj.protocol === 'https:' ? https : http;
    let timer;
    let finished = false;
    const done = (fn, v) => { if (finished) return; finished = true; clearTimeout(timer); fn(v); };
    const req = mod.request({
      protocol: urlObj.protocol,
      hostname: urlObj.hostname.replace(/^\[|\]$/g, ''),
      port: urlObj.port || undefined,
      path: urlObj.pathname + urlObj.search,
      method,
      lookup,
      agent: false,
      headers: { 'user-agent': cfg.userAgent, accept: '*/*', 'accept-encoding': 'identity' },
    }, (res) => {
      const status = res.statusCode;
      const wantBody = method === 'GET' && (status === 403 || status === 429 || status === 503);
      if (!wantBody) { res.destroy(); return done(resolve, { status, headers: res.headers, snippet: '' }); }
      const chunks = [];
      let size = 0;
      const finish = () => done(resolve, { status, headers: res.headers, snippet: Buffer.concat(chunks).toString('utf8', 0, cfg.maxSnippet) });
      res.on('data', (c) => { chunks.push(c); size += c.length; if (size >= cfg.maxSnippet) res.destroy(); });
      res.on('close', finish);
      res.on('error', finish);
    });
    req.on('error', (e) => done(reject, e));
    timer = setTimeout(() => {
      const e = new Error('Timed out');
      e.code = 'ETIMEDOUT';
      req.destroy(e);
      done(reject, e);
    }, cfg.timeoutMs);
    req.end();
  });
}

/** Follows redirects by hand so every hop is re-validated. */
async function fetchChain(startUrl, method, cfg, lookup) {
  const redirects = [];
  let current = new URL(startUrl);
  for (let hop = 0; ; hop++) {
    assertAllowed(current, cfg);
    const r = await request(current, method, cfg, lookup);
    if (REDIRECTS.has(r.status) && r.headers.location) {
      let next;
      try { next = new URL(r.headers.location, current); } catch { return { ...r, redirects, finalUrl: current.href, badRedirect: true }; }
      if (hop >= cfg.maxRedirects) return { ...r, redirects, finalUrl: current.href, tooManyRedirects: true };
      redirects.push({ status: r.status, from: current.href, to: next.href });
      current = next;
      continue;
    }
    return { status: r.status, headers: r.headers, snippet: r.snippet, redirects, finalUrl: current.href };
  }
}

function createChecker(options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  const lookup = makeLookup(cfg);

  async function attempt(url) {
    let r;
    try {
      r = await fetchChain(url, 'HEAD', cfg, lookup);
    } catch (e) {
      if (!HEAD_FALLBACK.has(e.code) && !/socket hang up/i.test(e.message)) throw e;
      return { ...(await fetchChain(url, 'GET', cfg, lookup)), method: 'GET' };
    }
    // Many servers mishandle HEAD; confirm any error with a real GET before judging the link.
    if (r.status >= 400) return { ...(await fetchChain(url, 'GET', cfg, lookup)), method: 'GET' };
    return { ...r, method: 'HEAD' };
  }

  /** Never throws. Returns { status, finalUrl, redirects, ... } or { error: { code, message } }. */
  async function check(url) {
    const t0 = Date.now();
    for (let n = 0; ; n++) {
      try {
        return { ...(await attempt(url)), ms: Date.now() - t0 };
      } catch (e) {
        const transient = TRANSIENT.has(e.code) || /socket hang up/i.test(e.message);
        if (transient && n < cfg.retries) { await cfg.sleep(cfg.retryDelaysMs[n] || 1000); continue; }
        return { error: { code: e.code || 'EUNKNOWN', message: e.message }, ms: Date.now() - t0 };
      }
    }
  }
  return { check };
}

module.exports = { createChecker };
