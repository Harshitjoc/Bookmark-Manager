'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { readEnvelope, writeEnvelopeAtomic, readWithRecovery } = require('./atomicFile');

const SCHEMA_VERSION = 1;
const FILES = { bookmarks: 'bookmarks.json', settings: 'settings.json' };
const BACKUP_NAME = /^[0-9TZ-]+_[a-z0-9-]+$/;

const DEFAULT_SETTINGS = Object.freeze({
  autoBackup: true,
  backupRetention: 20,
  linkCheckIntervalHours: 168,
  linkCheckConcurrency: 6,
  linkCheckAllowedHosts: [],
  autoLinkChecks: false, // link checks contact websites, so they only run on their own when you turn this on
  autoScanHours: 6,
  autoBackupHours: 24,
  updateChecks: true,
  runInBackground: false, // keep the app (and its automatic tasks) running in the system tray when the window is closed
  startAtLogin: false,
  deviceId: '',
  deviceName: '',
  syncFolderPath: '',
  autoSyncHours: 0, // 0 = off; when set, merge snapshots from the sync folder on a schedule
  syncPassphrase: '',
});
const emptyBookmarks = () => ({ bookmarks: [], folders: [], tags: [], sources: {} });

class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.backupsDir = path.join(dataDir, 'backups');
    this.exportsDir = path.join(dataDir, 'exports');
    this.healthDir = path.join(dataDir, 'health');
    this.inboxDir = path.join(dataDir, 'inbox');
    this.nativeDir = path.join(dataDir, 'native');
    this._queue = Promise.resolve();
    this.cache = {};
    this.version = 0; // increases whenever bookmark data changes, so the window can refresh itself
    this.status = { recovered: [], corrupt: [] };
  }

  /** Serialize all mutations so writes never interleave. */
  _enqueue(fn) {
    const run = this._queue.then(fn);
    this._queue = run.catch(() => {});
    return run;
  }

  _file(kind) {
    return path.join(this.dataDir, FILES[kind]);
  }

  async init() {
    for (const dir of [this.dataDir, this.backupsDir, this.exportsDir, this.healthDir, this.inboxDir, this.nativeDir]) {
      await fs.mkdir(dir, { recursive: true });
    }
    const defaults = { bookmarks: emptyBookmarks(), settings: { ...DEFAULT_SETTINGS } };
    for (const kind of Object.keys(FILES)) {
      const res = await readWithRecovery(this._file(kind));
      if (res.schemaVersion !== null && res.schemaVersion > SCHEMA_VERSION) {
        throw new Error(`${FILES[kind]} was written by a newer version of the app (schema ${res.schemaVersion}).`);
      }
      if (res.recovered) this.status.recovered.push(FILES[kind]);
      if (res.corrupt) this.status.corrupt.push(FILES[kind]);
      if (res.data === null) {
        this.cache[kind] = defaults[kind];
        await writeEnvelopeAtomic(this._file(kind), SCHEMA_VERSION, this.cache[kind]);
      } else {
        // Future migrations go here, keyed on res.schemaVersion.
        this.cache[kind] = kind === 'settings' ? { ...DEFAULT_SETTINGS, ...res.data } : res.data;
      }
    }
    if (!this.cache.settings.deviceId) {
      this.cache.settings = { ...this.cache.settings, deviceId: (crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex')) };
      await writeEnvelopeAtomic(this._file('settings'), SCHEMA_VERSION, this.cache.settings);
    }
    if (!this.cache.settings.deviceName) {
      const fallback = process.env.COMPUTERNAME || process.env.HOSTNAME || 'This device';
      this.cache.settings = { ...this.cache.settings, deviceName: String(fallback).slice(0, 60) };
      await writeEnvelopeAtomic(this._file('settings'), SCHEMA_VERSION, this.cache.settings);
    }
    return this.getStatus();
  }

  getStatus() {
    return { dataDir: this.dataDir, schemaVersion: SCHEMA_VERSION, ...this.status };
  }

  getSettings() { return { ...this.cache.settings }; }
  getBookmarks() { return this.cache.bookmarks; }

  saveSettings(next) {
    return this._enqueue(async () => {
      await writeEnvelopeAtomic(this._file('settings'), SCHEMA_VERSION, next);
      this.cache.settings = { ...next };
      return this.getSettings();
    });
  }

  saveBookmarks(next) {
    return this._enqueue(async () => {
      await writeEnvelopeAtomic(this._file('bookmarks'), SCHEMA_VERSION, next);
      this.cache.bookmarks = next;
      this.version++;
    });
  }

  /**
   * Atomic read-modify-write on the bookmark collection, serialized with every other write.
   * fn(data, { backup }) returns { data, result, write? }. Set write:false to skip saving.
   */
  updateBookmarks(fn) {
    return this._enqueue(async () => {
      const out = await fn(this.cache.bookmarks, { backup: (reason) => this._createBackup(reason) });
      if (out.data && out.write !== false) {
        await writeEnvelopeAtomic(this._file('bookmarks'), SCHEMA_VERSION, out.data);
        this.cache.bookmarks = out.data;
        this.version++;
      }
      return out.result;
    });
  }

  // ---- Backups -----------------------------------------------------------

  createBackup(reason = 'manual') {
    return this._enqueue(() => this._createBackup(reason));
  }

  async _createBackup(reason) {
    const safe = String(reason).toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 24) || 'manual';
    const name = `${new Date().toISOString().replace(/[:.]/g, '-')}_${safe}`;
    const dir = path.join(this.backupsDir, name);
    await fs.mkdir(dir, { recursive: true });
    for (const kind of Object.keys(FILES)) {
      const src = this._file(kind);
      if ((await readEnvelope(src)).ok) await fs.copyFile(src, path.join(dir, FILES[kind]));
    }
    await this._prune();
    return name;
  }

  async listBackups() {
    const entries = await fs.readdir(this.backupsDir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory() && BACKUP_NAME.test(e.name)).map((e) => e.name).sort().reverse();
  }

  /** Time of the newest backup in ms, or null. Backup folder names start with their timestamp. */
  async newestBackupAt() {
    const first = (await this.listBackups())[0];
    const m = first && first.match(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/);
    return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : null;
  }

  async _prune() {
    const keep = Math.max(1, this.cache.settings.backupRetention);
    const names = await this.listBackups();
    for (const old of names.slice(keep)) {
      await fs.rm(path.join(this.backupsDir, old), { recursive: true, force: true });
    }
  }

  /** Validate every file in a backup first; only then replace live data. */
  restoreBackup(name) {
    return this._enqueue(async () => {
      if (!BACKUP_NAME.test(name)) throw new Error('Invalid backup name.');
      const dir = path.join(this.backupsDir, name);
      const loaded = {};
      for (const kind of Object.keys(FILES)) {
        const r = await readEnvelope(path.join(dir, FILES[kind]));
        if (r.missing) continue;
        if (!r.ok) throw new Error(`Backup is damaged (${FILES[kind]}: ${r.reason}). Nothing was changed.`);
        if (r.envelope.schemaVersion > SCHEMA_VERSION) throw new Error('Backup is from a newer app version.');
        loaded[kind] = r.envelope.data;
      }
      if (!Object.keys(loaded).length) throw new Error('Backup is empty.');
      await this._createBackup('pre-restore');
      for (const [kind, data] of Object.entries(loaded)) {
        await writeEnvelopeAtomic(this._file(kind), SCHEMA_VERSION, data);
        this.cache[kind] = kind === 'settings' ? { ...DEFAULT_SETTINGS, ...data } : data;
      }
      this.version++;
      return name;
    });
  }

  // ---- Export ------------------------------------------------------------

  exportTo(destPath) {
    return this._enqueue(async () => {
      const payload = {
        exportedAt: new Date().toISOString(),
        schemaVersion: SCHEMA_VERSION,
        settings: this.cache.settings,
        ...this.cache.bookmarks,
      };
      await fs.writeFile(destPath, JSON.stringify(payload, null, 2), 'utf8');
      return destPath;
    });
  }
}

module.exports = { Store, SCHEMA_VERSION, DEFAULT_SETTINGS };
