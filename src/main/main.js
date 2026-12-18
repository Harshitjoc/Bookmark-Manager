'use strict';
const { app, BrowserWindow, ipcMain, dialog, session, shell, Tray, Menu, nativeImage, nativeTheme, clipboard } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Store } = require('./storage/store');
const { scanAll } = require('./browsers/scanner');
const { sqliteAvailable } = require('./browsers/places');
const { mergeScan } = require('./importer');
const { parseBookmarkFile } = require('./importFile');
const lib = require('./library');
const dups = require('./duplicates');
const collections = require('./collections');
const sync = require('./sync');
const { HealthStore } = require('./health/healthStore');
const { LinkMonitor } = require('./health/monitor');
const { createChecker } = require('./health/linkChecker');
const { NEEDS_CHECK } = require('./health/classify');
const { Scheduler } = require('./scheduler');
const { createUpdater } = require('./updater');
const { trayIconPng } = require('./icon');
const { processInbox, startInbox, startHeartbeat } = require('./nativehost/inbox');
const nh = require('./nativehost/install');
const { runSelfCheck } = require('./selfcheck');
const { runScreenshots } = require('./screenshots');
const { buildSampleData } = require('./sampledata');

const SELFCHECK = process.argv.includes('--selfcheck');
const START_HIDDEN = process.argv.includes('--hidden');
const SCREENSHOTS = process.argv.includes('--screenshots');
const OUT_ARG = (process.argv.find((a) => a.startsWith('--out=')) || '').slice(6);
// The self-check never touches real data: it runs against a throwaway folder.
if (SCREENSHOTS) nativeTheme.themeSource = 'light';
if (SELFCHECK || SCREENSHOTS) app.setPath('userData', require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'bm-selfcheck-')));

const HOST_NAME = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/i;
// Settings the renderer may change, with strict validation.
const SETTING_RULES = {
  autoBackup: (v) => typeof v === 'boolean',
  updateChecks: (v) => typeof v === 'boolean',
  autoLinkChecks: (v) => typeof v === 'boolean',
  backupRetention: (v) => Number.isInteger(v) && v >= 1 && v <= 100,
  linkCheckIntervalHours: (v) => Number.isInteger(v) && v >= 1 && v <= 720,
  linkCheckConcurrency: (v) => Number.isInteger(v) && v >= 1 && v <= 12,
  autoScanHours: (v) => Number.isInteger(v) && v >= 0 && v <= 168,
  autoBackupHours: (v) => Number.isInteger(v) && v >= 0 && v <= 720,
  runInBackground: (v) => typeof v === 'boolean',
  startAtLogin: (v) => typeof v === 'boolean',
  linkCheckAllowedHosts: (v) => Array.isArray(v) && v.length <= 50 && v.every((h) => typeof h === 'string' && HOST_NAME.test(h)),
  deviceName: (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 60,
  syncFolderPath: (v) => typeof v === 'string' && v.length <= 500,
  autoSyncHours: (v) => Number.isInteger(v) && v >= 0 && v <= 168,
  syncPassphrase: (v) => typeof v === 'string' && v.length <= 200,
};

let store; let health; let monitor; let scheduler; let updater;
let mainWindow;
let scanning = false;
let tray = null;
let quitting = false;
let inbox = null;
let heartbeat = null;
let rescanTimer = null;
let lastHintScan = 0;

function createWindow({ hidden = false } = {}) {
  mainWindow = new BrowserWindow({
    width: 1280, height: 800, minWidth: 900, minHeight: 560, show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
    },
  });
  mainWindow.once('ready-to-show', () => { if (!hidden && !SELFCHECK) mainWindow.show(); });
  // With "keep running in the tray" on, closing the window hides it so automatic tasks keep going.
  mainWindow.on('close', (e) => {
    if (!quitting && !SELFCHECK && store.getSettings().runInBackground) { e.preventDefault(); mainWindow.hide(); ensureTray(); }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

function showWindow() {
  if (!mainWindow) createWindow();
  else { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); }
}
function ensureTray() {
  if (tray) return;
  tray = new Tray(nativeImage.createFromBuffer(trayIconPng()));
  tray.setToolTip('Bookmark Manager');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Bookmark Manager', click: showWindow },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', showWindow);
}
function applyBackgroundSettings(s) {
  if (!s.runInBackground && tray && mainWindow && mainWindow.isVisible()) { tray.destroy(); tray = null; }
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!s.startAtLogin, args: ['--hidden'] });
}

