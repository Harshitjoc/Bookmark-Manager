'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../site/assets/releases.js');
const { expectedArtifacts, isPrerelease } = require('../scripts/lib/artifacts');

const REPO = 'octo/bookmarks';
const dl = (tag, name) => `https://github.com/${REPO}/releases/download/${tag}/${name}`;
function release(version, over = {}) {
  const a = expectedArtifacts(version);
  const tag = `v${version}`;
  return {
    tag_name: tag, name: `Bookmark Manager ${version}`, draft: false, prerelease: isPrerelease(version), published_at: '2026-12-10T08:00:00Z',
    html_url: `https://github.com/${REPO}/releases/tag/${tag}`,
    assets: [a.installer, a.portable, a.blockmap, a.updater, a.checksums].map((name, i) => ({ name, size: 90e6 + i, browser_download_url: dl(tag, name) })),
    ...over,
  };
}

test('the names the build produces are exactly the names the website recognizes', () => {
  for (const v of ['0.1.0', '1.2.3', '0.2.0-beta.1', '10.20.30-rc.2+build.5']) {
    const a = expectedArtifacts(v);
    assert.deepEqual(R.classifyAsset(a.installer), { kind: 'installer', version: v, arch: 'x64' }, a.installer);
    assert.deepEqual(R.classifyAsset(a.portable), { kind: 'portable', version: v, arch: 'x64' }, a.portable);
    assert.equal(R.classifyAsset(a.blockmap).kind, 'blockmap');
    assert.equal(R.classifyAsset(a.updater).kind, 'updater');
    assert.equal(R.classifyAsset(a.checksums).kind, 'checksums');
  }
  for (const other of ['Bookmark.Manager.Setup.0.1.0.exe', 'BookmarkManager-Setup-0.1.0-arm64.exe', 'BookmarkManager-Setup-0.1.0-x64.msi', 'notes.txt', '']) {
    assert.equal(R.classifyAsset(other).kind, 'other', other);
  }
});

test('stable and pre-release are told apart, and a pre-release only shows when it is newer', () => {
  const list = R.normalizeReleases([
    release('0.3.0-beta.1', { published_at: '2026-12-12T00:00:00Z' }), release('0.2.0', { published_at: '2026-12-10T00:00:00Z' }), release('0.1.0', { published_at: '2026-11-01T00:00:00Z' }),
  ], REPO);
  assert.deepEqual(list.map((r) => r.version), ['0.3.0-beta.1', '0.2.0', '0.1.0']);
  const { stable, prerelease } = R.pickReleases(list);
  assert.equal(stable.version, '0.2.0');
  assert.equal(prerelease.version, '0.3.0-beta.1');
  const older = R.pickReleases(R.normalizeReleases([release('0.2.0'), release('0.1.0-beta.1', { published_at: '2026-01-01T00:00:00Z' })], REPO));
  assert.equal(older.prerelease, null, 'an old pre-release is not advertised');
  const onlyPre = R.pickReleases(R.normalizeReleases([release('0.1.0-beta.1')], REPO));
  assert.deepEqual([onlyPre.stable, onlyPre.prerelease.version], [null, '0.1.0-beta.1']);
});

test('drafts, junk, and links to other repositories are dropped', () => {
  const evil = release('0.4.0');
  evil.assets.push({ name: 'BookmarkManager-Setup-0.4.0-x64.exe', size: 1, browser_download_url: 'https://evil.example/BookmarkManager-Setup-0.4.0-x64.exe' });
  evil.assets.push({ name: 'x.exe', size: 1, browser_download_url: 'https://github.com/other/repo/releases/download/v1/x.exe' });
  evil.assets.push({ name: 'y.exe', size: 1, browser_download_url: `https://github.com/${REPO}/releases/download/v1/../../x.exe` });
  evil.assets.push({ name: 'z.exe', size: 1, browser_download_url: `https://github.com/${REPO}/releases/download/v1/a"onmouseover="x` });
  evil.assets.push(null, 5, { name: 5 });
  evil.html_url = 'javascript:alert(1)';
  const list = R.normalizeReleases([release('0.5.0', { draft: true }), evil, null, 'x', { tag_name: 5 }], REPO);
  assert.equal(list.length, 1);
  assert.equal(list[0].assets.length, 5, 'only this repository\'s own release downloads survive');
  assert.equal(list[0].url, `https://github.com/${REPO}/releases`, 'a bad release link falls back to the releases page');
  assert.deepEqual(R.normalizeReleases('nope', REPO), []);
  const bad = R.normalizeReleases([release('0.1.0')], 'not a slug')[0];
  assert.deepEqual([bad.assets.length, bad.url], [0, 'https://github.com/not a slug/releases']);   // an invalid repository name links to nothing
});

