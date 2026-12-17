#!/usr/bin/env node
'use strict';
// "Lint" for a project with no linter dependency: every JavaScript file must at least parse.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOTS = ['src', 'scripts', 'extension/src', 'site/assets', 'test'];
const root = path.join(__dirname, '..');

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name.endsWith('.js')) yield p;
  }
}

let bad = 0; let count = 0;
for (const r of ROOTS) {
  const dir = path.join(root, r);
  if (!fs.existsSync(dir)) continue;
  for (const file of walk(dir)) {
    count++;
    const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (res.status !== 0) { bad++; console.error(`Syntax error in ${path.relative(root, file)}\n${res.stderr}`); }
  }
}
console.log(`${count} JavaScript files checked, ${bad} with errors.`);
process.exit(bad ? 1 : 0);