const str = (v, max) => {
  if (typeof v !== 'string' || v.length > max) throw new Error('Invalid input.');
  return v;
};
const obj = (v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Invalid input.');
  return v;
};
const idList = (v) => {
  if (!Array.isArray(v) || v.length > 20000 || v.some((i) => typeof i !== 'string' || i.length > 60)) throw new Error('Invalid selection.');
  return v;
};

/** Run a pure library mutation inside the store's write queue, optionally backing up first. */
const mutate = (fn, backupReason) => store.updateBookmarks(async (data, ctx) => {
  const out = fn(data);
  if (backupReason) await ctx.backup(backupReason);
  return { data: out.data, result: out };
});

async function performScan() {
  if (scanning) throw new Error('A scan is already running.');
  scanning = true;
  try {
    const scan = await scanAll(process.env);
    return await store.updateBookmarks(async (data, ctx) => {
      const merged = mergeScan(data, scan, scan.scannedAt);
      const changed = merged.summary.some((s) => s.added || s.updated || s.missing);
      if (changed && store.getSettings().autoBackup) await ctx.backup('pre-scan');
      return {
        data: merged.data, write: changed,
        result: { scannedAt: scan.scannedAt, total: merged.data.bookmarks.filter((b) => !b.removed).length, summary: merged.summary },
      };
    });
  } finally {
    scanning = false;
  }
}

const hasScanned = () => Object.keys(store.getBookmarks().sources || {}).length > 0;

/** The extension says "bookmarks changed". Wait for the browser to write its file, then rescan (at most every 20 seconds). */
function queueRescan() {
  if (!hasScanned() || rescanTimer || Date.now() - lastHintScan < 20000) return;
  rescanTimer = setTimeout(async () => {
    rescanTimer = null;
    lastHintScan = Date.now();
    try { await performScan(); } catch (e) { console.error('Rescan after browser hint failed:', e.message); }
  }, 4000);
}

// ---- Browser extension setup ----
const EXT_STORE_HOSTS = { chrome: 'chromewebstore.google.com', edge: 'microsoftedge.microsoft.com', firefox: 'addons.mozilla.org' };
const extPaths = () => ({
  userData: app.getPath('userData'),
  hostSource: path.join(__dirname, '..', 'native-host', 'host.js'),
  srcDir: path.join(app.getAppPath(), 'extension', 'dist'),
  destDir: path.join(app.getPath('userData'), 'extension'),
});
async function readStoreLinks() {
  try {
    const j = JSON.parse(await fs.readFile(path.join(app.getAppPath(), 'extension', 'store.json'), 'utf8'));
    const out = {};
    for (const [k, host] of Object.entries(EXT_STORE_HOSTS)) {
      try { const u = new URL(j[k]); if (u.protocol === 'https:' && u.hostname === host) out[k] = u.href; } catch { /* not published */ }
    }
    return out;
  } catch { return {}; }
}

const dupGroups = () => dups.findGroups(store.getBookmarks(), health.results);
/** A merge or dismissal is only accepted for a group the app itself currently reports. */
const assertCurrentGroup = (data, ids) => {
  const want = dups.groupId(ids);
  if (!dups.findGroups(data, health.results).some((g) => dups.groupId(g.members.map((m) => m.id)) === want)) {
    throw new Error('These bookmarks are no longer a duplicate group. Refresh the list and try again.');
  }
};

