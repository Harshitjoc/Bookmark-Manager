#!/usr/bin/env node
'use strict';
// Run after electron-builder. Fails (so nothing gets published) unless every expected file exists and looks sane.
const fs = require('node:fs');
const path = require('node:path');
const pkg = require('../package.json');
const { expectedArtifacts } = require('./lib/artifacts');

function verify(dir, version = pkg.version) {
  const want = expectedArtifacts(version);
  const problems = []; const found = [];
  const check = (name, minBytes) => {
    const p = path.join(dir, name);
    if (!fs.existsSync(p)) { problems.push(`Missing: ${name}`); return; }
    const size = fs.statSync(p).size;
    if (size < minBytes) problems.push(`Too small (${size} bytes): ${name}`);
    else found.push({ name, size });
  };
  check(want.installer, 1024 * 1024);
  check(want.portable, 1024 * 1024);
  check(want.blockmap, 16);
  check(want.updater, 16);
  const yml = path.join(dir, want.updater);
  if (fs.existsSync(yml) && !fs.readFileSync(yml, 'utf8').includes(want.installer)) {
    problems.push(`${want.updater} does not mention ${want.installer}; automatic updates would not find the installer.`);
  }
  return { ok: problems.length === 0, problems, found, want };
}

if (require.main === module) {
  const dir = path.resolve(process.argv[2] || 'dist');
  const r = verify(dir);
  for (const f of r.found) console.log(`ok       ${f.name}  (${(f.size / 1048576).toFixed(1)} MB)`);
  for (const p of r.problems) console.error(`PROBLEM  ${p}`);
  if (!r.ok) {
    console.error(`\nThe build in ${dir} is incomplete, so it must not be released.`);
    try { console.error('Files present:', fs.readdirSync(dir).join(', ')); } catch { /* no directory */ }
    process.exit(1);
  }
}
module.exports = { verify };
