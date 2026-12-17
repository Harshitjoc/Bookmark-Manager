'use strict';
const crypto = require('node:crypto');

const TRACKING = [/^utm_/i, /^fbclid$/i, /^gclid$/i, /^dclid$/i, /^msclkid$/i, /^yclid$/i, /^mc_(cid|eid)$/i, /^igshid$/i, /^_hs(enc|mi)$/i, /^mkt_tok$/i, /^ref_src$/i];
const isTracking = (k) => TRACKING.some((re) => re.test(k));
const MAX_TAGS = 20;
const MAX_NOTES = 5000;

function parse(url) {
  try {
    const u = new URL(String(url).trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
  } catch { return null; }
}

/**
 * Conservative normalization: only differences that essentially never change the page.
 * Path case and non-tracking query values are kept, so different pages stay different.
 */
function normalizeUrl(url) {
  const u = parse(url);
  if (!u) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  let p = u.pathname.replace(/\/{2,}/g, '/');
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  const kept = [...u.searchParams.entries()].filter(([k]) => !isTracking(k)).sort((a, b) => (a[0] + '=' + a[1]).localeCompare(b[0] + '=' + b[1]));
  const q = kept.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  const port = u.port ? `:${u.port}` : ''; // URL already drops default ports
  return `${host}${port}${p}${q ? '?' + q : ''}`;
}

/** Plain-language list of how two addresses differ. */
function describeDiff(a, b) {
  const x = parse(a); const y = parse(b);
  if (!x || !y) return [];
  const out = [];
  if (x.protocol !== y.protocol) out.push('http and https versions of the same address');
  if (x.hostname.replace(/^www\./i, '') === y.hostname.replace(/^www\./i, '') && x.hostname !== y.hostname) out.push('with and without www');
  if (x.hash !== y.hash) out.push('different #section');
  const track = (u) => [...u.searchParams.keys()].some(isTracking);
  if (track(x) !== track(y) || [...x.searchParams.keys()].filter(isTracking).join() !== [...y.searchParams.keys()].filter(isTracking).join()) out.push('tracking parameters (such as utm_ tags)');
  const bare = (u) => u.pathname.replace(/\/+$/, '');
  if (x.pathname !== y.pathname && bare(x) === bare(y)) out.push('trailing slash');
  return out;
}

const groupId = (ids) => 'dg_' + crypto.createHash('sha1').update([...ids].sort().join('|')).digest('hex').slice(0, 16);

function keeperScore(b) {
  return (b.favorite ? 4 : 0) + (b.folderId ? 2 : 0) + ((b.tags || []).length ? 1 : 0) + (b.notes ? 1 : 0);
}
function suggestKeeper(members) {
  return [...members].sort((a, b) => keeperScore(b) - keeperScore(a)
    || (a.addedAt ? 0 : 1) - (b.addedAt ? 0 : 1)
    || (a.addedAt || '').localeCompare(b.addedAt || '')
    || a.url.length - b.url.length)[0].id;
}

/**
 * Groups of bookmarks that likely point at the same page.
 * tiers: exact (identical address), normalized (differs only trivially),
 * redirect (different addresses that redirect to the same page, from link checks).
 * Nothing is ever merged here; this only reports.
 * health: { [bookmarkId]: { finalUrl } } from link checks (optional).
 */
function findGroups(data, health = {}) {
  const items = data.bookmarks.filter((b) => !b.removed && parse(b.url));
  const parent = new Map(items.map((b) => [b.id, b.id]));
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const union = (a, b) => { const ra = find(a); const rb = find(b); if (ra === rb) return false; parent.set(rb, ra); return true; };

  const byLoose = new Map();
  for (const b of items) {
    const k = normalizeUrl(b.url);
    if (!byLoose.has(k)) byLoose.set(k, []);
    byLoose.get(k).push(b);
  }
  for (const list of byLoose.values()) for (let i = 1; i < list.length; i++) union(list[0].id, list[i].id);

  const redirected = new Set();
  const byFinal = new Map();
  for (const b of items) {
    const h = health[b.id];
    const fin = h && h.finalUrl && h.url === b.url ? normalizeUrl(h.finalUrl) : null;
    if (!fin) continue;
    if (!byFinal.has(fin)) byFinal.set(fin, []);
    byFinal.get(fin).push(b);
  }
  // A redirect target can also be a bookmark itself, so include bookmarks whose own address equals it.
  for (const [fin, list] of byFinal) {
    const own = byLoose.get(fin) || [];
    const all = [...new Set([...list, ...own])];
    for (let i = 1; i < all.length; i++) if (union(all[0].id, all[i].id)) redirected.add(find(all[0].id));
  }

  const comps = new Map();
  for (const b of items) {
    const r = find(b.id);
    if (!comps.has(r)) comps.set(r, []);
    comps.get(r).push(b);
  }
  const dismissed = new Set(data.dismissedDuplicates || []);
  const groups = [];
  for (const members of comps.values()) {
    if (members.length < 2) continue;
    const id = groupId(members.map((m) => m.id));
    if (dismissed.has(id)) continue;
    const urls = members.map((m) => m.url.trim());
    const keys = new Set(members.map((m) => normalizeUrl(m.url)));
    const viaRedirect = keys.size > 1;
    const tier = viaRedirect ? 'redirect' : new Set(urls).size === 1 ? 'exact' : 'normalized';
    const reasons = new Set();
    if (viaRedirect) reasons.add('These addresses redirect to the same page');
    for (let i = 1; i < urls.length; i++) describeDiff(urls[0], urls[i]).forEach((r) => reasons.add(r));
    groups.push({ id, tier, reasons: [...reasons], members, suggestedKeepId: suggestKeeper(members) });
  }
  return groups.sort((a, b) => b.members.length - a.members.length || a.members[0].url.localeCompare(b.members[0].url));
}

function summarize(groups) {
  return { groups: groups.length, extra: groups.reduce((n, g) => n + g.members.length - 1, 0) };
}

const cap = (s, n) => String(s || '').slice(0, n);

/** User-confirmed merge. Others are soft-removed (so rescans do not re-add them); their source info is kept on the keeper. */
function mergeGroup(data, ids, keepId, nowIso = new Date().toISOString()) {
  if (!Array.isArray(ids) || ids.length < 2 || ids.length > 200 || ids.some((i) => typeof i !== 'string') || !ids.includes(keepId)) throw new Error('Invalid merge request.');
  const next = { ...data, bookmarks: data.bookmarks.map((b) => ({ ...b })) };
  const byId = new Map(next.bookmarks.map((b) => [b.id, b]));
  const members = ids.map((i) => byId.get(i));
  if (members.some((m) => !m || m.removed)) throw new Error('One of these bookmarks no longer exists.');
  const keeper = byId.get(keepId);
  keeper.mergedFrom = [...(keeper.mergedFrom || [])];
  let merged = 0;
  for (const m of members) {
    if (m.id === keepId) continue;
    const tags = [...(keeper.tags || [])];
    for (const t of m.tags || []) if (tags.length < MAX_TAGS && !tags.some((x) => x.toLowerCase() === t.toLowerCase())) tags.push(t);
    keeper.tags = tags;
    if (m.notes && !(keeper.notes || '').includes(m.notes)) keeper.notes = cap(keeper.notes ? `${keeper.notes}\n\n${m.notes}` : m.notes, MAX_NOTES);
    keeper.favorite = !!(keeper.favorite || m.favorite);
    if (!keeper.folderId && m.folderId) keeper.folderId = m.folderId;
    keeper.mergedFrom.push({ browser: m.browser, profile: m.profile, profileName: m.profileName, storage: m.storage, sourcePath: m.sourcePath, url: m.url, title: m.title, addedAt: m.addedAt, mergedAt: nowIso });
    m.removed = true; m.removedAt = nowIso; m.mergedInto = keepId;
    merged++;
  }
  return { data: next, merged };
}

function dismissGroup(data, ids) {
  if (!Array.isArray(ids) || ids.length < 2 || ids.some((i) => typeof i !== 'string')) throw new Error('Invalid request.');
  const id = groupId(ids);
  const list = new Set(data.dismissedDuplicates || []);
  list.add(id);
  return { data: { ...data, dismissedDuplicates: [...list] }, id };
}

module.exports = { normalizeUrl, describeDiff, findGroups, summarize, mergeGroup, dismissGroup, groupId };
