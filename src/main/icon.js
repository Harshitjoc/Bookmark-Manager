'use strict';
// Builds the tray icon at runtime (a small bookmark-ribbon PNG), so the app ships no binary assets.
const zlib = require('node:zlib');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function trayIconPng(size = 32, { fullBleed = false } = {}) {
  const accent = [10, 107, 134, 255];
  const white = [255, 255, 255, 255];
  const clear = [0, 0, 0, 0];
  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = [0]; // filter type: none
    for (let x = 0; x < size; x++) {
      const m = fullBleed ? 0 : Math.round(size * 0.09);
      const inSquare = x >= m && x < size - m && y >= m && y < size - m;
      const inRibbon = x >= size * 0.34 && x < size * 0.66 && y >= size * 0.2 && y < size * 0.8;
      const notch = y > size * 0.58 && Math.abs(x + 0.5 - size / 2) < (y - size * 0.58) * 0.9;
      row.push(...(!inSquare ? clear : inRibbon && !notch ? white : accent));
    }
    rows.push(Buffer.from(row));
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0)),
  ]);
}

module.exports = { trayIconPng, crc32 };
