'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseSlug, slugFromRemote, apply, FILES } = require('../scripts/set-repo');
const { verify } = require('../scripts/verify-artifacts');
const { expectedArtifacts } = require('../scripts/lib/artifacts');
const pkg = require('../package.json');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bm-repo-'));

// ---- set-repo ----
test('repository names are parsed and validated', () => {
  assert.deepEqual(parseSlug('octo/bookmarks'), { owner: 'octo', repo: 'bookmarks', slug: 'octo/bookmarks' });
  for (const bad of ['', 'octo', 'a/b/c', 'octo/', '/repo', 'o ct/o', '-a/b', 'a/b c', 'a/<b>']) assert.equal(parseSlug(bad), null, bad);
  assert.equal(slugFromRemote('https://github.com/octo/bookmarks.git\n').slug, 'octo/bookmarks');
  assert.equal(slugFromRemote('git@github.com:octo/book.marks.git').slug, 'octo/book.marks');
  assert.equal(slugFromRemote('https://gitlab.com/octo/x.git'), null);
});

test('set-repo replaces every placeholder, lowercases the Pages host, and can be re-pointed', () => {
  const to = parseSlug('Octo/Bookmarks');
  const text = 'https://github.com/OWNER/REPO and https://OWNER.github.io/REPO/ and "owner": "OWNER", "repo": "REPO"';
  const once = apply(text, to);
  assert.equal(once, 'https://github.com/Octo/Bookmarks and https://octo.github.io/Bookmarks/ and "owner": "Octo", "repo": "Bookmarks"');
  assert.equal(apply(once, parseSlug('new/place'), to), 'https://github.com/new/place and https://new.github.io/place/ and "owner": "new", "repo": "place"');
  assert.equal(apply(once, to), once, 'running it again changes nothing');
});

