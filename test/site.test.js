'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { build, resolveConfig, defaultSiteUrl } = require('../scripts/build-site');
const { validate, checkContrast, ratio } = require('../scripts/validate-site');
const { trayIconPng } = require('../src/main/icon');
const { expectedArtifacts, isPrerelease } = require('../scripts/lib/artifacts');

const REPO = 'octo/bookmarks';
const ENV = { REPO, SITE_URL: 'https://octo.github.io/bookmarks', BUILD_DATE: '2026-12-15' };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bm-site-'));

function release(version, over = {}) {
  const a = expectedArtifacts(version); const tag = `v${version}`;
  return { tag_name: tag, name: tag, draft: false, prerelease: isPrerelease(version), published_at: '2026-12-10T08:00:00Z', html_url: `https://github.com/${REPO}/releases/tag/${tag}`,
    assets: [a.installer, a.portable, a.blockmap, a.updater, a.checksums].map((name) => ({ name, size: 90e6, browser_download_url: `https://github.com/${REPO}/releases/download/${tag}/${name}` })), ...over };
}
function buildWith(releases, env = ENV, extra = {}) {
  const dir = tmp(); let releasesJson;
  if (releases) { releasesJson = path.join(dir, 'releases.json'); fs.writeFileSync(releasesJson, JSON.stringify(releases)); }
  const out = path.join(dir, 'out');
  const r = build({ out, env, releasesJson: releasesJson || null, ...extra });
  return { ...r, dir: out, read: (rel) => fs.readFileSync(path.join(out, rel), 'utf8') };
}
const ldOf = (html) => JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@graph'];

