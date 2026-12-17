#!/usr/bin/env node
'use strict';
/*
 * Checks a built site (default: site-dist). Everything here is checked from the files themselves:
 * structure, SEO tags, structured data, accessibility rules that can be tested without a browser, links, budgets, contrast.
 * It cannot replace looking at the page in a real browser, and it says so in the output.
 */
const fs = require('node:fs');
const path = require('node:path');

const VOID = new Set(['meta', 'link', 'img', 'br', 'hr', 'input', 'source', 'area', 'base', 'col', 'embed', 'track', 'wbr']);
const EXTERNAL_OK = new Set(['github.com', 'nodejs.org']);
const BUDGET = { html: 70 * 1024, css: 30 * 1024, js: 25 * 1024 };

// ---------- contrast ----------
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
function blockOf(css, selectorRe) {
  const m = css.match(selectorRe);
  if (!m) return null;
  let depth = 0; let i = css.indexOf('{', m.index);
  const start = i;
  for (; i < css.length; i++) { if (css[i] === '{') depth++; else if (css[i] === '}' && --depth === 0) break; }
  return css.slice(start + 1, i);
}
const vars = (block) => Object.fromEntries([...(block || '').matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\b/g)].map((m) => [m[1], m[2]]));
const PAIRS = [['ink', 'paper'], ['ink', 'card'], ['ink2', 'paper'], ['ink2', 'card'], ['teal', 'paper'], ['teal', 'card'], ['teal-ink', 'teal'], ['red', 'card'], ['red', 'paper'], ['amber', 'card'], ['amber', 'paper'], ['moss', 'card'], ['moss', 'paper'], ['ink', 'teal-soft'], ['teal', 'teal-soft']];

