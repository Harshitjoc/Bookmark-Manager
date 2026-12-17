'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const script = path.join(__dirname, '../scripts/lint-workflows.py');
const realDir = path.join(__dirname, '../.github/workflows');

function lint(dir) {
  const r = spawnSync('python3', [script, dir], { encoding: 'utf8' });
  if (r.error || r.status === 3) return null; // no python, or no PyYAML: skip rather than fail
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
const available = lint(realDir) !== null;
const opts = { skip: !available && 'python3 with PyYAML is not installed' };

test('the real workflows pass every rule', opts, () => {
  assert.deepEqual(lint(realDir), []);
});

function mutated(file, edit) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-wf-'));
  for (const f of fs.readdirSync(realDir)) fs.copyFileSync(path.join(realDir, f), path.join(dir, f));
  const p = path.join(dir, file);
  const before = fs.readFileSync(p, 'utf8');
  const after = edit(before);
  assert.notEqual(after, before, `the edit changed nothing in ${file}`);
  fs.writeFileSync(p, after);
  return lint(dir);
}
const cases = [
  ['release.yml', (s) => s.replace('permissions:\n  contents: read\n\n# Never', 'permissions: write-all\n\n# Never'), /top-level permissions/],
  ['ci.yml', (s) => s.replace('run: npm run lint', 'run: echo "${{ github.event.pull_request.title }}"'), /script injection/],
  ['ci.yml', (s) => s.replace('actions/checkout@v4', 'actions/checkout@main'), /pinned|moving branch/],
  ['ci.yml', (s) => s.replace('  pull_request:\n', '  pull_request_target:\n'), /pull_request_target/],
  ['release.yml', (s) => s.replace('--draft --verify-tag', '--verify-tag'), /draft/],
  ['release.yml', (s) => s.replace(/      - name: Check the draft has every file[\s\S]*?diff expected\.txt uploaded\.txt\n\n/, ''), /verify the draft holds every file/],
  ['release.yml', (s) => s.replace("if: ${{ github.event_name == 'push' }}", 'if: ${{ true }}'), /real tag push/],
  ['release.yml', (s) => s.replace('needs: [verify, build]', 'needs: [verify]'), /depend on verify and build/],
  ['ci.yml', (s) => s.replace('    needs: [test, site]\n', '    needs: [test, site]\n    permissions:\n      contents: write\n'), /allow-list/],
  ['ci.yml', (s) => s.replace('npm run lint', 'npm run nonexistent'), /does not define/],
  ['release.yml', (s) => s.replace('          if-no-files-found: error\n          retention-days: 7', '          retention-days: 7'), /if-no-files-found/],
  ['release.yml', (s) => s.replace("['v[0-9]+.[0-9]+.[0-9]+*']", "['v*']"), /wrongly matches/],
  ['ci.yml', (s) => s.replace('    runs-on: ubuntu-latest\n    timeout-minutes: 10\n    steps:', '    runs-on: ubuntu-latest\n    steps:'), /timeout-minutes/],
  ['ci.yml', (s) => s.replace('          cache:', '          token: ${{ secrets.NPM_TOKEN }}\n          cache:'), /secrets/],
  ['pages.yml', (s) => s.replace('concurrency:\n  group: pages\n  cancel-in-progress: false\n', ''), /concurrency/],
  ['pages.yml', (s) => s.replace('      pages: write # publish the site\n', '      pages: write # publish the site\n      contents: write\n'), /permissions/],
  ['ci.yml', (s) => s.replace('os: [ubuntu-latest, windows-latest]', 'os: [ubuntu-latest]'), /both ubuntu and windows/],
  ['release.yml', (s) => s.replace(/      - name: Remove the draft if anything above failed[\s\S]*$/, ''), /failure\(\)|isDraft/],
  ['release.yml', (s) => s.replace('git merge-base --is-ancestor', 'true #'), /default branch/],
  ['pages.yml', (s) => s.replace('npm run site:build -- --strict', 'npm run site:build'), /--strict/],
];
for (const [file, edit, re] of cases) {
  test(`linter catches: ${re} (${file})`, opts, () => {
    const problems = mutated(file, edit);
    assert.ok(problems.some((p) => re.test(p)), `expected a problem matching ${re}, got: ${JSON.stringify(problems)}`);
  });
}

test('release files and the website agree on file names, and the workflow ships exactly those', () => {
  const { expectedArtifacts } = require('../scripts/lib/artifacts');
  const a = expectedArtifacts('1.2.3');
  const yml = fs.readFileSync(path.join(realDir, 'release.yml'), 'utf8');
  assert.match(a.installer, /\.exe$/); assert.match(a.portable, /\.zip$/);
  for (const ext of ['dist/*.exe', 'dist/*.zip', 'dist/*.blockmap', 'dist/latest.yml']) assert.ok(yml.includes(ext), ext);
  const notes = fs.readFileSync(path.join(__dirname, '../.github/release-notes-header.md'), 'utf8');
  assert.ok(notes.includes('BookmarkManager-Setup-<version>-x64.exe') && notes.includes('BookmarkManager-<version>-win-x64-portable.zip'), 'release notes describe the real file names');
  const pkg = require('../package.json');
  assert.deepEqual(pkg.build.win.target.map((t) => `${t.target}:${t.arch}`), ['nsis:x64', 'zip:x64'], 'exactly the targets the website and checks expect');
});
