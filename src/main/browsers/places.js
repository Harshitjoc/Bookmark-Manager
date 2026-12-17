'use strict';
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const ROOTS = {
  menu________: 'Bookmarks menu',
  toolbar_____: 'Bookmarks toolbar',
  unfiled_____: 'Other bookmarks',
  mobile______: 'Mobile bookmarks',
};

function loadSqlite() {
  try { return require('node:sqlite'); } catch { return null; }
}
const sqliteAvailable = () => !!loadSqlite();

/**
 * Reads bookmarks from Firefox's live places.sqlite. The original is never opened:
 * we copy it (plus its -wal file) to a temp folder and read the copy.
 */
async function readPlaces(profileDir, sqlite = loadSqlite()) {
  if (!sqlite) throw new Error('SQLite reading is not available in this version of the app.');
  const src = path.join(profileDir, 'places.sqlite');
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bm-places-'));
  try {
    const dst = path.join(tmpDir, 'places.sqlite');
    await fsp.copyFile(src, dst);
    try { await fsp.copyFile(`${src}-wal`, `${dst}-wal`); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const snapshotAt = (await fsp.stat(src)).mtime.toISOString();

    const db = new sqlite.DatabaseSync(dst);
    let rows;
    try {
      rows = db.prepare(
        'SELECT b.id, b.type, b.parent, b.title, b.guid, b.dateAdded, p.url AS url ' +
        'FROM moz_bookmarks b LEFT JOIN moz_places p ON p.id = b.fk'
      ).all();
    } catch (e) {
      throw new Error(`Unexpected places.sqlite layout (${e.message}).`);
    } finally {
      db.close();
    }

    const byId = new Map(rows.map((r) => [r.id, r]));
    const bookmarks = [];
    for (const r of rows) {
      if (r.type !== 1 || typeof r.url !== 'string' || !r.url || r.url.startsWith('place:')) continue;
      const parts = [];
      let cur = byId.get(r.parent);
      let ok = false;
      for (let guard = 0; cur && guard < 64; guard++, cur = byId.get(cur.parent)) {
        if (ROOTS[cur.guid]) { parts.unshift(ROOTS[cur.guid]); ok = true; break; }
        if (cur.guid === 'root________' || cur.guid === 'tags________') break; // tag entries are not folders
        parts.unshift(cur.title || '');
      }
      if (!ok) continue;
      bookmarks.push({
        sourceId: String(r.guid),
        url: r.url,
        title: typeof r.title === 'string' ? r.title : '',
        sourcePath: parts,
        addedAt: r.dateAdded ? new Date(Number(r.dateAdded) / 1000).toISOString() : null,
      });
    }
    return { bookmarks, snapshotAt };
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
}

module.exports = { readPlaces, sqliteAvailable };
