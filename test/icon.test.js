'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { trayIconPng, crc32 } = require('../src/main/icon');

test('tray icon is a valid PNG: signature, chunk CRCs, size, and pixel data', () => {
  for (const size of [16, 32]) {
    const png = trayIconPng(size);
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    let off = 8; const types = []; let idat;
    while (off < png.length) {
      const len = png.readUInt32BE(off);
      const type = png.toString('ascii', off + 4, off + 8);
      const body = png.subarray(off + 4, off + 8 + len);
      assert.equal(png.readUInt32BE(off + 8 + len), crc32(body), `${type} CRC`);
      if (type === 'IHDR') { assert.equal(png.readUInt32BE(off + 8), size); assert.equal(png.readUInt32BE(off + 12), size); }
      if (type === 'IDAT') idat = png.subarray(off + 8, off + 8 + len);
      types.push(type); off += 12 + len;
    }
    assert.deepEqual(types, ['IHDR', 'IDAT', 'IEND']);
    const raw = zlib.inflateSync(idat);
    assert.equal(raw.length, size * (1 + size * 4));
    const px = (x, y) => [...raw.subarray(y * (1 + size * 4) + 1 + x * 4).subarray(0, 4)];
    assert.deepEqual(px(0, 0), [0, 0, 0, 0]);                    // transparent corner
    assert.deepEqual(px(size >> 1, size >> 1).slice(3), [255]);  // opaque centre
  }
});
