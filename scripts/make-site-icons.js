#!/usr/bin/env node
'use strict';
// Writes the site's icon files from the same generator the app uses, so branding stays identical.
const fs = require('node:fs');
const path = require('node:path');
const { trayIconPng } = require('../src/main/icon');

const out = path.join(__dirname, '..', 'site', 'assets');
fs.mkdirSync(out, { recursive: true });
const files = {
  'favicon-32.png': trayIconPng(32),
  'apple-touch-icon.png': trayIconPng(180, { fullBleed: true }), // iOS fills transparent corners with black
  'icon-192.png': trayIconPng(192),
  'icon-512.png': trayIconPng(512),
  'icon-maskable-512.png': trayIconPng(512, { fullBleed: true }),
};
for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(out, name), data);
const svg = (rx) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" role="img" aria-label="Bookmark Manager"><rect width="100" height="100" rx="${rx}" fill="#0a6b86"/><polygon points="34,20 66,20 66,75.8 50,58 34,75.8" fill="#fff"/></svg>\n`;
fs.writeFileSync(path.join(out, 'favicon.svg'), svg(22));
fs.writeFileSync(path.join(out, 'logo.svg'), svg(22));
console.log('Wrote', Object.keys(files).length + 2, 'icon files to site/assets');
