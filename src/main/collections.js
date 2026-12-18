'use strict';

/**
 * Local, deterministic "smart collection" classifier.
 * It never contacts the network; it only looks at the bookmark's URL, domain and title.
 * The goal is a helpful suggestion (Tech/News/Podcasts/...) that the user can accept or ignore.
 */

const RULES = [
  { id: 'podcasts', name: 'Podcasts', domains: ['open.spotify.com/show', 'podcasts.apple.com', 'pca.st', 'overcast.fm', 'pocketcasts.com', 'castbox.fm', 'podbean.com', 'buzzsprout.com', 'stitcher.com', 'rss.com', 'anchor.fm', 'transistor.fm'], domainNames: ['spotify.com', 'music.amazon.com'], path: ['/podcast', '/podcasts', '/episode', '/episodes', '/show/'], title: ['podcast', 'episode', 'listen on'] },
  { id: 'video', name: 'Video', domains: ['youtube.com', 'youtu.be', 'vimeo.com', 'dailymotion.com', 'twitch.tv', 'nebula.tv', 'bilibili.com', 'rumble.com', 'odysee.com'], path: ['/watch', '/video', '/videos', '/shorts', '/live'], title: ['watch', 'video', 'livestream'] },
  { id: 'news', name: 'News', domains: ['news.google.com', 'bbc.com', 'bbc.co.uk', 'cnn.com', 'nytimes.com', 'theguardian.com', 'reuters.com', 'apnews.com', 'aljazeera.com', 'ndtv.com', 'timesofindia.indiatimes.com', 'thehindu.com', 'indianexpress.com', 'hindustantimes.com', 'washingtonpost.com', 'wsj.com', 'bloomberg.com', 'ft.com', 'economist.com', 'npr.org'], path: ['/news', '/article', '/world', '/politics', '/breaking'], title: ['breaking', 'headline', 'news'] },
  { id: 'development', name: 'Development', domains: ['github.com', 'gitlab.com', 'bitbucket.org', 'stackoverflow.com', 'stackexchange.com', 'developer.mozilla.org', 'dev.to', 'codepen.io', 'codesandbox.io', 'npmjs.com', 'pypi.org', 'crates.io', 'pkg.go.dev', 'rubygems.org', 'nuget.org', 'docs.rs', 'api.github.com'], path: ['/docs', '/documentation', '/api', '/sdk', '/reference', '/issues', '/pull', '/commit'], title: ['documentation', 'api reference', 'github', 'bug report', 'pull request'] },
  { id: 'learning', name: 'Learning', domains: ['coursera.org', 'udemy.com', 'edx.org', 'khanacademy.org', 'udacity.com', 'pluralsight.com', 'skillshare.com', 'freecodecamp.org', 'leetcode.com', 'hackerrank.com', 'codecademy.com', 'w3schools.com', 'geeksforgeeks.org', 'tutorialspoint.com'], path: ['/course', '/courses', '/learn', '/tutorial', '/tutorials', '/lesson', '/lessons', '/guide', '/how-to'], title: ['tutorial', 'course', 'learn', 'lesson', 'how to'] },
  { id: 'tech', name: 'Tech', domains: ['techcrunch.com', 'theverge.com', 'arstechnica.com', 'wired.com', 'hn.algolia.com', 'news.ycombinator.com', 'producthunt.com', 'hackernoon.com', 'thenextweb.com', 'tomshardware.com', 'anandtech.com', '9to5google.com', '9to5mac.com'], path: ['/tech', '/technology', '/gadgets', '/ai', '/software'], title: ['tech', 'software', 'hardware', 'gadget', 'startup'] },
  { id: 'shopping', name: 'Shopping', domains: ['amazon.com', 'amazon.in', 'flipkart.com', 'ebay.com', 'etsy.com', 'aliexpress.com', 'walmart.com', 'bestbuy.com', 'myntra.com', 'ajio.com'], path: ['/product', '/products', '/dp/', '/cart', '/shop', '/store', '/buy'], title: ['buy', 'price', 'cart', 'order', 'deal'] },
  { id: 'finance', name: 'Finance', domains: ['paypal.com', 'stripe.com', 'wise.com', 'zerodha.com', 'groww.in', 'tradingview.com', 'finance.yahoo.com', 'coinbase.com', 'binance.com'], path: ['/finance', '/market', '/markets', '/stock', '/stocks', '/trading', '/invest'], title: ['finance', 'stock', 'market', 'invest', 'trading'] },
  { id: 'social', name: 'Social', domains: ['x.com', 'twitter.com', 'facebook.com', 'instagram.com', 'linkedin.com', 'reddit.com', 'threads.net', 'mastodon.social', 'discord.com', 't.me', 'telegram.me'], path: ['/status/', '/posts/', '/p/'], title: [] },
  { id: 'design', name: 'Design', domains: ['figma.com', 'dribbble.com', 'behance.net', 'canva.com', 'unsplash.com', 'pexels.com', 'coolors.co', 'fonts.google.com'], path: ['/design', '/icons', '/illustrations', '/inspiration'], title: ['design', 'ui', 'ux', 'icon', 'font', 'color'] },
];

