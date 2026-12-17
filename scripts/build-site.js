#!/usr/bin/env node
'use strict';
/*
 * Builds the website into site-dist/.
 *   node scripts/build-site.js [--out DIR] [--strict]
 * Environment (all optional):
 *   REPO           owner/name. Defaults to GITHUB_REPOSITORY, then package.json.
 *   SITE_URL       public address of the site. Defaults to the repository's GitHub Pages address.
 *   RELEASES_JSON  path to the JSON from the GitHub releases API. The download table is written into the HTML from it.
 *   BUILD_DATE     YYYY-MM-DD used as the sitemap date (default: today).
 * --strict refuses to build while the repository is still the OWNER/REPO placeholder.
 */
const fs = require('node:fs');
const path = require('node:path');
const R = require('../site/assets/releases.js');
const pkg = require('../package.json');

const ROOT = path.join(__dirname, '..');
const SITE = path.join(ROOT, 'site');
const PLACEHOLDER = 'OWNER/REPO';

const SHOTS = [
  { file: 'overview.png', caption: 'Overview', alt: 'The Overview screen: totals for bookmarks, working, broken and redirected links, and a breakdown by browser. Sample data.' },
  { file: 'library.png', caption: 'Library', alt: 'The library list with search, sorting and the folder tree for each browser. Sample data.' },
  { file: 'link-health.png', caption: 'Link health', alt: 'The Link health screen listing the nine link states with counts and the most recent checks. Sample data.' },
  { file: 'duplicates.png', caption: 'Duplicates', alt: 'The Duplicates screen showing groups of bookmarks that point at the same page, with a Merge button for each. Sample data.' },
];

const PAGES = [
  { src: 'index.html', out: 'index.html', urlPath: '/', root: '', title: 'Bookmark Manager for Windows: One Local Library for Every Browser',
    description: 'Free, open source bookmark manager for Windows. Combine Chrome, Edge and Firefox bookmarks in one local library, find duplicates and broken links. No account.' },
  { src: 'install.html', out: 'install/index.html', urlPath: '/install/', root: '../', title: 'Install Bookmark Manager on Windows: Download, Verify, Set Up',
    description: 'Step-by-step install guide for Bookmark Manager: download, check the checksum, first scan, the optional browser extension, and building from source.' },
  { src: 'privacy.html', out: 'privacy/index.html', urlPath: '/privacy/', root: '../', title: 'Privacy: Bookmark Manager Keeps Your Bookmarks on Your PC',
    description: 'What Bookmark Manager stores, reads and sends. No account, no cloud, no analytics. The only network use is checking your links and looking for updates.' },
  { src: '404.html', out: '404.html', urlPath: '/404.html', root: null, title: 'Page not found | Bookmark Manager', description: 'This page does not exist. Go to the Bookmark Manager home page, downloads, install guide or privacy page.', noindex: true },
];

const esc = R.escapeHtml;
const read = (rel) => fs.readFileSync(path.join(SITE, rel), 'utf8');

function repoFromPackage() {
  const m = String((pkg.repository && pkg.repository.url) || '').match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/);
  return m ? `${m[1]}/${m[2]}` : null;
}
function defaultSiteUrl(repo) {
  const [owner, name] = repo.split('/');
  return name.toLowerCase() === `${owner.toLowerCase()}.github.io` ? `https://${owner.toLowerCase()}.github.io` : `https://${owner.toLowerCase()}.github.io/${name}`;
}
function resolveConfig(env = process.env) {
  const repo = env.REPO || env.GITHUB_REPOSITORY || repoFromPackage() || PLACEHOLDER;
  if (!R.isRepoSlug(repo)) throw new Error(`"${repo}" is not a valid owner/name repository.`);
  const siteUrl = String(env.SITE_URL || defaultSiteUrl(repo)).replace(/\/+$/, '');
  if (!/^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(siteUrl)) throw new Error(`SITE_URL must be an https address, got "${siteUrl}".`);
  return { repo, siteUrl, repoUrl: `https://github.com/${repo}`, releasesUrl: `https://github.com/${repo}/releases`, date: env.BUILD_DATE || new Date().toISOString().slice(0, 10), isPlaceholder: repo === PLACEHOLDER };
}

