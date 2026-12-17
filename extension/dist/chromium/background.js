'use strict';
// Sends a content-free "something changed" hint when bookmarks change, so the desktop app rescans soon.
// No bookmark titles or addresses are ever sent from here.
(() => {
  const HOST = 'com.bookmarkmanager.host';
  const HINT_DELAY_MS = 3000;
  let timer = null;

  function sendHint() {
    chrome.runtime.sendNativeMessage(HOST, { type: 'syncHint' }, () => { void chrome.runtime.lastError; });
  }
  function scheduleHint() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; sendHint(); }, HINT_DELAY_MS);
  }

  if (chrome.bookmarks) {
    for (const name of ['onCreated', 'onRemoved', 'onChanged', 'onMoved', 'onImportEnded']) {
      if (chrome.bookmarks[name]) chrome.bookmarks[name].addListener(scheduleHint);
    }
  }
})();
