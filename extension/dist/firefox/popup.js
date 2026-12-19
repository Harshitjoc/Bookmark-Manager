'use strict';
(() => {
  const HOST = 'com.bookmarkmanager.host';
  const $ = (id) => document.getElementById(id);

  function send(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendNativeMessage(HOST, message, (reply) => {
        const err = chrome.runtime.lastError;
        if (err) reject(new Error(err.message)); else resolve(reply);
      });
    });
  }
  function friendly(err) {
    const m = String((err && err.message) || err);
    if (/not found|no such native application/i.test(m)) return 'Not set up yet. Open Bookmark Manager, go to Settings, and choose "Set up browser extension".';
    if (/forbidden/i.test(m)) return 'This extension is not allowed to talk to Bookmark Manager. Run the setup again from the app.';
    if (/exited|communicating/i.test(m)) return 'Bookmark Manager could not be reached. Run the setup again from the app.';
    return m;
  }
  const isWeb = (u) => /^https?:\/\//i.test(u || '');

  async function init() {
    let tab = null;
    try { [tab] = await new Promise((r) => chrome.tabs.query({ active: true, currentWindow: true }, r)); } catch { /* handled below */ }
    try {
      const pong = await send({ type: 'ping' });
      $('status').textContent = pong && pong.appRunning ? 'Connected to Bookmark Manager.' : 'Connected. Bookmark Manager is not open; pages you save will be added when it opens.';
    } catch (e) {
      $('status').textContent = friendly(e);
      return;
    }
    if (!tab || !isWeb(tab.url)) { $('result').textContent = 'Only web pages can be saved.'; return; }
    $('title').textContent = tab.title || tab.url;
    $('url').textContent = tab.url;
    $('page').hidden = false;

    $('save').addEventListener('click', async () => {
      $('save').disabled = true;
      $('result').className = 'result';
      $('result').textContent = '';
      const tags = $('tags').value.split(',').map((t) => t.trim()).filter(Boolean).slice(0, 20);
      const notes = ($('notes') ? $('notes').value : '').trim().slice(0, 500);
      const favorite = !!($('favorite') && $('favorite').checked);
      try {
        const r = await send({ type: 'save', url: tab.url, title: tab.title || '', tags, notes, favorite });
        if (!r || !r.ok) throw new Error(r && r.error ? `Could not save (${r.error}).` : 'Could not save.');
        $('result').className = 'result good';
        $('result').textContent = r.appRunning ? 'Saved to your library.' : 'Saved. It will appear when Bookmark Manager opens.';
      } catch (e) {
        $('result').className = 'result bad';
        $('result').textContent = friendly(e);
        $('save').disabled = false;
      }
    });
  }
  init();
})();
