'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { readPlaces, sqliteAvailable } = require('../src/main/browsers/places');
const { scanAll } = require('../src/main/browsers/scanner');
const { write, mkEnv } = require('./helpers');

const skip = !sqliteAvailable() && 'node:sqlite not available';

/** Fixture mirrors the places.sqlite tables as documented for Firefox (moz_bookmarks, moz_places). */
function makePlaces(file) {
  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT);
    CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, position INTEGER, title TEXT, dateAdded INTEGER, lastModified INTEGER, guid TEXT);
    INSERT INTO moz_places VALUES (1,'https://a.example/','A'),(2,'https://b.example/','B'),(3,'place:sort=8','Most visited'),(4,'https://t.example/','T');
    INSERT INTO moz_bookmarks (id,type,fk,parent,title,dateAdded,guid) VALUES
      (1,2,NULL,0,'','1700000000000000','root________'),
      (2,2,NULL,1,'menu',0,'menu________'),
      (3,2,NULL,1,'toolbar',0,'toolbar_____'),
      (4,2,NULL,1,'tags',0,'tags________'),
      (5,2,NULL,1,'unfiled',0,'unfiled_____'),
      (6,2,NULL,1,'mobile',0,'mobile______'),
      (7,2,NULL,3,'Dev',0,'folderDev___'),
      (8,1,1,3,'A',1700000000000000,'bmA_________'),
      (9,1,2,7,'B',1700000001000000,'bmB_________'),
      (10,1,3,3,'Most visited',0,'bmQ_________'),
      (11,2,NULL,4,'mytag',0,'tagFolder___'),
      (12,1,1,11,NULL,0,'tagEntry____'),
      (13,1,4,5,'T',0,'bmT_________');
  `);
  db.close();
}

test('reads live places.sqlite: paths, skips tags and place: queries', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-pl-'));
  makePlaces(path.join(dir, 'places.sqlite'));
  const r = await readPlaces(dir);
  assert.deepEqual(r.bookmarks.map((b) => b.url).sort(), ['https://a.example/', 'https://b.example/', 'https://t.example/']);
  assert.deepEqual(r.bookmarks.find((b) => b.title === 'B').sourcePath, ['Bookmarks toolbar', 'Dev']);
  assert.deepEqual(r.bookmarks.find((b) => b.title === 'T').sourcePath, ['Other bookmarks']);
  assert.equal(r.bookmarks.find((b) => b.title === 'A').addedAt, '2023-11-14T22:13:20.000Z');
  assert.ok(r.snapshotAt);
  assert.ok(!fs.readdirSync(os.tmpdir()).some((n) => n.startsWith('bm-places-')), 'temp copy cleaned up');
});

test('original places.sqlite is not modified', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-pl-'));
  const f = path.join(dir, 'places.sqlite');
  makePlaces(f);
  const before = fs.readFileSync(f);
  await readPlaces(dir);
  assert.ok(before.equals(fs.readFileSync(f)));
});

test('scanner prefers the live database over a stale backup', { skip }, async () => {
  const { env } = mkEnv();
  const ff = path.join(env.APPDATA, 'Mozilla/Firefox');
  write(path.join(ff, 'profiles.ini'), '[Profile0]\nName=p\nIsRelative=1\nPath=Profiles/x.p\n');
  makePlaces(path.join(ff, 'Profiles/x.p/places.sqlite'));
  const s = (await scanAll(env)).sources[0];
  assert.equal(s.via, 'places');
  assert.equal(s.bookmarks.length, 3);
});

test('wrong schema gives a clear error', { skip }, async () => {
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-pl-'));
  const db = new DatabaseSync(path.join(dir, 'places.sqlite'));
  db.exec('CREATE TABLE other (x INTEGER)');
  db.close();
  await assert.rejects(readPlaces(dir), /Unexpected places.sqlite layout/);
});
