#!/usr/bin/env node
'use strict';
// Assembles extension/dist/chromium and extension/dist/firefox from extension/src. `--check` verifies the committed output is current.
const fs = require('node:fs');
const path = require('node:path');
const { trayIconPng } = require('../src/main/icon');

const root = path.join(__dirname, '..', 'extension');
const key = JSON.parse(fs.readFileSync(path.join(root, 'key.json'), 'utf8'));
const SRC_FILES = ['background.js', 'popup.html', 'popup.css', 'popup.js'];

function build() {
  const out = new Map();
  for (const target of ['chromium', 'firefox']) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, `manifest.${target}.json`), 'utf8'));
    if (target === 'chromium') manifest.key = key.publicKey; // fixed key => fixed extension ID
    out.set(`${target}/manifest.json`, Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
    for (const f of SRC_FILES) out.set(`${target}/${f}`, fs.readFileSync(path.join(root, 'src', f)));
    for (const size of [16, 32, 48, 128]) out.set(`${target}/icons/${size}.png`, trayIconPng(size));
  }
  return out;
}

function write(files) {
  const dist = path.join(root, 'dist');
  fs.rmSync(dist, { recursive: true, force: true });
  for (const [rel, data] of files) {
    const p = path.join(dist, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data);
  }
}

function check(files) {
  const bad = [];
  for (const [rel, data] of files) {
    const p = path.join(root, 'dist', rel);
    if (!fs.existsSync(p) || !fs.readFileSync(p).equals(data)) bad.push(rel);
  }
  return bad;
}

if (require.main === module) {
  const files = build();
  if (process.argv.includes('--check')) {
    const bad = check(files);
    if (bad.length) { console.error('Out of date:', bad.join(', ')); process.exit(1); }
    console.log('extension/dist is up to date.');
  } else { write(files); console.log(`Built ${files.size} files into extension/dist.`); }
}
module.exports = { build, check };