const ORDER = RULES.map((r) => r.id);

function hostOf(url) {
  try { return new URL(String(url || '')).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}
function pathOf(url) {
  try { return new URL(String(url || '')).pathname.toLowerCase(); } catch { return ''; }
}
function norm(s) { return String(s || '').toLowerCase(); }

function urlMatchesDomainRule(url, ruleHost) {
  const host = hostOf(url);
  const r = ruleHost.toLowerCase();
  if (r.includes('/')) {
    const [rh, ...rest] = r.split('/');
    const rp = '/' + rest.join('/');
    return (host === rh || host.endsWith('.' + rh)) && pathOf(url).startsWith(rp);
  }
  return host === r || host.endsWith('.' + r);
}

function scoreBookmark(bookmark, rule) {
  const url = String(bookmark && bookmark.url || '');
  const host = hostOf(url);
  const path = pathOf(url);
  const title = norm(bookmark && bookmark.title);
  let score = 0;
  const reasons = [];
  for (const d of (rule.domains || [])) {
    if (urlMatchesDomainRule(url, d)) { score += 6; reasons.push(`domain matches ${d}`); break; }
  }
  for (const p of (rule.path || [])) {
    if (path.includes(p.toLowerCase())) { score += 2; reasons.push(`path contains ${p}`); break; }
  }
  for (const t of (rule.title || [])) {
    if (title.includes(t.toLowerCase())) { score += 1; reasons.push(`title mentions "${t}"`); break; }
  }
  for (const d of (rule.domainNames || [])) {
    if (host === d || host.endsWith('.' + d)) { score += 1; reasons.push(`domain related to ${d}`); break; }
  }
  return { score, reasons };
}

function classifyBookmark(bookmark) {
  let best = null;
  for (const rule of RULES) {
    const { score, reasons } = scoreBookmark(bookmark, rule);
    if (score <= 0) continue;
    if (!best || score > best.score || (score === best.score && ORDER.indexOf(rule.id) < ORDER.indexOf(best.id))) {
      best = { id: rule.id, name: rule.name, score, reasons };
    }
  }
  if (!best || best.score < 2) return { id: 'other', name: 'Other', score: 0, reasons: [] };
  return best;
}

function collectionFor(bookmark) {
  const c = classifyBookmark(bookmark);
  return { collectionId: c.id, collectionName: c.name, reasons: c.reasons };
}

function summarizeCollections(bookmarks) {
  const map = new Map();
  for (const b of bookmarks || []) {
    if (!b || b.removed) continue;
    const c = collectionFor(b);
    const e = map.get(c.collectionId) || { id: c.collectionId, name: c.collectionName, count: 0, bookmarkIds: [] };
    e.count++;
    if (e.bookmarkIds.length < 5000) e.bookmarkIds.push(b.id);
    map.set(c.collectionId, e);
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function suggestCollections(bookmarks) {
  const suggestions = [];
  for (const b of bookmarks || []) {
    if (!b || b.removed) continue;
    const c = collectionFor(b);
    if (c.collectionId === 'other') continue;
    suggestions.push({ bookmarkId: b.id, collectionId: c.collectionId, collectionName: c.collectionName, reasons: c.reasons });
  }
  return { suggestions, collections: summarizeCollections(bookmarks) };
}

function applyCollections(data, options = {}) {
  const { onlyUnfiled = true, addTags = true, limit = 50000 } = options || {};
  const next = { ...data, bookmarks: (data.bookmarks || []).map((b) => ({ ...b, tags: Array.isArray(b.tags) ? [...b.tags] : [] })), folders: (data.folders || []).map((f) => ({ ...f })) };
  const byName = new Map(next.folders.filter((f) => !f.parentId).map((f) => [String(f.name).toLowerCase(), f]));
  let createdFolders = 0; let moved = 0; let tagged = 0; let seen = 0;
  for (const b of next.bookmarks) {
    if (b.removed) continue;
    if (onlyUnfiled && b.folderId) continue;
    if (seen++ >= limit) break;
    const c = collectionFor(b);
    if (c.collectionId === 'other') continue;
    let folder = byName.get(c.collectionName.toLowerCase());
    if (!folder) {
      folder = { id: 'f_' + require('node:crypto').randomBytes(6).toString('hex'), name: c.collectionName, parentId: null };
      next.folders.push(folder);
      byName.set(c.collectionName.toLowerCase(), folder);
      createdFolders++;
    }
    if (!b.folderId) { b.folderId = folder.id; moved++; }
    if (addTags) {
      const tag = c.collectionName;
      if (!b.tags.some((t) => String(t).toLowerCase() === tag.toLowerCase()) && b.tags.length < 20) { b.tags.push(tag); tagged++; }
    }
  }
  return { data: next, createdFolders, moved, tagged };
}

module.exports = { classifyBookmark, collectionFor, summarizeCollections, suggestCollections, applyCollections, RULES };
