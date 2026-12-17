'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MAGIC } = require('../src/main/browsers/mozlz4');

function mozlz4Literal(buf) {
  const L = buf.length;
  const head = [Math.min(L, 15) << 4];
  let rest = L - 15;
  if (L >= 15) { while (rest >= 255) { head.push(255); rest -= 255; } head.push(rest); }
  const size = Buffer.alloc(4); size.writeUInt32LE(L);
  return Buffer.concat([MAGIC, size, Buffer.from(head), buf]);
}
const write = (p, c) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); };
const url = (name, u, guid, added = '13300000000000000') => ({ type: 'url', name, url: u, guid, id: guid, date_added: added });
const folder = (name, children = []) => ({ type: 'folder', name, children, id: name });
const chromeFile = (roots, extra = {}) => JSON.stringify({ checksum: 'x', version: 1, roots, ...extra });
function mkEnv() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-scan-'));
  return { tmp, env: { LOCALAPPDATA: path.join(tmp, 'Local'), APPDATA: path.join(tmp, 'Roaming') } };
}
module.exports = { mozlz4Literal, write, url, folder, chromeFile, mkEnv };