function registerIpc() {
  ipcMain.handle('storage:status', () => ({ ...store.getStatus(), sqliteAvailable: sqliteAvailable(), packaged: app.isPackaged }));

  // Settings and backups
  ipcMain.handle('settings:get', () => store.getSettings());
  ipcMain.handle('settings:update', async (_e, patch) => {
    const next = store.getSettings();
    for (const [key, value] of Object.entries(obj(patch))) {
      if (!(key in SETTING_RULES) || !SETTING_RULES[key](value)) throw new Error(`Invalid setting: ${key}`);
      next[key] = key === 'linkCheckAllowedHosts' ? [...new Set(value.map((h) => h.toLowerCase()))] : value;
    }
    const saved = await store.saveSettings(next);
    applyBackgroundSettings(saved);
    return saved;
  });
  ipcMain.handle('backup:create', () => store.createBackup('manual'));
  ipcMain.handle('backup:list', () => store.listBackups());
  ipcMain.handle('backup:restore', (_e, name) => store.restoreBackup(str(name, 100)));

  // Export and import
  ipcMain.handle('data:export', async (_e, format) => {
    const html = format === 'html';
    if (!html && format !== 'json') throw new Error('Unknown export format.');
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Export bookmarks',
      defaultPath: html ? 'bookmarks.html' : 'bookmarks-export.json',
      filters: html ? [{ name: 'Bookmarks HTML', extensions: ['html'] }] : [{ name: 'JSON', extensions: ['json'] }],
    });
    if (canceled || !filePath) return null;
    if (html) { await fs.writeFile(filePath, lib.toNetscapeHtml(store.getBookmarks()), 'utf8'); return filePath; }
    return store.exportTo(filePath);
  });
  ipcMain.handle('import:file', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: 'Import bookmarks', properties: ['openFile'], filters: [{ name: 'Bookmark files', extensions: ['html', 'htm', 'json'] }],
    });
    if (canceled || !filePaths[0]) return null;
    if ((await fs.stat(filePaths[0])).size > 50 * 1024 * 1024) throw new Error('That file is too large to import (limit 50 MB).');
    const src = parseBookmarkFile(await fs.readFile(filePaths[0], 'utf8'), path.basename(filePaths[0]));
    const now = new Date().toISOString();
    return store.updateBookmarks(async (data, ctx) => {
      await ctx.backup('pre-import');
      const merged = mergeScan(data, { sources: [src], scannedAt: now }, now);
      return { data: merged.data, result: { scannedAt: now, total: merged.data.bookmarks.filter((b) => !b.removed).length, summary: merged.summary } };
    });
  });

  // Browser scan
  ipcMain.handle('scan:run', () => performScan());

  // Library
  ipcMain.handle('lib:query', (_e, q) => lib.queryBookmarks(store.getBookmarks(), q, new Date(), health.results));
  ipcMain.handle('lib:stats', () => lib.stats(store.getBookmarks(), new Date(), health.results, dups.summarize(dupGroups())));
  ipcMain.handle('lib:facets', () => lib.facets(store.getBookmarks()));
  ipcMain.handle('lib:bulk', async (_e, req) => {
    const r = obj(req);
    const ids = idList(r.ids);
    const op = str(r.op, 20);
    const out = await mutate((data) => lib.applyBulk(data, ids, op, r.value === undefined ? null : r.value), op === 'remove' && ids.length >= 10 ? 'pre-remove' : null);
    return { changed: out.changed };
  });
  ipcMain.handle('folders:create', async (_e, req) => {
    const r = obj(req);
    const out = await mutate((data) => lib.createFolder(data, str(r.name, 200), r.parentId == null ? null : str(r.parentId, 40)));
    return { id: out.id };
  });
  ipcMain.handle('folders:rename', async (_e, req) => {
    const r = obj(req);
    await mutate((data) => lib.renameFolder(data, str(r.id, 40), str(r.name, 200)));
    return true;
  });
  ipcMain.handle('lib:restore', async (_e, req) => {
    const out = await mutate((data) => lib.restoreRemoved(data, idList(obj(req).ids)));
    return { restored: out.restored };
  });
  ipcMain.handle('folders:move', async (_e, req) => {
    const r = obj(req);
    await mutate((data) => lib.moveFolder(data, str(r.id, 40), r.parentId == null ? null : str(r.parentId, 40)));
    return true;
  });
  ipcMain.handle('folders:delete', async (_e, id) => { await mutate((data) => lib.deleteFolder(data, str(id, 40))); return true; });

  // Duplicates: reporting never changes data; merging needs an explicit request for a current group.
  ipcMain.handle('dup:find', () => dupGroups().map((g) => ({
    id: g.id, tier: g.tier, reasons: g.reasons, suggestedKeepId: g.suggestedKeepId, items: g.members.map((m) => lib.toDto(m, health.results)),
  })));
  ipcMain.handle('dup:merge', async (_e, req) => {
    const r = obj(req);
    const ids = idList(r.ids);
    const keepId = str(r.keepId, 60);
    const out = await store.updateBookmarks(async (data, ctx) => {
      assertCurrentGroup(data, ids);
      await ctx.backup('pre-merge');
      const m = dups.mergeGroup(data, ids, keepId);
      return { data: m.data, result: m };
    });
    return { merged: out.merged };
  });
  ipcMain.handle('dup:dismiss', async (_e, req) => {
    const ids = idList(obj(req).ids);
    await store.updateBookmarks(async (data) => {
      assertCurrentGroup(data, ids);
      const d = dups.dismissGroup(data, ids);
      return { data: d.data, result: d };
    });
    return true;
  });

  // Smart collections: local, deterministic categorization (no network). 
  ipcMain.handle('collections:get', () => {
    const items = lib.liveBookmarks ? lib.liveBookmarks(store.getBookmarks()) : store.getBookmarks().bookmarks.filter((b) => !b.removed);
    return collections.suggestCollections(items);
  });
  ipcMain.handle('collections:apply', async (_e, req) => {
    const r = obj(req);
    const options = { onlyUnfiled: r.onlyUnfiled !== false, addTags: r.addTags !== false, limit: 50000 };
    const out = await store.updateBookmarks(async (data, ctx) => {
      await ctx.backup('pre-auto-organize');
      const res = collections.applyCollections(data, options);
      const changed = res.moved + res.tagged + res.createdFolders;
      return { data: res.data, result: res, write: changed > 0 };
    });
    return { createdFolders: out.createdFolders, moved: out.moved, tagged: out.tagged };
  });

  // Sync: local-first, no server. Uses a user-chosen folder (OneDrive/Dropbox/USB/etc.).
  ipcMain.handle('sync:status', async () => {
    const s = store.getSettings();
    return { deviceId: s.deviceId, deviceName: s.deviceName || '', syncFolderPath: s.syncFolderPath || '', autoSyncHours: s.autoSyncHours || 0, syncPassphrase: s.syncPassphrase || '' };
  });
  ipcMain.handle('sync:pickFolder', async () => {
    const r = await dialog.showOpenDialog(mainWindow, { title: 'Choose a sync folder', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const folder = r.filePaths[0];
    await store.saveSettings({ ...store.getSettings(), syncFolderPath: folder });
    return folder;
  });
  ipcMain.handle('sync:run', async () => {
    const s = store.getSettings();
    const folder = s.syncFolderPath;
    if (!folder) throw new Error('Choose a sync folder first.');
    const result = await store.updateBookmarks(async (data, ctx) => {
      const r = await sync.syncFolder(data, s, folder);
      const changed = r.added + r.updated;
      if (changed > 0) await ctx.backup('pre-sync-merge');
      return { data: r.data, result: r, write: changed > 0 };
    });
    // Always write local snapshot even if nothing merged (so other devices see this one).
    if (result && result.wrote) { /* already written */ }
    else {
      const s2 = store.getSettings();
      await sync.writeSnapshotToFolder(store.getBookmarks(), s2, s2.syncFolderPath);
    }
    return { folder: result.folder, exportedAt: result.exportedAt, snapshots: result.snapshots, added: result.added, updated: result.updated, devices: result.devices };
  });

  // Link health
  ipcMain.handle('health:run', (_e, req) => {
    const r = obj(req || {});
    const mode = str(r.mode || 'due', 12);
    if (!['all', 'due', 'unchecked', 'selection'].includes(mode)) throw new Error('Unknown mode.');
    const ids = mode === 'selection' ? idList(r.ids) : null;
    if (monitor.status().running) throw new Error('A link check is already running.');
    monitor.run({ mode, ids, trigger: 'manual' }).catch((e) => console.error('Link check failed:', e.message));
    return { started: true };
  });
  // Manual confirmation for links that bot protection or a login wall may be hiding. Applies only to those statuses.
  ipcMain.handle('health:acknowledge', async (_e, req) => {
    const r = obj(req);
    const ids = idList(r.ids);
    const byId = new Map(store.getBookmarks().bookmarks.map((b) => [b.id, b]));
    const now = new Date().toISOString();
    let changed = 0;
    for (const id of ids) {
      const rec = health.results[id];
      const b = byId.get(id);
      if (!rec || !b || rec.url !== b.url || !NEEDS_CHECK.has(rec.status)) continue;
      if (r.undo === true) { if (rec.ack) { rec.ack = null; changed++; } } else { rec.ack = { at: now, status: rec.status }; changed++; }
    }
    await health.save();
    return { changed };
  });
  ipcMain.handle('health:cancel', () => { monitor.cancel(); return true; });
  ipcMain.handle('health:status', () => ({ ...monitor.status(), runs: health.runs.slice(0, 10) }));

  // Browser extension
  ipcMain.handle('ext:status', async () => {
    const x = extPaths();
    const base = { platformSupported: process.platform === 'win32', storeLinks: await readStoreLinks(), folders: { chromium: path.join(x.destDir, 'chromium'), firefox: path.join(x.destDir, 'firefox') } };
    if (!base.platformSupported) return { ...base, installed: false, needsRepair: false, browsers: nh.BROWSERS.map((b) => ({ id: b.id, name: b.name, registered: false })) };
    return { ...base, ...(await nh.status({ userData: x.userData, appExe: process.execPath })) };
  });
  ipcMain.handle('ext:setup', async () => {
    if (process.platform !== 'win32') throw new Error('Browser setup is only available on Windows.');
    const x = extPaths();
    const steps = [];
    const folders = await nh.prepareExtensionFolders({ srcDir: x.srcDir, destDir: x.destDir });
    steps.push({ name: 'Copied the extension files to a permanent folder', ok: true, detail: x.destDir });
    let runtime = 'electron';
    let inst = await nh.install({ userData: x.userData, dataDir: store.dataDir, appExe: process.execPath, hostSource: x.hostSource, runtime });
    let verified = await nh.verify({ userData: x.userData });
    if (!verified.ok) {
      // Fallback: use a Node.js installation if the computer has one.
      const nodeExe = await nh.findNode();
      if (nodeExe) {
        runtime = 'node';
        inst = await nh.install({ userData: x.userData, dataDir: store.dataDir, appExe: process.execPath, hostSource: x.hostSource, runtime, nodeExe });
        verified = await nh.verify({ userData: x.userData });
        if (!verified.ok) runtime = 'electron';
      }
    }
    for (const r of inst.registered) {
      const b = nh.BROWSERS.find((y) => y.id === r.id);
      steps.push({ name: `Registered with ${b.name}`, ok: r.ok, detail: r.ok ? (b.documented ? '' : 'Not confirmed against this browser\u2019s documentation.') : r.error });
    }
    steps.push({ name: 'Checked that a browser can start the helper', ok: verified.ok, detail: verified.detail + (verified.ok && runtime === 'node' ? ' (using Node.js found on this computer)' : '') });
    return { ok: verified.ok && inst.registered.some((r) => r.ok), steps, folders };
  });
  ipcMain.handle('ext:remove', async () => {
    const x = extPaths();
    await nh.uninstall({ userData: x.userData });
    await fs.rm(x.destDir, { recursive: true, force: true });
    return true;
  });
  ipcMain.handle('ext:showFolder', async (_e, which) => {
    const kind = str(which, 10);
    if (kind !== 'chromium' && kind !== 'firefox') throw new Error('Unknown folder.');
    const dir = path.join(extPaths().destDir, kind);
    await fs.access(path.join(dir, 'manifest.json'));
    clipboard.writeText(dir); // the browser's folder picker needs this path
    shell.showItemInFolder(path.join(dir, 'manifest.json'));
    return dir;
  });
  ipcMain.handle('ext:openPage', (_e, browser) => nh.openBrowserPage(str(browser, 12)));
  ipcMain.handle('ext:openStore', async (_e, browser) => {
    const url = (await readStoreLinks())[str(browser, 12)];
    if (!url) throw new Error('This extension is not published in that store yet.');
    await shell.openExternal(url);
    return true;
  });
  ipcMain.handle('lib:version', () => store.version);

  // Updates
  ipcMain.handle('update:status', () => updater.status());
  ipcMain.handle('update:check', () => updater.check());
  ipcMain.handle('update:install', () => { updater.install(); return true; });

  // The renderer sends a bookmark id, never a URL. Only web links are opened.
  ipcMain.handle('open:bookmark', async (_e, id) => {
    const b = store.getBookmarks().bookmarks.find((x) => x.id === str(id, 60));
    if (!b) throw new Error('Bookmark not found.');
    let u;
    try { u = new URL(b.url); } catch { throw new Error('This bookmark is not a valid web address.'); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only web links (http or https) can be opened from here.');
    await shell.openExternal(u.toString());
    return true;
  });
}

function buildScheduler() {
  const S = () => store.getSettings();
  const meta = (k) => ({ getLast: () => health.getMeta(k), setLast: (t) => health.setMeta(k, t) });
  return new Scheduler({
    tickMs: 5 * 60 * 1000,
    onError: (name, e) => console.error(`Scheduled task "${name}" failed:`, e.message),
    afterTick: () => health.save(),
    tasks: [
      // Rescan browsers only after the user has done a first scan themselves.
      { name: 'scan', enabled: () => S().autoScanHours > 0 && hasScanned(), everyMs: () => S().autoScanHours * 3600000, ...meta('lastAutoScan'), run: () => performScan() },
      { name: 'backup', enabled: () => S().autoBackup && S().autoBackupHours > 0, everyMs: () => S().autoBackupHours * 3600000, ...meta('lastAutoBackup'), run: () => store.createBackup('scheduled') },
      { name: 'sync', enabled: () => (S().autoSyncHours || 0) > 0 && !!S().syncFolderPath, everyMs: () => (S().autoSyncHours || 24) * 3600000, ...meta('lastAutoSync'), run: async () => {
        const s = S(); if (!s.syncFolderPath) return;
        await store.updateBookmarks(async (data, ctx) => {
          const r = await sync.syncFolder(data, s, s.syncFolderPath);
          const changed = r.added + r.updated;
          if (changed > 0) await ctx.backup('pre-sync-merge');
          return { data: r.data, result: r, write: changed > 0 };
        });
      } },
      // Link checks contact websites, so they never run on their own unless the user turned them on.
      { name: 'links', enabled: () => S().autoLinkChecks && hasScanned(), everyMs: () => 3600000, ...meta('lastAutoLinkCheck'), run: () => (monitor.status().running ? null : monitor.run({ mode: 'due', trigger: 'auto', concurrency: 3 })) },
      { name: 'update', enabled: () => S().updateChecks && app.isPackaged, everyMs: () => 24 * 3600000, ...meta('lastUpdateCheck'), run: () => updater.check() },
    ],
  });
}

// Defense in depth: the page is local and static, so it never needs to navigate, open windows, embed webviews, or use the network.
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (e) => e.preventDefault());
  contents.on('will-navigate', (e) => e.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);

  app.whenReady().then(async () => {
    // Deny every permission request (camera, notifications, etc.).
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    // The window never makes web requests. Requests from the main process (link checks, updates) are not touched.
    // Only requests that come from our own window are cancelled; the link checker and updater are not affected.
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (d, cb) => cb({ cancel: !!(mainWindow && !mainWindow.isDestroyed() && d.webContentsId === mainWindow.webContents.id) }));

    // userData lives under %APPDATA%, never in the install directory.
    const dataDir = path.join(app.getPath('userData'), 'data');
    store = new Store(dataDir);
    await store.init();
    health = new HealthStore(store.healthDir);
    await health.init();
    if (SCREENSHOTS) { // sample data only, in a throwaway folder
      const sample = buildSampleData();
      await store.saveBookmarks(sample.data);
      health.state.results = sample.health;
      health.state.runs = sample.runs;
    }
    health.prune(new Set(store.getBookmarks().bookmarks.map((b) => b.id)));
    monitor = new LinkMonitor({
      store, health, getSettings: () => store.getSettings(),
      makeChecker: (s) => createChecker({ allowedHosts: new Set(s.linkCheckAllowedHosts || []) }),
    });
    updater = createUpdater(app);

    // At most one startup backup per hour, so frequent restarts cannot push out older backups.
    const newest = await store.newestBackupAt();
    if (store.getSettings().autoBackup && (!newest || Date.now() - newest > 3600000)) await store.createBackup('startup');

    registerIpc();
    heartbeat = startHeartbeat(store.nativeDir);
    inbox = startInbox({ dir: store.inboxDir, run: () => processInbox({ dir: store.inboxDir, store, onRescan: queueRescan }) });
    if (process.platform === 'win32' && !SELFCHECK && !SCREENSHOTS) {
      // Keep the browser helper current after app updates, and fix its launcher if the app moved.
      const x = extPaths();
      nh.status({ userData: x.userData, appExe: process.execPath }).then((st) => {
        if (st.installed) return nh.install({ userData: x.userData, dataDir: store.dataDir, appExe: process.execPath, hostSource: x.hostSource });
        return null;
      }).catch((e) => console.error('Browser helper refresh failed:', e.message));
    }
    const background = store.getSettings().runInBackground;
    createWindow({ hidden: START_HIDDEN && background });
    if (background && START_HIDDEN) ensureTray();
    applyBackgroundSettings(store.getSettings());
    scheduler = buildScheduler();
    if (!SCREENSHOTS) scheduler.start(); // with sample data loaded, a scheduled scan would read your real browsers

    if (SCREENSHOTS) {
      try {
        const saved = await runScreenshots({ win: mainWindow, outDir: OUT_ARG || undefined });
        for (const f of saved) console.log(`saved ${f.file} (${Math.round(f.bytes / 1024)} KB)`);
        app.exit(0);
      } catch (e) { console.error(`Screenshots failed: ${e.message}`); app.exit(1); }
      return;
    }

    if (SELFCHECK) {
      const timeout = setTimeout(() => { console.error('Self-check timed out.'); app.exit(2); }, 90000);
      const extraChecks = [
        { name: 'extension files are bundled with the app', run: async () => {
          const dir = path.join(extPaths().srcDir);
          const need = ['chromium/manifest.json', 'chromium/popup.js', 'firefox/manifest.json', 'firefox/background.js'];
          const missing = [];
          for (const f of need) { try { await fs.access(path.join(dir, f)); } catch { missing.push(f); } }
          return { ok: missing.length === 0, detail: missing.length ? `Missing: ${missing.join(', ')}` : '' };
        } },
        // The riskiest assumption: a browser can start the helper through the app's own runtime. Tested in a temp folder; your browser registration is untouched.
        { name: 'a browser-style launch of the browser helper works', run: async () => {
          if (process.platform !== 'win32') return { ok: true, detail: 'Skipped (Windows only).' };
          const tmp = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'bm-hostcheck-'));
          try {
            await nh.writeHostFiles({ userData: tmp, dataDir: path.join(tmp, 'data'), appExe: process.execPath, hostSource: extPaths().hostSource, runtime: 'electron' });
            const r = await nh.verify({ userData: tmp });
            return { ok: r.ok, detail: r.detail };
          } finally { await fs.rm(tmp, { recursive: true, force: true }); }
        } },
      ];
      const report = await runSelfCheck({ win: mainWindow, sqliteAvailable: sqliteAvailable(), extraChecks });
      clearTimeout(timeout);
      console.log(JSON.stringify(report, null, 2));
      app.exit(report.ok ? 0 : 1);
    }
  });

  app.on('before-quit', () => { quitting = true; if (inbox) inbox.stop(); if (heartbeat) heartbeat.stop(); if (monitor) monitor.cancel(); if (scheduler) scheduler.stop(); });
  app.on('window-all-closed', () => { if (!tray || quitting) app.quit(); });
}
