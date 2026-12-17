#!/usr/bin/env node
'use strict';
// One-time setup: replaces the OWNER/REPO placeholders with your real GitHub repository.
//   npm run set-repo -- <owner>/<repo>
//   npm run set-repo            (reads it from `git remote origin`)
// To change it later: npm run set-repo -- new-owner/new-repo --from old-owner/old-repo
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const FILES = ['README.md', 'package.json', 'SECURITY.md', 'CONTRIBUTING.md', 'docs/RELEASING.md', 'docs/REPO-SETTINGS.md', 'docs/EXTENSION.md', '.github/ISSUE_TEMPLATE/config.yml', '.github/release.yml'];
const SLUG = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/;

function parseSlug(text) {
  const m = String(text).trim().match(SLUG);
  return m ? { owner: m[1], repo: m[2], slug: `${m[1]}/${m[2]}` } : null;
}
function slugFromRemote(url) {
  const m = String(url).trim().match(/github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?$/);
  return m ? parseSlug(`${m[1]}/${m[2]}`) : null;
}

/** Replaces the placeholders in text. `from` is the slug currently in the files (the placeholder by default). */
function apply(text, to, from = { owner: 'OWNER', repo: 'REPO', slug: 'OWNER/REPO' }) {
  const pagesFrom = from.owner === 'OWNER' ? 'OWNER.github.io/REPO' : `${from.owner.toLowerCase()}.github.io/${from.repo}`;
  return text
    .split(pagesFrom).join(`${to.owner.toLowerCase()}.github.io/${to.repo}`) // Pages host names are lower case
    .split(from.slug).join(to.slug)
    .split(`cd ${from.repo}`).join(`cd ${to.repo}`) // the folder name in the clone instructions
    .replace(from.owner === 'OWNER' ? /"owner": "OWNER"/g : new RegExp(`"owner": "${from.owner}"`, 'g'), `"owner": "${to.owner}"`)
    .replace(from.repo === 'REPO' ? /"repo": "REPO"/g : new RegExp(`"repo": "${from.repo.replace(/\./g, '\\.')}"`, 'g'), `"repo": "${to.repo}"`);
}

function run(argv) {
  const args = argv.filter((a) => !a.startsWith('--'));
  const fromIdx = argv.indexOf('--from');
  const from = fromIdx >= 0 ? parseSlug(argv[fromIdx + 1]) : undefined;
  let to = args[0] && args[0] !== (fromIdx >= 0 ? argv[fromIdx + 1] : null) ? parseSlug(args[0]) : null;
  if (!to) {
    try { to = slugFromRemote(execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); } catch { /* no remote */ }
  }
  if (!to) { console.error('Give the repository as owner/name, for example: npm run set-repo -- octocat/bookmark-manager'); return 1; }
  let changed = 0;
  for (const rel of FILES) {
    const p = path.join(root, rel);
    if (!fs.existsSync(p)) continue;
    const before = fs.readFileSync(p, 'utf8');
    const after = apply(before, to, from);
    if (after !== before) { fs.writeFileSync(p, after); changed++; console.log(`updated ${rel}`); }
  }
  console.log(changed ? `Done. The project now points at github.com/${to.slug}.` : 'Nothing to change (already set, or use --from to replace an earlier value).');
  return 0;
}

if (require.main === module) process.exit(run(process.argv.slice(2)));
module.exports = { parseSlug, slugFromRemote, apply, FILES, SLUG };
