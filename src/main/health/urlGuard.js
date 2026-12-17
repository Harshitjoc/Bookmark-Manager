'use strict';
// Network-safety rules for link checking (SSRF protection).
const net = require('node:net');
const dns = require('node:dns');

const V4_BLOCKS = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
const v4int = (ip) => { const p = ip.split('.').map(Number); return p[0] * 16777216 + p[1] * 65536 + p[2] * 256 + p[3]; };
function inV4(ip, [base, bits]) {
  const shift = 2 ** (32 - bits);
  return Math.floor(v4int(ip) / shift) === Math.floor(v4int(base) / shift);
}

function v6bytes(input) {
  let ip = input.split('%')[0];
  const m = ip.match(/^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) ip = `${m[1]}${((+m[2] << 8) | +m[3]).toString(16)}:${((+m[4] << 8) | +m[5]).toString(16)}`;
  const parts = ip.split('::');
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(':') : [];
  const tail = parts.length === 2 ? (parts[1] ? parts[1].split(':') : []) : null;
  const groups = tail === null ? head : [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
  if (groups.length !== 8) return null;
  const out = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    const n = parseInt(g, 16);
    out.push(n >> 8, n & 255);
  }
  return out;
}

/** True for any address that is not a normal public internet address. Unknown input fails closed. */
function isBlockedIp(ip) {
  const fam = net.isIP(ip);
  if (fam === 4) return V4_BLOCKS.some((b) => inV4(ip, b));
  if (fam !== 6) return true;
  const b = v6bytes(ip);
  if (!b) return true;
  const zeros = (n) => b.slice(0, n).every((x) => x === 0);
  if (zeros(15) && b[15] <= 1) return true; // :: and ::1
  if (zeros(10) && b[10] === 0xff && b[11] === 0xff) return isBlockedIp(b.slice(12).join('.')); // IPv4-mapped
  if (zeros(12)) return isBlockedIp(b.slice(12).join('.')); // IPv4-compatible
  if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b.slice(4, 12).every((x) => x === 0)) return isBlockedIp(b.slice(12).join('.')); // NAT64
  if ((b[0] & 0xfe) === 0xfc) return true; // unique local fc00::/7
  if (b[0] === 0xfe && (b[1] & 0xc0) >= 0x80) return true; // link-local and site-local
  if (b[0] === 0xff) return true; // multicast
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true; // documentation
  if (b[0] === 0x20 && b[1] === 0x02) return isBlockedIp(b.slice(2, 6).join('.')); // 6to4
  return false;
}

const PRIVATE_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.intranet', '.corp', '.private'];

/** Reason a host name is refused before any DNS lookup, or null. */
function hostBlockReason(host) {
  const h = String(host).toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (net.isIP(h)) return isBlockedIp(h) ? 'private or local address' : null;
  if (h === 'localhost' || PRIVATE_SUFFIXES.some((s) => h.endsWith(s))) return 'local network name';
  if (!h.includes('.')) return 'single-word name (usually a local network)';
  return null;
}

function blocked(why) {
  const e = new Error(`Blocked: ${why}`);
  e.code = 'EBLOCKED';
  return e;
}

/**
 * DNS lookup used for the actual connection. The address we validate is the address we connect to,
 * so a name that changes its answer between check and connect (DNS rebinding) cannot slip through.
 */
function makeLookup(opts = {}) {
  const allowed = opts.allowedHosts || new Set();
  const resolve = opts.dnsLookup || dns.lookup;
  return function safeLookup(hostname, options, cb) {
    if (typeof options === 'function') { cb = options; options = {}; }
    const host = String(hostname).toLowerCase().replace(/\.$/, '');
    const permit = !!opts.allowPrivate || allowed.has(host);
    if (!permit) {
      const why = hostBlockReason(host);
      if (why) return process.nextTick(cb, blocked(why));
    }
    resolve(host, { all: true, verbatim: true }, (err, addrs) => {
      if (err) return cb(err);
      if (!addrs || !addrs.length) { const e = new Error('No addresses'); e.code = 'ENOTFOUND'; return cb(e); }
      if (!permit && addrs.some((a) => isBlockedIp(a.address))) return cb(blocked('resolves to a private or local address'));
      if (options && options.all) return cb(null, addrs);
      return cb(null, addrs[0].address, addrs[0].family);
    });
  };
}

/** Pre-flight check for a URL (covers IP-literal hosts, which skip DNS). Throws a coded error. */
function assertAllowed(urlObj, opts = {}) {
  if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
    const e = new Error('Only http and https links can be checked');
    e.code = 'EUNSUPPORTED';
    throw e;
  }
  const host = urlObj.hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  const permit = !!opts.allowPrivate || (opts.allowedHosts && opts.allowedHosts.has(host));
  if (!permit) {
    const why = hostBlockReason(host);
    if (why) throw blocked(why);
  }
}

module.exports = { isBlockedIp, hostBlockReason, makeLookup, assertAllowed };
