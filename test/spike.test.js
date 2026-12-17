'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { lz4BlockDecode, readMozLz4, MAGIC } = require('../spike/lz4');
const { run, parseIni } = require('../spike/discover');

function mozlz4Literal(buf) {
  const parts = [];
  const L = buf.length;
  const head = [Math.min(L, 15) << 4];
  let rest = L - 15;
  if (L >= 15) { while (rest >= 255) { head.push(255); rest -= 255; } head.push(rest); }
  const size = Buffer.alloc(4); size.writeUInt32LE(L);
  parts.push(MAGIC, size, Buffer.from(head), buf);
  return Buffer.concat(parts);
}

test('lz4 decodes a match sequence', () => {
  const block = Buffer.from([0x32, 0x61, 0x62, 0x63, 0x03, 0x00]);
  assert.equal(lz4BlockDecode(block, 0, 9).toString(), 'abcabcabc');
});

test('lz4 rejects bad offsets and wrong sizes', () => {
  assert.throws(() => lz4BlockDecode(Buffer.from([0x12, 0x61, 0x09, 0x00]), 0, 20));
  assert.throws(() => lz4BlockDecode(Buffer.from([0x30, 0x61, 0x62, 0x63]), 0, 10));
});

test('mozlz4 round-trip incl. long literal run', () => {
  const text = Buffer.from(JSON.stringify({ x: 'y'.repeat(400) }));
  assert.equal(readMozLz4(mozlz4Literal(text)).toString(), text.toString());
  assert.throws(() => readMozLz4(Buffer.from('nonsense nonsense')));
});

test('ini parser reads profiles', () => {
  const ini = parseIni('[Profile0]\nName=default\nIsRelative=1\nPath=Profiles/a.default\nDefault=1\n');
  assert.equal(ini.Profile0.Path, 'Profiles/a.default');
});

test('discovery finds Chrome dual storage, Firefox backup, and records no URLs', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-fix-'));
  const local = path.join(tmp, 'Local'); const roam = path.join(tmp, 'Roaming');
  const chrome = path.join(local, 'Google/Chrome/User Data');
  fs.mkdirSync(path.join(chrome, 'Default'), { recursive: true });
  fs.mkdirSync(path.join(chrome, 'Profile 1'), { recursive: true });
  fs.writeFileSync(path.join(chrome, 'Local State'), JSON.stringify({ profile: { info_cache: {
    Default: { name: 'Person 1', user_name: 'secret@example.com' }, 'Profile 1': { name: 'Work' } } } }));
  const tree = (n) => ({ type: 'folder', children: Array.from({ length: n }, () => ({ type: 'url', url: 'https://private.example/x' })) });
  fs.writeFileSync(path.join(chrome, 'Default/Bookmarks'), JSON.stringify({ checksum: 'a', roots: { bookmark_bar: tree(2), other: tree(0) }, version: 1 }));
  fs.writeFileSync(path.join(chrome, 'Default/AccountBookmarks'), JSON.stringify({ checksum: 'b', roots: { bookmark_bar: tree(3) } }));

  const prof = path.join(roam, 'Mozilla/Firefox/Profiles/abc.default');
  fs.mkdirSync(path.join(prof, 'bookmarkbackups'), { recursive: true });
  fs.writeFileSync(path.join(roam, 'Mozilla/Firefox/profiles.ini'), '[Profile0]\nName=default\nIsRelative=1\nPath=Profiles/abc.default\nDefault=1\n');
  fs.writeFileSync(path.join(prof, 'places.sqlite'), 'x');
  const moz = { type: 'text/x-moz-place-container', children: [{ type: 'text/x-moz-place', uri: 'https://private.example/ff' }, { type: 'text/x-moz-place', uri: 'https://private.example/ff2' }] };
  fs.writeFileSync(path.join(prof, 'bookmarkbackups/bookmarks-2026-12-12_2_h.jsonlz4'), mozlz4Literal(Buffer.from(JSON.stringify(moz))));

  const r = await run({ LOCALAPPDATA: local, APPDATA: roam, USERNAME: 'nobody-here' });
  const c = r.chromium.find((b) => b.id === 'chrome');
  assert.equal(c.profiles.length, 2);
  const d = c.profiles.find((p) => p.dir === 'Default');
  assert.equal(d.signedIn, true);
  assert.equal(d.files.Bookmarks.roots.bookmark_bar.urls, 2);
  assert.equal(d.files.AccountBookmarks.roots.bookmark_bar.urls, 3);
  assert.equal(c.profiles.find((p) => p.dir === 'Profile 1').files.Bookmarks.exists, false);
  assert.equal(r.firefox.profiles[0].newestBackupDecode.bookmarks, 2);
  assert.equal(r.firefox.profiles[0].canCopyPlaces, true);
  const text = JSON.stringify(r);
  assert.ok(!text.includes('private.example') && !text.includes('secret@example.com'));
  assert.equal(r.chromium.find((b) => b.id === 'edge').installed, false);
});
