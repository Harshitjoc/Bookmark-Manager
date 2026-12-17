'use strict';
// `npm run screenshots` opens the real app on synthetic sample data (see sampledata.js) and saves what it really shows.
const fs = require('node:fs');
const path = require('node:path');

const VIEWS = [
  { name: 'overview', label: 'Overview' },
  { name: 'library', label: 'All bookmarks' },
  { name: 'link-health', label: 'Link health' },
  { name: 'duplicates', label: 'Duplicates' },
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runScreenshots({ win, outDir = path.join(process.cwd(), 'site', 'assets', 'screenshots') }) {
  fs.mkdirSync(outDir, { recursive: true });
  if (win.webContents.isLoading()) await new Promise((r) => win.webContents.once('did-finish-load', r));
  win.show();
  await sleep(1200); // first render and data load
  const saved = [];
  for (const v of VIEWS) {
    const found = await win.webContents.executeJavaScript(`(async () => {
      const b = [...document.querySelectorAll('#sidebar button')].find((x) => x.textContent.includes(${JSON.stringify(v.label)}));
      if (!b) return false;
      b.click();
      await new Promise((r) => setTimeout(r, 900));
      return true;
    })()`, true);
    if (!found) throw new Error(`Could not find the "${v.label}" button.`);
    const png = (await win.webContents.capturePage()).toPNG();
    const file = path.join(outDir, `${v.name}.png`);
    fs.writeFileSync(file, png);
    saved.push({ file, bytes: png.length });
  }
  return saved;
}

module.exports = { runScreenshots, VIEWS };