function pngSize(file) {
  const b = fs.readFileSync(file);
  if (b.length < 24 || b.toString('latin1', 1, 4) !== 'PNG') throw new Error(`${file} is not a PNG`);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}
function findScreenshots() {
  const dir = path.join(SITE, 'assets', 'screenshots');
  return SHOTS.filter((s) => fs.existsSync(path.join(dir, s.file))).map((s) => ({ ...s, ...pngSize(path.join(dir, s.file)) }));
}
function renderScreenshots(shots) {
  if (!shots.length) return '';
  const items = shots.map((s, i) => `<li><figure><img src="assets/screenshots/${esc(s.file)}" alt="${esc(s.alt)}" width="${s.width}" height="${s.height}" ${i === 0 ? 'fetchpriority="low" ' : ''}loading="lazy" decoding="async"><figcaption>${esc(s.caption)}</figcaption></figure></li>`).join('');
  return `<section id="screenshots" class="section alt" aria-labelledby="shots-title"><div class="wrap"><h2 id="shots-title">See it in use</h2><p class="section-lead">Screenshots of the app, using sample data.</p><ul class="shots">${items}</ul></div></section>`;
}

const stripTags = (html) => html.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

function fill(template, vars) {
  let out = template;
  for (let i = 0; i < 4; i++) {
    const next = out.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? vars[k] : m));
    if (next === out) break;
    out = next;
  }
  const left = out.match(/\{\{\w+\}\}/);
  if (left) throw new Error(`Unfilled placeholder ${left[0]}`);
  return out;
}

function renderFaq(faq) {
  return `<div class="faq">${faq.map((f) => `<details><summary>${esc(f.q)}</summary><div class="answer"><p>${f.a}</p></div></details>`).join('')}</div>`;
}

function jsonLd(page, cfg, ctx) {
  const abs = (p) => cfg.siteUrl + p;
  const graph = [];
  if (page.out === 'index.html') {
    const app = {
      '@type': 'SoftwareApplication', '@id': `${abs('/')}#app`, name: 'Bookmark Manager', url: abs('/'), description: page.description,
      applicationCategory: 'UtilitiesApplication', operatingSystem: 'Windows 10, Windows 11', isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }, license: `${cfg.repoUrl}/blob/HEAD/LICENSE`,
      image: abs('/assets/og-image.png'), sameAs: [cfg.repoUrl],
      featureList: ['Finds bookmarks in Chrome, Edge, Firefox and Opera automatically', 'One searchable library with tags, notes and folders', 'Duplicate detection with manual merge', 'Link checking with careful broken-link rules', 'Everything stored locally, no account', 'Automatic backups, import and export'],
    };
    if (ctx.stable) {
      app.softwareVersion = ctx.stable.version;
      app.releaseNotes = ctx.stable.url;
      const inst = ctx.stable.assets.find((a) => a.kind === 'installer');
      if (inst) app.downloadUrl = inst.url;
    }
    if (ctx.shots.length) app.screenshot = ctx.shots.map((s) => abs(`/assets/screenshots/${s.file}`));
    graph.push(app, { '@type': 'WebSite', '@id': `${abs('/')}#site`, name: 'Bookmark Manager', url: abs('/') });
    graph.push({ '@type': 'FAQPage', mainEntity: ctx.faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: stripTags(fill(f.a, ctx.vars)) } })) });
  } else if (!page.noindex) {
    graph.push({ '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: abs('/') },
      { '@type': 'ListItem', position: 2, name: page.out.startsWith('install') ? 'Install guide' : 'Privacy', item: abs(page.urlPath) },
    ] });
  }
  if (!graph.length) return '';
  return `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c')}</script>`;
}