test('rendering escapes everything GitHub supplies', () => {
  const r = release('0.1.0', { name: '<img src=x onerror=alert(1)>', tag_name: 'v0.1.0"><script>alert(1)</script>' });
  r.html_url = `https://github.com/${REPO}/releases/tag/v0.1.0`;
  r.assets = r.assets.map((a) => ({ ...a, browser_download_url: a.browser_download_url.replace('/v0.1.0/', '/v0.1.0/') }));
  const html = R.renderDownloads({ repo: REPO, ...R.pickReleases(R.normalizeReleases([r], REPO)) });
  assert.doesNotMatch(html, /<script|onerror=|<img/i);
  assert.match(html, /&lt;\/script&gt;|&quot;&gt;&lt;script/);
});

test('the table shows real links, sizes, dates, and honest missing/not-built states', () => {
  const html = R.renderDownloads({ repo: REPO, ...R.pickReleases(R.normalizeReleases([release('0.2.0')], REPO)) });
  assert.match(html, /Latest stable version 0\.2\.0/);
  assert.match(html, new RegExp(`href="${dl('v0.2.0', 'BookmarkManager-Setup-0.2.0-x64.exe').replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&')}"`));
  assert.match(html, /Download \.exe \(85\.\d MB\)/);
  assert.match(html, /<time datetime="2026-12-10T08:00:00.000Z">10 Dec 2026<\/time>/);
  assert.match(html, /SHA256SUMS\.txt/);
  assert.match(html, /Not available<\/h3>/);
  for (const n of R.NOT_BUILT) assert.ok(html.includes(n.os));
  assert.doesNotMatch(html, /\.dmg|\.AppImage|\.deb|\.rpm|\.msi/);          // formats this project does not make are never offered

  const noPortable = release('0.2.0'); noPortable.assets = noPortable.assets.filter((a) => a.kind !== 'portable' && !/portable/.test(a.name));
  const h2 = R.renderDownloads({ repo: REPO, ...R.pickReleases(R.normalizeReleases([noPortable], REPO)) });
  assert.match(h2, /Not part of this release\. The build is missing\./);
  const noSums = release('0.2.0'); noSums.assets = noSums.assets.filter((a) => a.name !== 'SHA256SUMS.txt');
  assert.match(R.renderDownloads({ repo: REPO, ...R.pickReleases(R.normalizeReleases([noSums], REPO)) }), /no checksum file/);
});

test('with no release, nothing is linked for download', () => {
  const html = R.renderDownloads({ repo: REPO, stable: null, prerelease: null });
  assert.match(html, /No release has been published yet/);
  assert.doesNotMatch(html, /releases\/download|class="btn/);
});

test('a pre-release gets a clear warning and its own block', () => {
  const html = R.renderDownloads({ repo: REPO, ...R.pickReleases(R.normalizeReleases([release('0.3.0-beta.1'), release('0.2.0', { published_at: '2026-12-01T00:00:00Z' })], REPO)) });
  assert.match(html, /Pre-release 0\.3\.0-beta\.1/);
  assert.match(html, /This is a pre-release\. It may have bugs/);
  assert.match(html, /Latest stable version 0\.2\.0/);
});

test('size and date formatting are deterministic', () => {
  assert.equal(R.formatSize(94371840), '90.0 MB');
  assert.equal(R.formatSize(0), '');
  assert.equal(R.formatDate('2026-01-05T23:59:59Z'), '5 Jan 2026');
  assert.equal(R.formatDate('garbage'), '');
});

test('internal links follow the page depth', () => {
  const m = { repo: REPO, ...R.pickReleases(R.normalizeReleases([release('0.2.0')], REPO)) };
  assert.match(R.renderDownloads({ ...m, root: '../' }), /href="\.\.\/install\/#verify"/);
  assert.match(R.renderDownloads({ ...m }), /href="install\/#verify"/);
});
