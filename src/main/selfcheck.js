'use strict';
// `npm run selfcheck` boots the real app window against a throwaway data folder and verifies it in place.
// Prints a report of pass/fail results. Reports counts only, never bookmark contents.
const fs = require('node:fs');
const path = require('node:path');

async function runSelfCheck({ win, sqliteAvailable, extraChecks = [] }) {
  const checks = [];
  const add = (name, ok, detail = '', optional = false) => checks.push({ name, ok: !!ok, detail: String(detail), optional });
  const errors = [];
  let probing = false; // the self-check deliberately provokes CSP errors; those are expected
  win.webContents.on('console-message', (...a) => {
    const ev = a[0] && typeof a[0] === 'object' && 'level' in a[0] ? a[0] : { level: a[1], message: a[2] };
    const msg = String(ev.message);
    if (probing && /Content Security Policy|Refused to (connect|execute)|violates the/i.test(msg)) return;
    if (ev.level === 'error' || ev.level === 3) errors.push(msg.slice(0, 200));
  });
  let crashed = false;
  win.webContents.on('render-process-gone', () => { crashed = true; });

  if (win.webContents.isLoading()) await new Promise((r) => win.webContents.once('did-finish-load', r));
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const guard = async (name, fn, optional) => { try { const r = await fn(); add(name, r.ok, r.detail, optional); } catch (e) { add(name, false, e.message, optional); } };

  await guard('page loaded and the bridge to the app exists', async () => ({
    ok: await run("typeof window.api === 'object' && ['query','stats','scanBrowsers','healthRun','findDuplicates','restoreRemoved','moveFolder'].every((k) => typeof window.api[k] === 'function')"),
  }));
  await guard('the page script started and drew the sidebar', async () => ({
    ok: await run("document.querySelectorAll('#nav-main button').length >= 7"),
    detail: errors.length ? `Page errors so far: ${errors.join(' | ')}` : '',
  }));
  await guard('page cannot reach Node or the filesystem', async () => ({ ok: await run("typeof require === 'undefined' && typeof process === 'undefined' && typeof Buffer === 'undefined'") }));
  probing = true;
  await guard('page cannot make web requests', async () => ({ ok: await run("fetch('https://example.com/').then(() => false, () => true)") }));
  await guard('inline script is blocked by the content policy', async () => ({
    ok: await run("new Promise((r) => { const s = document.createElement('script'); s.textContent = 'window.__inline = 1'; document.head.append(s); setTimeout(() => r(window.__inline === undefined), 50); })"),
  }));
  await new Promise((r) => setTimeout(r, 400)); // let the expected CSP messages arrive
  probing = false;
  await guard('browser scan runs end to end', async () => {
    const r = await run("window.api.scanBrowsers().then((x) => ({ ok: true, sources: x.summary.length, errors: x.summary.filter((s) => s.status === 'error').length, total: x.total }), (e) => ({ ok: false, error: String(e.message) }))");
    return { ok: r.ok, detail: r.ok ? `${r.sources} sources, ${r.total} bookmarks, ${r.errors} unreadable` : r.error };
  });
  await guard('every screen opens and shows exactly one view', async () => {
    const out = await run(`(async () => {
      const res = [];
      for (const label of ['Overview', 'All bookmarks', 'Link health', 'Duplicates', 'Removed', 'Settings and backups']) {
        const b = [...document.querySelectorAll('#sidebar button')].find((x) => x.textContent.includes(label));
        if (!b) { res.push(label + ': button missing'); continue; }
        b.click();
        await new Promise((r) => setTimeout(r, 500));
        const shown = [...document.querySelectorAll('main > section')].filter((s) => !s.hidden && s.textContent.trim().length > 0);
        if (shown.length !== 1) res.push(label + ': ' + shown.length + ' views visible');
      }
      return res;
    })()`);
    return { ok: out.length === 0, detail: out.join('; ') };
  });
  for (const c of extraChecks) await guard(c.name, c.run, c.optional);
  await guard('Firefox live database reading available', async () => ({ ok: sqliteAvailable, detail: sqliteAvailable ? '' : 'falls back to Firefox backups' }), true);
  await guard('automatic updates available', async () => {
    try { require('electron-updater'); return { ok: true }; } catch { return { ok: false, detail: 'Not installed. Run: npm install electron-updater (only needed for automatic updates).' }; }
  }, true);
  add('no errors in the page console', errors.length === 0, errors.join(' | '));
  add('page did not crash', !crashed);

  const report = {
    ok: checks.filter((c) => !c.optional).every((c) => c.ok),
    electron: process.versions.electron, node: process.versions.node, platform: `${process.platform} ${process.arch}`, checks,
  };
  try { fs.writeFileSync(path.join(process.cwd(), 'selfcheck-report.json'), JSON.stringify(report, null, 2)); } catch { /* printing is enough */ }
  return report;
}

module.exports = { runSelfCheck };