test('end to end: on a copy of the project, set-repo leaves no placeholder, and the strict site build then works', () => {
  const copy = path.join(tmp(), 'proj');
  fs.cpSync(ROOT, copy, { recursive: true, filter: (src) => !/[\\/](node_modules|dist|site-dist|\.git)([\\/]|$)/.test(src) });
  const run = (args, env = {}) => spawnSync(process.execPath, args, { cwd: copy, encoding: 'utf8', env: { ...process.env, ...env } });
  let r = run(['scripts/set-repo.js', 'octo/bookmarks']);
  assert.equal(r.status, 0, r.stderr);
  for (const f of FILES) {
    const p = path.join(copy, f);
    if (fs.existsSync(p)) assert.doesNotMatch(fs.readFileSync(p, 'utf8'), /OWNER|\bREPO\b(?!-SETTINGS)/, `${f} still has a placeholder`);
  }
  const p2 = JSON.parse(fs.readFileSync(path.join(copy, 'package.json'), 'utf8'));
  assert.deepEqual([p2.repository.url, p2.homepage, p2.bugs.url, p2.build.publish[0]], ['git+https://github.com/octo/bookmarks.git', 'https://octo.github.io/bookmarks/', 'https://github.com/octo/bookmarks/issues', { provider: 'github', owner: 'octo', repo: 'bookmarks' }]);
  // with no REPO in the environment the build now finds the repository from package.json, and --strict accepts it
  const env = { REPO: '', GITHUB_REPOSITORY: '', SITE_URL: '' };
  r = run(['scripts/build-site.js', '--strict', '--out', path.join(copy, 'site-dist')], env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /octo\/bookmarks at https:\/\/octo\.github\.io\/bookmarks/);
  r = run(['scripts/validate-site.js', '--strict', path.join(copy, 'site-dist')], env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(run(['scripts/set-repo.js', 'x/y']).stdout.includes('Nothing to change'), true, 'a second run without --from is a no-op');
  assert.equal(run(['scripts/set-repo.js', 'no good']).status, 1);
});

// ---- release verification ----
function fakeDist(files) {
  const dir = tmp();
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
  return dir;
}
const big = Buffer.alloc(2 * 1024 * 1024, 1);
test('verify-artifacts passes a complete build and rejects anything incomplete', () => {
  const a = expectedArtifacts(pkg.version);
  const full = { [a.installer]: big, [a.portable]: big, [a.blockmap]: 'x'.repeat(40), [a.updater]: `version: ${pkg.version}\nfiles:\n  - url: ${a.installer}\npath: ${a.installer}\n` };
  assert.equal(verify(fakeDist(full)).ok, true);
  for (const missing of Object.keys(full)) {
    const partial = { ...full }; delete partial[missing];
    const r = verify(fakeDist(partial));
    assert.equal(r.ok, false, `${missing} missing`);
    assert.match(r.problems.join(' '), new RegExp(`Missing: ${missing.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  }
  assert.match(verify(fakeDist({ ...full, [a.installer]: 'tiny' })).problems.join(' '), /Too small/);
  assert.match(verify(fakeDist({ ...full, [a.updater]: 'path: Other-Name.exe\n' })).problems.join(' '), /does not mention/);
  assert.equal(verify(fakeDist({ 'Bookmark Manager Setup 0.1.0.exe': big })).ok, false, 'the old default electron-builder name is not accepted');
});

test('the build configuration produces exactly the names the docs and website promise', () => {
  const a = expectedArtifacts('1.2.3');
  assert.equal(a.installer, 'BookmarkManager-Setup-1.2.3-x64.exe');
  assert.equal(a.portable, 'BookmarkManager-1.2.3-win-x64-portable.zip');
  assert.equal(pkg.build.nsis.artifactName, 'BookmarkManager-Setup-${version}-${arch}.${ext}');
  assert.equal(pkg.build.win.artifactName, 'BookmarkManager-${version}-win-${arch}-portable.${ext}');
  assert.ok(pkg.dependencies['electron-updater'], 'auto-update needs electron-updater at run time');
  assert.ok(pkg.devDependencies.electron && pkg.devDependencies['electron-builder']);
  assert.equal(pkg.private, true);
  assert.equal(pkg.license, 'MIT');
  assert.match(read('LICENSE'), /^MIT License/);
});

// ---- documentation ----
const DOCS = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md', 'docs/RELEASING.md', 'docs/REPO-SETTINGS.md', 'docs/EXTENSION.md', '.github/PULL_REQUEST_TEMPLATE.md'];

test('every relative link and image in the documentation points at a real file', () => {
  for (const doc of DOCS) {
    const text = read(doc);
    for (const m of text.matchAll(/(?:\]\(|src=")([^)"\s]+)/g)) {
      const ref = m[1];
      if (/^(https?:|mailto:|#)/.test(ref)) continue;
      const target = path.join(path.dirname(path.join(ROOT, doc)), ref.split('#')[0]);
      assert.ok(fs.existsSync(target), `${doc} links to ${ref}, which does not exist`);
    }
  }
});

test('the documentation tells the truth about the downloads and the pipeline', () => {
  const readme = read('README.md');
  const a = expectedArtifacts('<version>');
  assert.ok(readme.includes(a.installer) && readme.includes(a.portable), 'README names the real installer and portable files');
  assert.doesNotMatch(readme, /\.dmg|\.AppImage|\.deb\b|\.rpm|\.msi\b|winget|chocolatey|scoop|brew /i, 'README offers no format that is not built');
  assert.match(readme, /Not built\. The app is Windows-only today\./);
  for (const wf of fs.readdirSync(path.join(ROOT, '.github/workflows'))) assert.ok(readme.includes(wf), `README documents ${wf}`);
  for (const cmd of ['npm test', 'npm run lint', 'npm run selfcheck', 'npm run dist', 'npm run site:build']) assert.ok(readme.includes(cmd), cmd);
  for (const s of Object.keys(pkg.scripts)) if (/ /.test(s)) assert.fail(s);
  const rel = read('docs/RELEASING.md');
  for (const need of ['git tag v', 'set-repo', 'Pages', 'dry run', 'SHA256SUMS.txt', 'latest.yml', 'draft']) assert.ok(rel.toLowerCase().includes(need.toLowerCase()), `RELEASING.md covers ${need}`);
  const names = Object.keys(pkg.scripts);
  for (const doc of DOCS) for (const m of read(doc).matchAll(/npm run ([\w:-]+)/g)) assert.ok(names.includes(m[1]), `${doc} mentions "npm run ${m[1]}" which does not exist`);
});

test('placeholders are consistent: only OWNER/REPO forms, and only in files set-repo rewrites', () => {
  for (const f of ['README.md', 'SECURITY.md', 'CONTRIBUTING.md', 'docs/RELEASING.md', 'docs/REPO-SETTINGS.md', '.github/ISSUE_TEMPLATE/config.yml', 'package.json']) {
    assert.ok(FILES.includes(f), `${f} has placeholders but is not in set-repo's list`);
  }
  for (const f of DOCS.concat(['package.json'])) assert.doesNotMatch(read(f), /\byour-?(name|username)\/|example\.com\/OWNER|octocat\//, f);
});

test('GitHub templates are well formed', () => {
  const dir = path.join(ROOT, '.github/ISSUE_TEMPLATE');
  const files = fs.readdirSync(dir).sort();
  assert.deepEqual(files, ['bug_report.yml', 'config.yml', 'feature_request.yml']);
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.doesNotMatch(text, /\t/, `${f} contains tabs, which YAML forbids`);
  }
  const bug = fs.readFileSync(path.join(dir, 'bug_report.yml'), 'utf8');
  for (const need of ['name:', 'description:', 'body:', 'required: true', 'type: textarea', 'type: dropdown']) assert.ok(bug.includes(need), need);
  assert.match(fs.readFileSync(path.join(dir, 'config.yml'), 'utf8'), /blank_issues_enabled: false/);
  assert.match(read('.gitattributes'), /eol=lf/);
  assert.match(read('.gitignore'), /node_modules/);
});