test('a build with no releases is valid, and the download section is honest about it', () => {
  const b = buildWith(null);
  assert.deepEqual(validate(b.dir).problems, []);
  const html = b.read('index.html');
  assert.match(html, /No release has been published yet/);
  assert.doesNotMatch(html, /releases\/download\//);
  const app = ldOf(html).find((x) => x['@type'] === 'SoftwareApplication');
  assert.equal(app.softwareVersion, undefined);
  assert.equal(app.downloadUrl, undefined);
  assert.match(html, /href="#download" id="hero-download">Download for Windows<\/a>/);
});

test('a build with releases links the real installer everywhere, and tells stable from pre-release', () => {
  const b = buildWith([release('0.3.0-beta.1', { published_at: '2026-12-12T00:00:00Z' }), release('0.2.0'), release('0.1.0', { published_at: '2026-11-01T00:00:00Z' })]);
  assert.deepEqual(validate(b.dir).problems, []);
  const html = b.read('index.html');
  const url = `https://github.com/${REPO}/releases/download/v0.2.0/BookmarkManager-Setup-0.2.0-x64.exe`;
  assert.match(html, new RegExp(`href="${url.replace(/[.\/]/g, '\\$&')}" id="hero-download" download>Download for Windows \\(0\\.2\\.0\\)`));
  assert.match(html, /Latest stable version 0\.2\.0/);
  assert.match(html, /Pre-release 0\.3\.0-beta\.1/);
  assert.match(html, /This is a pre-release/);
  assert.doesNotMatch(html, /Setup-0\.1\.0/, 'older releases are not advertised');
  const app = ldOf(html).find((x) => x['@type'] === 'SoftwareApplication');
  assert.deepEqual([app.softwareVersion, app.downloadUrl], ['0.2.0', url]);
  const links = [...html.matchAll(/href="(https:\/\/github\.com\/[^"]+\/releases\/download\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(links.length >= 4);
  const known = new Set(Object.values(expectedArtifacts('0.2.0')).concat(Object.values(expectedArtifacts('0.3.0-beta.1'))));
  for (const l of links) assert.ok(known.has(l.split('/').pop()), `unknown file linked: ${l}`);
});

test('drafts are never linked, and hostile release data cannot inject anything', () => {
  const evil = release('0.2.0', { name: '<img src=x onerror=alert(1)>', html_url: 'javascript:alert(1)' });
  evil.assets.push({ name: 'BookmarkManager-Setup-9.9.9-x64.exe', size: 1, browser_download_url: 'https://evil.example/x.exe' }, { name: '"><script>alert(1)</script>.exe', size: 1, browser_download_url: `https://github.com/${REPO}/releases/download/v0.2.0/a"><script>alert(1)</script>` });
  const b = buildWith([release('0.9.0', { draft: true }), evil]);
  const html = b.read('index.html');
  assert.deepEqual(validate(b.dir).problems, []);
  assert.doesNotMatch(html, /0\.9\.0|evil\.example|onerror=|<script>alert|javascript:alert/);
});

test('JSON-LD cannot be broken out of by release or FAQ text', () => {
  const b = buildWith([release('0.2.0', { tag_name: 'v0.2.0' })]);
  for (const m of b.read('index.html').matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) assert.doesNotMatch(m[1], /<\/script|<!--/i);
});

test('repository placeholders: allowed while developing, refused by --strict, replaced by real values', () => {
  const dev = buildWith(null, { BUILD_DATE: '2026-12-15' }, { env: { BUILD_DATE: '2026-12-15' } });
  assert.match(dev.read('index.html'), /OWNER/);
  assert.throws(() => build({ out: tmp(), strict: true, env: { BUILD_DATE: '2026-12-15' } }), /still the placeholder/);
  const real = buildWith(null, ENV, { strict: true });
  assert.doesNotMatch(real.read('index.html'), /OWNER|REPO\b/);
  assert.deepEqual(validate(real.dir, { strict: true }).problems, []);
  assert.ok(validate(dev.dir, { strict: true }).problems.some((p) => /placeholder/.test(p)));
});

test('site addresses: project page, user page, and a custom domain', () => {
  assert.equal(defaultSiteUrl('Octo/Bookmarks'), 'https://octo.github.io/Bookmarks');
  assert.equal(defaultSiteUrl('octo/octo.github.io'), 'https://octo.github.io');
  assert.equal(resolveConfig({ REPO, SITE_URL: 'https://bookmarks.example.org/' }).siteUrl, 'https://bookmarks.example.org');
  assert.throws(() => resolveConfig({ REPO, SITE_URL: 'http://insecure.example' }), /https/);
  assert.throws(() => resolveConfig({ REPO: 'not a repo' }), /valid owner\/name/);
  const b = buildWith(null, { REPO, SITE_URL: 'https://bookmarks.example.org', BUILD_DATE: '2026-12-15' });
  assert.deepEqual(validate(b.dir).problems, []);
  assert.match(b.read('index.html'), /rel="canonical" href="https:\/\/bookmarks\.example\.org\/"/);
  assert.match(b.read('sitemap.xml'), /<loc>https:\/\/bookmarks\.example\.org\/install\/<\/loc>/);
});

test('SEO files: sitemap lists only indexable pages, robots points at it, 404 is noindex', () => {
  const b = buildWith(null);
  const sm = b.read('sitemap.xml');
  assert.deepEqual([...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]), [`${ENV.SITE_URL}/`, `${ENV.SITE_URL}/install/`, `${ENV.SITE_URL}/privacy/`]);
  assert.match(sm, /<lastmod>2026-12-15<\/lastmod>/);
  assert.equal(b.read('robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${ENV.SITE_URL}/sitemap.xml\n`);
  assert.match(b.read('404.html'), /name="robots" content="noindex,follow"/);
  assert.ok(fs.existsSync(path.join(b.dir, '.nojekyll')));
  const titles = ['index.html', 'install/index.html', 'privacy/index.html'].map((f) => b.read(f).match(/<title>(.*?)<\/title>/)[1]);
  assert.equal(new Set(titles).size, 3, 'every page has its own title');
  const descs = ['index.html', 'install/index.html', 'privacy/index.html'].map((f) => b.read(f).match(/name="description" content="([^"]*)"/)[1]);
  assert.equal(new Set(descs).size, 3);
});

test('the 404 page works from any depth because it uses absolute addresses', () => {
  const html = buildWith(null).read('404.html');
  assert.match(html, /href="https:\/\/octo\.github\.io\/bookmarks\/assets\/styles\.css"/);
  assert.match(html, /href="https:\/\/octo\.github\.io\/bookmarks\/install\/"/);
  assert.doesNotMatch(html, /href="(?!https:|#|mailto:)[^"]*"/);
});

test('content: the keyword is natural, claims are the true ones, and nothing is promised that is not built', () => {
  const html = buildWith(null).read('index.html');
  const text = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const words = text.split(' ').length;
  const density = (text.match(/bookmark/gi) || []).length / words;
  assert.ok(density < 0.06, `keyword density ${(density * 100).toFixed(1)}% looks stuffed`);
  assert.match(html, /<h1[^>]*>One local library for the bookmarks in every browser<\/h1>/);
  for (const must of ['Chrome', 'Edge', 'Firefox', 'duplicate', 'Windows 10', 'No account', 'MIT']) assert.match(text, new RegExp(must, 'i'));
  for (const never of [/\.dmg|\.AppImage|\.deb\b|\.rpm|\.msi\b|winget|chocolatey|scoop|homebrew|snap\b/i, /aggregateRating|\d+ ?stars|trusted by|millions|award/i, /macOS (version|build) (is )?available/i]) {
    assert.doesNotMatch(text, never, String(never));
  }
  assert.match(text, /not tested yet/i, 'untested browsers are labelled as untested');
  assert.match(text, /not code-signed yet/i);
});

test('the design is responsive and accessible in the CSS itself', () => {
  const css = fs.readFileSync(path.join(__dirname, '../site/assets/styles.css'), 'utf8');
  assert.match(css, /@media \(max-width: 62rem\)/);
  assert.match(css, /@media \(max-width: 40rem\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation: none/);
  assert.match(css, /@media \(forced-colors: active\)/);
  assert.match(css, /:focus-visible \{[^}]*outline: 3px/);
  assert.match(css, /\.table-scroll \{ overflow-x: auto; \}/);
  assert.match(css, /\.shelf \{[^}]*aspect-ratio/, 'the hero art reserves its space, so nothing shifts as it loads');
  assert.doesNotMatch(css, /\.nav \{ display: none/, 'navigation is never removed on small screens');
  assert.match(css, /\.sr-only/);
  const html = buildWith(null).read('index.html');
  assert.equal((html.match(/<div class="table-scroll">/g) || []).length, (html.match(/<table/g) || []).length, 'every table scrolls inside its own box');
  assert.match(html, /<div class="shelf" aria-hidden="true">/, 'decorative art is hidden from screen readers');
});

test('colors meet WCAG AA contrast in both themes, computed from the real CSS', () => {
  const css = fs.readFileSync(path.join(__dirname, '../site/assets/styles.css'), 'utf8');
  assert.deepEqual(checkContrast(css), []);
  assert.ok(ratio('#000000', '#ffffff') > 20.9 && ratio('#777777', '#ffffff') < 4.5, 'the ratio function itself is right');
  assert.ok(checkContrast(css.replace('--ink2: #3a5262', '--ink2: #9aa9b4')).some((p) => /ink2 on paper/.test(p)));
  assert.ok(checkContrast(css.replace('--amber: #f0b35c', '--amber: #7a5a2a')).some((p) => /amber/.test(p) && /dark/.test(p)));
  assert.ok(checkContrast(css.replace('--teal: #5cc0dc; --teal-ink: #06222b; --teal-soft: #17343d; --red: #ff9a94; --amber: #f0b35c; --moss: #7fd19a; --rule: #7a4a47;\n    --shadow', '--teal: #5cc0dc; --teal-ink: #06222b; --teal-soft: #17343d; --red: #ff9a94; --amber: #f0b35c; --moss: #7fd19a; --rule: #7a4a47;\n    --shadow').replace(/(prefers-color-scheme: dark\) \{\n  :root:not\(\[data-theme="light"\]\) \{\n    --paper: )#0e171e/, '$1#101010')).some((p) => /theme drift/.test(p)));
});

test('screenshots appear only when real files exist, with true dimensions', () => {
  const dir = path.join(__dirname, '../site/assets/screenshots');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'overview.png');
  fs.writeFileSync(file, trayIconPng(64));
  try {
    const b = buildWith(null);
    const html = b.read('index.html');
    assert.match(html, /<img src="assets\/screenshots\/overview\.png" alt="[^"]*Sample data\." width="64" height="64" [^>]*loading="lazy"/);
    assert.equal((html.match(/<img /g) || []).length, 1, 'only the screenshots that exist are shown');
    assert.deepEqual(validate(b.dir).problems, []);
    assert.deepEqual(ldOf(html).find((x) => x['@type'] === 'SoftwareApplication').screenshot, [`${ENV.SITE_URL}/assets/screenshots/overview.png`]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.doesNotMatch(buildWith(null).read('index.html'), /id="screenshots"/);
});

// ---- The validator must fail when the site is broken ----
function mutate(rel, edit, expectRe) {
  const b = buildWith([release('0.2.0')]);
  const p = path.join(b.dir, rel);
  const before = fs.readFileSync(p, 'utf8');
  const after = edit(before);
  assert.notEqual(after, before, `the edit changed nothing in ${rel}`);
  fs.writeFileSync(p, after);
  const problems = validate(b.dir).problems;
  assert.ok(problems.some((x) => expectRe.test(x)), `expected a problem matching ${expectRe} but got: ${problems.join(' | ') || 'none'}`);
}
test('the validator catches broken pages', () => {
  mutate('index.html', (h) => h.replace('<h2 id="faq-title">', '<h4 id="faq-title">').replace('</h2>\n    <div class="faq">', '</h4>\n    <div class="faq">'), /heading level jumps|heading/);
  mutate('index.html', (h) => h.replace('href="install/#verify"', 'href="install/#nope"'), /broken anchor/);
  mutate('index.html', (h) => h.replace('href="install/"', 'href="installl/"'), /broken link/);
  mutate('index.html', (h) => h.replace('<body ', '<body style="color:red" '), /inline style/);
  mutate('index.html', (h) => h.replace('id="features"', 'id="faq"'), /duplicate id/);
  mutate('index.html', (h) => h.replace(/<link rel="canonical" href="[^"]+">/, '<link rel="canonical" href="https://elsewhere.example/">'), /canonical/);
  mutate('index.html', (h) => h.replace('href="https://github.com/octo/bookmarks"', 'href="http://github.com/octo/bookmarks"'), /non-https/);
  mutate('index.html', (h) => h.replace('href="https://github.com/octo/bookmarks"', 'href="https://tracker.example/x"'), /unexpected host/);
  mutate('index.html', (h) => h.replace('<summary>Is Bookmark Manager free?</summary>', '<summary>Is it free?</summary>'), /FAQ structured data/);
  mutate('index.html', (h) => h.replace(/"softwareVersion":"0\.2\.0"/, '"softwareVersion":"9.9.9"'), /version differs/);
  mutate('index.html', (h) => h.replace('<title>Bookmark Manager for Windows: One Local Library for Every Browser</title>', '<title>Hi</title>'), /title is/);
  mutate('index.html', (h) => h.replace('<script src="assets/site.js" defer></script>', '<script>alert(1)</script>'), /inline script/);
  mutate('index.html', (h) => h.replace('id="theme-toggle"', 'id="renamed"'), /site\.js expects/);
  mutate('index.html', (h) => h.replace(/<button class="theme" type="button"/, '<button class="theme"'), /no type/);
  mutate('index.html', (h) => h.replace(/<a class="skip" href="#main">/, '<a class="skip" href="#top">'), /skip link/);
  mutate('index.html', (h) => h.replace(/class="btn btn-primary" href="https:\/\/github\.com\/octo\/bookmarks\/releases\/download\/v0\.2\.0\/BookmarkManager-Setup-0\.2\.0-x64\.exe" download/, 'class="btn btn-primary" href="https://github.com/octo/bookmarks/blob/main/x.exe" download'), /not point at a GitHub release file/);
  mutate('sitemap.xml', (x) => x.replace('/privacy/', '/nowhere/'), /missing from the sitemap/);
  mutate('robots.txt', (x) => x.replace(/Sitemap:.*/, ''), /Sitemap line/);
  mutate('assets/styles.css', (c) => c.replace('--ink2: #3a5262', '--ink2: #9aa9b4'), /contrast/);
  mutate('assets/site.js', (c) => `${c}\nvar x = eval('1');`, /eval/);
  mutate('assets/styles.css', (c) => c.replace('.skip:focus { top: .75rem; }', '.skip:focus { top: .75rem; '), /unbalanced braces/);
  mutate('assets/styles.css', (c) => `@import url(https://fonts.example/x.css);\n${c}`, /outside the site/);
  mutate('install/index.html', (h) => h.replace(/<h1 id="page-title">[\s\S]*?<\/h1>/, '<h1 id="page-title">A</h1><h1>B</h1>'), /exactly one h1/);
  mutate('privacy/index.html', (h) => h.replace(/<caption class="sr-only">[\s\S]*?<\/caption>/, ''), /no caption/);
});
