'use strict';
// Optional automatic updates. Needs the electron-updater package and a packaged build with a publish
// target configured; otherwise it reports itself as unavailable and does nothing.
function createUpdater(app) {
  let au = null;
  const state = { state: 'idle', version: null, error: null };
  const set = (patch) => Object.assign(state, { error: null }, patch);

  if (!app.isPackaged) set({ state: 'dev' });
  else {
    try {
      au = require('electron-updater').autoUpdater;
      au.autoDownload = true;
      au.autoInstallOnAppQuit = true;
      au.on('checking-for-update', () => set({ state: 'checking' }));
      au.on('update-available', (i) => set({ state: 'available', version: i && i.version }));
      au.on('update-not-available', () => set({ state: 'current' }));
      au.on('update-downloaded', (i) => set({ state: 'downloaded', version: i && i.version }));
      au.on('error', (e) => set({ state: 'error', error: String((e && e.message) || e).slice(0, 300) }));
    } catch {
      set({ state: 'unavailable' });
    }
  }
  return {
    status: () => ({ ...state }),
    async check() { if (au) { try { await au.checkForUpdates(); } catch (e) { set({ state: 'error', error: String(e.message || e).slice(0, 300) }); } } return { ...state }; },
    install() { if (au && state.state === 'downloaded') au.quitAndInstall(); },
  };
}
module.exports = { createUpdater };
