'use strict';
// Minimal LZ4 block decoder + Firefox "mozlz4" (.jsonlz4) reader. No dependencies.
const MAGIC = Buffer.from('mozLz40\0', 'latin1');

function lz4BlockDecode(src, start, outSize) {
  const out = Buffer.alloc(outSize);
  let i = start;
  let o = 0;
  const readLen = (base) => {
    let n = base;
    if (base === 15) {
      let b;
      do {
        if (i >= src.length) throw new Error('truncated length');
        b = src[i++];
        n += b;
      } while (b === 255);
    }
    return n;
  };
  while (i < src.length) {
    const token = src[i++];
    const lit = readLen(token >> 4);
    if (i + lit > src.length || o + lit > outSize) throw new Error('literal overrun');
    src.copy(out, o, i, i + lit);
    i += lit;
    o += lit;
    if (i >= src.length) break;
    if (i + 2 > src.length) throw new Error('truncated offset');
    const offset = src[i] | (src[i + 1] << 8);
    i += 2;
    if (offset === 0 || offset > o) throw new Error('bad match offset');
    const len = readLen(token & 15) + 4;
    if (o + len > outSize) throw new Error('match overrun');
    for (let k = 0; k < len; k++) {
      out[o] = out[o - offset];
      o++;
    }
  }
  if (o !== outSize) throw new Error('size mismatch');
  return out;
}

function readMozLz4(buf) {
  if (buf.length < 12 || !buf.subarray(0, 8).equals(MAGIC)) throw new Error('not a mozlz4 file');
  return lz4BlockDecode(buf, 12, buf.readUInt32LE(8));
}

module.exports = { lz4BlockDecode, readMozLz4, MAGIC };