/** Every text pair must reach WCAG AA (4.5:1) in the light and the dark theme. */
function checkContrast(css) {
  const problems = [];
  const light = vars(blockOf(css, /:root\s*\{/));
  const dark = vars(blockOf(css, /:root\[data-theme="dark"\]\s*\{/));
  const auto = vars(blockOf(css, /@media \(prefers-color-scheme: dark\)\s*\{/));
  for (const [name, v] of [['light', light], ['dark', dark]]) {
    for (const [fg, bg] of PAIRS) {
      if (!v[fg] || !v[bg]) { problems.push(`contrast: --${fg} or --${bg} missing in the ${name} theme`); continue; }
      const r = ratio(v[fg], v[bg]);
      if (r < 4.5) problems.push(`contrast: ${fg} on ${bg} is ${r.toFixed(2)}:1 in the ${name} theme (needs 4.5)`);
    }
  }
  for (const k of Object.keys(dark)) if (auto[k] !== dark[k]) problems.push(`theme drift: --${k} differs between the dark toggle and the system dark setting`);
  return problems;
}

// ---------- html ----------
function attrsOf(s) {
  const a = {};
  for (const m of s.matchAll(/([a-zA-Z_:][-\w:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) a[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return a;
}
function parse(html) {
  const tags = []; const scripts = []; const problems = [];
  const clean = html.replace(/<!--[\s\S]*?-->/g, '');
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
  const stack = [];
  let m;
  while ((m = re.exec(clean))) {
    const closing = m[1] === '/'; const name = m[2].toLowerCase();
    if (!closing) {
      const attrs = attrsOf(m[3]);
      tags.push({ name, attrs, index: m.index });
      if (name === 'script' || name === 'style') {
        const end = clean.indexOf(`</${name}>`, re.lastIndex);
        if (end < 0) { problems.push(`unclosed <${name}>`); break; }
        if (name === 'script') scripts.push({ attrs, body: clean.slice(re.lastIndex, end) });
        re.lastIndex = end + name.length + 3;
        continue;
      }
      if (!VOID.has(name) && !m[4]) stack.push(name);
    } else if (!VOID.has(name)) {
      const top = stack.pop();
      if (top !== name) { problems.push(`mismatched tags: expected </${top}>, found </${name}>`); break; }
    }
  }
  if (stack.length) problems.push(`unclosed tags: ${stack.slice(-3).join(', ')}`);
  return { tags, scripts, problems, clean };
}
const textOf = (html) => html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();

function validate(dir, opts = {}) {
  const problems = []; const notes = [];
  const bad = (page, msg) => problems.push(`${page}: ${msg}`);
  const file = (rel) => path.join(dir, rel);
  const exists = (rel) => fs.existsSync(file(rel));
  const pages = ['index.html', 'install/index.html', 'privacy/index.html', '404.html'];
  for (const r of [...pages, 'robots.txt', 'sitemap.xml', '.nojekyll', 'assets/styles.css', 'assets/site.js', 'assets/releases.js', 'assets/theme-init.js', 'assets/site.webmanifest', 'assets/favicon.svg', 'assets/favicon-32.png', 'assets/apple-touch-icon.png', 'assets/og-image.png']) {
    if (!exists(r)) problems.push(`missing file: ${r}`);
  }
  if (problems.length) return { problems, notes };

  const sitemap = fs.readFileSync(file('sitemap.xml'), 'utf8');
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  const siteUrl = (locs.find((l) => /\/$/.test(l) && !/\/(install|privacy)\/$/.test(l)) || '').replace(/\/$/, '');
  if (!/^https:\/\//.test(siteUrl)) problems.push('sitemap: cannot work out the site address from its first URL');
  const robots = fs.readFileSync(file('robots.txt'), 'utf8');
  if (!robots.includes(`Sitemap: ${siteUrl}/sitemap.xml`)) problems.push('robots.txt: missing the Sitemap line');
  if (/Disallow:\s*\/\s*$/m.test(robots)) problems.push('robots.txt: blocks the whole site');

  const parsed = {};
  const idsOf = (rel) => new Set(parsed[rel].tags.filter((t) => t.attrs.id !== undefined).map((t) => t.attrs.id));
  for (const rel of pages) parsed[rel] = parse(fs.readFileSync(file(rel), 'utf8'));

  const urlPathOf = (rel) => (rel === 'index.html' ? '/' : rel === '404.html' ? '/404.html' : `/${rel.replace(/index\.html$/, '')}`);
  const basePath = new URL(siteUrl || 'https://x.test').pathname.replace(/\/$/, '');
  const resolveLocal = (href, rel) => {
    let u;
    try { u = new URL(href, `https://x.test${basePath}${urlPathOf(rel)}`); } catch { return { bad: true }; }
    if (/^https:\/\/x\.test/.test(u.href) === false) {
      if (siteUrl && u.href.startsWith(siteUrl)) u = new URL(u.href.slice(siteUrl.length) || '/', `https://x.test${basePath}/`);
      else return { external: u };
    }
    let p = u.pathname.startsWith(basePath) ? u.pathname.slice(basePath.length) || '/' : u.pathname;
    p = decodeURIComponent(p);
    const target = p.endsWith('/') ? `${p.slice(1)}index.html` : p.slice(1);
    return { local: true, target, hash: u.hash.slice(1) };
  };

  for (const rel of pages) {
    const { tags, scripts, problems: pp, clean } = parsed[rel];
    pp.forEach((p) => bad(rel, p));
    const get = (n) => tags.filter((t) => t.name === n);
    const metaOf = (k, v) => (tags.find((t) => t.name === 'meta' && t.attrs[k] === v) || { attrs: {} }).attrs.content;
    const noindex = rel === '404.html';

    if (!/^<!doctype html>/i.test(clean.trimStart())) bad(rel, 'missing <!doctype html>');
    if (!(get('html')[0] || { attrs: {} }).attrs.lang) bad(rel, '<html> has no lang');
    const title = textOf((clean.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '');
    if (title.length < 20 || title.length > 65) bad(rel, `title is ${title.length} characters (aim for 20 to 65)`);
    const desc = metaOf('name', 'description') || '';
    if (desc.length < 70 || desc.length > 160) bad(rel, `meta description is ${desc.length} characters (aim for 70 to 160)`);
    const canon = (get('link').find((t) => t.attrs.rel === 'canonical') || { attrs: {} }).attrs.href;
    const expected = siteUrl + urlPathOf(rel);
    if (canon !== expected) bad(rel, `canonical is ${canon}, expected ${expected}`);
    if (metaOf('property', 'og:url') !== canon) bad(rel, 'og:url differs from the canonical address');
    for (const k of ['og:title', 'og:description', 'og:image', 'og:type', 'og:image:alt']) if (!metaOf('property', k)) bad(rel, `missing ${k}`);
    for (const k of ['twitter:card', 'twitter:title', 'twitter:description', 'twitter:image', 'twitter:image:alt']) if (!metaOf('name', k)) bad(rel, `missing ${k}`);
    if (metaOf('name', 'twitter:card') !== 'summary_large_image') bad(rel, 'twitter:card should be summary_large_image');
    if (!/^https:\/\/.+\.png$/.test(metaOf('property', 'og:image') || '')) bad(rel, 'og:image must be an absolute https PNG');
    if (!/width=device-width/.test(metaOf('name', 'viewport') || '')) bad(rel, 'missing responsive viewport');
    const robotsMeta = metaOf('name', 'robots') || '';
    if (noindex !== /noindex/.test(robotsMeta)) bad(rel, `robots meta "${robotsMeta}" is wrong for this page`);
    if (noindex === locs.includes(expected)) bad(rel, noindex ? 'a noindex page is in the sitemap' : 'indexable page missing from the sitemap');
    const csp = metaOf('http-equiv', 'Content-Security-Policy') || '';
    if (!/default-src 'none'/.test(csp) || /unsafe-inline|unsafe-eval/.test(csp)) bad(rel, 'content security policy is missing or too loose');

    // headings and landmarks
    const heads = tags.filter((t) => /^h[1-6]$/.test(t.name)).map((t) => +t.name[1]);
    if (heads.filter((h) => h === 1).length !== 1) bad(rel, `needs exactly one h1 (has ${heads.filter((h) => h === 1).length})`);
    heads.forEach((h, i) => { if (i && h > heads[i - 1] + 1) bad(rel, `heading level jumps from h${heads[i - 1]} to h${h}`); });
    for (const n of ['main', 'header', 'footer']) if (get(n).length !== 1) bad(rel, `needs exactly one <${n}>`);
    for (const nav of get('nav')) if (!nav.attrs['aria-label']) bad(rel, '<nav> without aria-label');
    const skip = get('a')[0];
    if (!skip || !/skip/.test(skip.attrs.class || '') || skip.attrs.href !== '#main') bad(rel, 'the first link must be the skip link to #main');

    // ids and references
    const ids = tags.filter((t) => t.attrs.id !== undefined).map((t) => t.attrs.id);
    ids.forEach((id, i) => { if (ids.indexOf(id) !== i) bad(rel, `duplicate id "${id}"`); });
    const idSet = new Set(ids);
    for (const t of tags) {
      for (const k of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'for']) {
        if (t.attrs[k] !== undefined && !t.attrs[k].split(/\s+/).every((x) => idSet.has(x))) bad(rel, `${k}="${t.attrs[k]}" points at nothing`);
      }
    }

    // forbidden constructs
    for (const t of tags) {
      for (const k of Object.keys(t.attrs)) if (/^on[a-z]+$/.test(k)) bad(rel, `inline event handler ${k}`);
      if (t.attrs.style !== undefined) bad(rel, `inline style attribute on <${t.name}> (the security policy blocks it)`);
      if (t.name === 'img') {
        if (t.attrs.alt === undefined || (t.attrs.alt === '' && t.attrs.role !== 'presentation')) bad(rel, `image ${t.attrs.src} needs alt text`);
        if (!t.attrs.width || !t.attrs.height) bad(rel, `image ${t.attrs.src} needs width and height (prevents layout shift)`);
      }
      if (t.name === 'button' && !t.attrs.type) bad(rel, 'a <button> has no type');
      if (t.name === 'svg' && t.attrs['aria-hidden'] !== 'true' && !t.attrs['aria-label'] && t.attrs.role !== 'img') bad(rel, 'an <svg> is neither hidden nor labelled');
      if (t.name === 'a' && t.attrs.target === '_blank' && !/noopener/.test(t.attrs.rel || '')) bad(rel, 'target=_blank without rel=noopener');
    }
    for (const s of scripts) {
      if (s.attrs.type === 'application/ld+json') { try { JSON.parse(s.body); } catch { bad(rel, 'JSON-LD does not parse'); } } else if (!s.attrs.src) bad(rel, 'inline script (blocked by the security policy)');
    }
    for (const m of clean.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)) {
      const a = attrsOf(m[1]);
      if (!textOf(m[2]) && !a['aria-label']) bad(rel, `link to ${a.href} has no accessible name`);
      if (/^(click here|here|read more|link)$/i.test(textOf(m[2]))) bad(rel, `vague link text "${textOf(m[2])}"`);
    }
    for (const m of clean.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) if (!textOf(m[2]) && !attrsOf(m[1])['aria-label']) bad(rel, 'a button has no accessible name');
    for (const tb of clean.matchAll(/<table\b[\s\S]*?<\/table>/g)) {
      if (!/<caption/.test(tb[0])) bad(rel, 'a table has no caption');
      if (!/<th scope=/.test(tb[0])) bad(rel, 'a table has no scoped header cells');
    }

    // links and files
    const refs = [];
    for (const t of tags) {
      if (t.name === 'a' && t.attrs.href !== undefined) refs.push(['href', t.attrs.href]);
      if (['link'].includes(t.name) && t.attrs.href && !/^(canonical)$/.test(t.attrs.rel || '')) refs.push(['href', t.attrs.href]);
      if (['script', 'img'].includes(t.name) && t.attrs.src) refs.push(['src', t.attrs.src]);
    }
    for (const [, ref] of refs) {
      if (ref === '' || /^(mailto:|tel:)/.test(ref)) continue;
      if (/^javascript:/i.test(ref) || /^http:/i.test(ref)) { bad(rel, `unsafe or non-https link ${ref}`); continue; }
      const r = resolveLocal(ref, rel);
      if (r.bad) { bad(rel, `malformed link ${ref}`); continue; }
      if (r.external) { if (!EXTERNAL_OK.has(r.external.hostname)) bad(rel, `link to an unexpected host: ${r.external.hostname}`); continue; }
      if (!exists(r.target)) { bad(rel, `broken link ${ref} (no file ${r.target})`); continue; }
      if (r.hash && parsed[r.target] && !idsOf(r.target).has(r.hash)) bad(rel, `broken anchor ${ref}`);
    }
    for (const m of clean.matchAll(/\{\{\w+\}\}/g)) bad(rel, `unfilled placeholder ${m[0]}`);

    // structured data
    const ld = scripts.filter((s) => s.attrs.type === 'application/ld+json').flatMap((s) => { try { return JSON.parse(s.body)['@graph'] || []; } catch { return []; } });
    if (rel === 'index.html') {
      const app = ld.find((x) => x['@type'] === 'SoftwareApplication');
      const faq = ld.find((x) => x['@type'] === 'FAQPage');
      if (!app || !app.name || !app.operatingSystem || !app.offers || app.offers.price !== '0') bad(rel, 'SoftwareApplication data is incomplete');
      if (app && app.aggregateRating) bad(rel, 'aggregateRating must not appear without real reviews');
      const details = [...clean.matchAll(/<details><summary>([\s\S]*?)<\/summary>/g)].map((m) => textOf(m[1]));
      if (!faq || faq.mainEntity.length !== details.length || faq.mainEntity.some((q, i) => q.name !== details[i])) bad(rel, 'FAQ structured data does not match the visible questions');
      const ver = (clean.match(/Latest stable version ([0-9][\w.+-]*)/) || [])[1];
      if (ver && (!app || app.softwareVersion !== ver)) bad(rel, 'structured data version differs from the download section');
      if (!ver && app && (app.softwareVersion || app.downloadUrl)) bad(rel, 'structured data names a version that the page does not offer');
      if (!/bookmark manager/i.test(title) || !/bookmark/i.test(textOf((clean.match(/<h1[\s\S]*?<\/h1>/) || [])[0] || ''))) bad(rel, 'primary keyword missing from the title or h1');
      for (const id of ['theme-toggle', 'os-note', 'downloads', 'hero-download', 'star-count']) if (!idSet.has(id)) bad(rel, `site.js expects an element with id="${id}"`);
    }
    if (rel !== 'index.html' && !noindex && !ld.some((x) => x['@type'] === 'BreadcrumbList')) bad(rel, 'missing breadcrumb data');
    if (Buffer.byteLength(fs.readFileSync(file(rel))) > BUDGET.html) bad(rel, 'HTML is over its size budget');
  }

  // the downloads section must never offer something that is not a real asset link
  const idx = parsed['index.html'].clean;
  for (const m of idx.matchAll(/class="btn[^"]*" href="([^"]+)" download/g)) {
    if (!/^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/[^/]+\/[^/]+$/.test(m[1])) bad('index.html', `download button does not point at a GitHub release file: ${m[1]}`);
  }

  // assets
  const css = fs.readFileSync(file('assets/styles.css'), 'utf8');
  problems.push(...checkContrast(css));
  if (/@import|url\(\s*['"]?https?:/i.test(css)) problems.push('styles.css: loads something from outside the site');
  if (Buffer.byteLength(css) > BUDGET.css) problems.push('styles.css: over its size budget');
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '');
  if ((bare.match(/\{/g) || []).length !== (bare.match(/\}/g) || []).length) problems.push('styles.css: unbalanced braces (the stylesheet would break)');
  const js = ['site.js', 'releases.js', 'theme-init.js'].map((f) => [f, fs.readFileSync(file(`assets/${f}`), 'utf8')]);
  if (js.reduce((n, [, s]) => n + Buffer.byteLength(s), 0) > BUDGET.js) problems.push('scripts: over their size budget');
  for (const [f, s] of js) {
    if (/\beval\(|new Function\(|document\.write/.test(s)) problems.push(`${f}: uses eval or document.write`);
    if (/https?:\/\/(?!api\.github\.com|github\.com)/.test(s.replace(/\/\*[\s\S]*?\*\//g, ''))) problems.push(`${f}: refers to an unexpected host`);
  }
  if ((js[0][1].match(/\.innerHTML/g) || []).length > 1) problems.push('site.js: more than one innerHTML assignment');
  try {
    const mf = JSON.parse(fs.readFileSync(file('assets/site.webmanifest'), 'utf8'));
    if (!mf.name || !mf.icons.length) problems.push('web manifest incomplete');
    for (const ic of mf.icons) if (!exists(`assets/${ic.src}`)) problems.push(`web manifest icon missing: ${ic.src}`);
  } catch { problems.push('web manifest is not valid JSON'); }
  for (const f of ['og-image.png', 'social-preview.png', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png']) {
    if (!exists(`assets/${f}`)) { problems.push(`missing image assets/${f}`); continue; }
    const b = fs.readFileSync(file(`assets/${f}`));
    if (b.toString('latin1', 1, 4) !== 'PNG') problems.push(`${f} is not a PNG`);
  }
  if (opts.strict && /OWNER|REPO\b/.test(sitemap)) problems.push('strict: the site still contains the OWNER/REPO placeholder');
  notes.push('Layout, responsiveness and console errors cannot be checked from files. Open the built site in a real browser to confirm them.');
  return { problems, notes, siteUrl };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dir = path.resolve(args.find((a) => !a.startsWith('--')) || 'site-dist');
  const r = validate(dir, { strict: args.includes('--strict') });
  r.problems.forEach((p) => console.error(`PROBLEM  ${p}`));
  console.log(r.problems.length ? `\n${r.problems.length} problem(s) in ${dir}` : `Site OK: ${dir}`);
  r.notes.forEach((n) => console.log(`Note: ${n}`));
  process.exit(r.problems.length ? 1 : 0);
}
module.exports = { validate, checkContrast, ratio, parse };
