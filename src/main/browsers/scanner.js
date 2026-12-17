'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { STORAGE_FILES, discoverChromiumProfiles, readChromiumFile } = require('./chromium');
const { discoverFirefoxProfiles, readFirefoxProfile } = require('./firefox');

/**
 * Read-only scan of every detected browser profile. One failing source never
 * stops the others. Statuses: ok | error.
 */
async function scanAll(env = process.env) {
  const sources = [];

  for (const p of await discoverChromiumProfiles(env)) {
    for (const { file, storage } of STORAGE_FILES) {
      const fp = path.join(p.dir, file);
      if (!fs.existsSync(fp)) continue; // profile has no bookmarks in this storage
      const base = { sourceKey: `${p.browserId}|${p.profileDir}|${storage}`, browser: p.browserId, browserName: p.browserName, profile: p.profileDir, profileName: p.profileName, storage };
      try {
        const { bookmarks } = await readChromiumFile(fp);
        sources.push({ ...base, status: 'ok', bookmarks, snapshotAt: (await fsp.stat(fp)).mtime.toISOString() });
      } catch (e) {
        sources.push({ ...base, status: 'error', error: e.message, bookmarks: [] });
      }
    }
  }

  for (const p of await discoverFirefoxProfiles(env)) {
    const base = { sourceKey: `firefox|${p.profileDir}|places`, browser: 'firefox', browserName: p.browserName, profile: p.profileDir, profileName: p.profileName, storage: 'places' };
    try {
      const r = await readFirefoxProfile(p.dir);
      if (r) sources.push({ ...base, status: 'ok', ...r }); // null: unused profile, nothing to report
    } catch (e) {
      sources.push({ ...base, status: 'error', error: e.message, bookmarks: [] });
    }
  }
  return { scannedAt: new Date().toISOString(), sources };
}

module.exports = { scanAll };