function build(opts = {}) {
  const cfg = opts.config || resolveConfig(opts.env);
  const out = path.resolve(opts.out || path.join(ROOT, 'site-dist'));
  if (opts.strict && (cfg.isPlaceholder || /OWNER/.test(cfg.siteUrl))) {
    throw new Error('The repository is still the placeholder (OWNER/REPO). Run "npm run set-repo -- <owner>/<repo>", or set REPO and SITE_URL.');
  }
  const releasesFile = opts.releasesJson !== undefined ? opts.releasesJson : (opts.env || process.env).RELEASES_JSON;
  const raw = releasesFile && fs.existsSync(releasesFile) ? JSON.parse(fs.readFileSync(releasesFile, 'utf8')) : [];
  const picked = R.pickReleases(R.normalizeReleases(raw, cfg.repo));
  const shots = findScreenshots();
  const faq = JSON.parse(read('faq.json'));
  const layout = read('layout.html');
  const installer = picked.stable && picked.stable.assets.find((a) => a.kind === 'installer');

  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  fs.cpSync(path.join(SITE, 'assets'), path.join(out, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(out, '.nojekyll'), '');

  const written = [];
  for (const page of PAGES) {
    const root = page.root === null ? `${cfg.siteUrl}/` : page.root;
    const vars = {
      root, repo: cfg.repo, repoUrl: cfg.repoUrl, repoName: cfg.repo.split('/')[1], releasesUrl: cfg.releasesUrl, siteUrl: cfg.siteUrl,
      heroHref: installer ? installer.url : '#download', heroAttr: installer ? ' download' : '',
      heroVersion: picked.stable ? ` (${esc(picked.stable.version)})` : '',
    };
    vars.downloads = R.renderDownloads({ repo: cfg.repo, stable: picked.stable, prerelease: picked.prerelease, root });
    vars.faq = renderFaq(faq);
    vars.screenshots = renderScreenshots(shots);
    const body = fill(read(`pages/${page.src}`), vars);
    const canonical = cfg.siteUrl + page.urlPath;
    const html = fill(layout, {
      ...vars, title: esc(page.title), description: esc(page.description), canonical: esc(canonical), robots: page.noindex ? 'noindex,follow' : 'index,follow,max-image-preview:large',
      jsonld: jsonLd(page, cfg, { stable: picked.stable, shots, faq, vars }), content: body,
    });
    const dest = path.join(out, page.out);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, html);
    written.push(page.out);
  }

  const indexable = PAGES.filter((p) => !p.noindex);
  fs.writeFileSync(path.join(out, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${indexable.map((p) => `  <url><loc>${esc(cfg.siteUrl + p.urlPath)}</loc><lastmod>${cfg.date}</lastmod></url>`).join('\n')}\n</urlset>\n`);
  fs.writeFileSync(path.join(out, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${cfg.siteUrl}/sitemap.xml\n`);
  return { out, cfg, picked, shots, written };
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const outIdx = argv.indexOf('--out');
  try {
    const r = build({ out: outIdx >= 0 ? argv[outIdx + 1] : undefined, strict: argv.includes('--strict') });
    console.log(`Built ${r.written.length} pages for ${r.cfg.repo} at ${r.cfg.siteUrl}`);
    console.log(r.picked.stable ? `Latest stable release: ${r.picked.stable.version}` : 'No stable release found: the download section says so.');
    if (r.picked.prerelease) console.log(`Pre-release shown: ${r.picked.prerelease.version}`);
    console.log(`${r.shots.length} screenshot(s) included. Output: ${r.out}`);
  } catch (e) { console.error(e.message); process.exit(1); }
}
module.exports = { build, resolveConfig, defaultSiteUrl, PAGES, SHOTS, stripTags, fill };
