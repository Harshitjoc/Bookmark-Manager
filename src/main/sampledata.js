'use strict';
// Synthetic data for screenshots. Every address uses a domain reserved for examples (RFC 2606), so a screenshot can never
// show a real bookmark. Link results are produced by the real classifier, so the screens show real states.
const { classify, applyObservation } = require('./health/classify');
const { bookmarkId } = require('./importer');

const SOURCES = {
  chrome: { key: 'chrome|Profile 1|local', browser: 'chrome', profile: 'Profile 1', profileName: 'Work', storage: 'local' },
  edge: { key: 'edge|Default|local', browser: 'edge', profile: 'Default', profileName: 'Personal', storage: 'local' },
  firefox: { key: 'firefox|sample.default-release|places', browser: 'firefox', profile: 'sample.default-release', profileName: 'default-release', storage: 'places' },
};

// [source, folder path, title, address, tags, favorite, link outcome]
const ROWS = [
  ['chrome', ['Bookmarks bar', 'Projects'], 'Quarterly planning template', 'https://docs.example.com/planning/template', ['work'], true, 'ok'],
  ['chrome', ['Bookmarks bar', 'Projects'], 'Design review checklist', 'https://docs.example.com/design/review', ['work'], false, 'ok'],
  ['chrome', ['Bookmarks bar', 'Projects'], 'Team onboarding guide', 'https://wiki.example.org/onboarding', [], false, 'ok'],
  ['chrome', ['Bookmarks bar', 'Projects'], 'Release calendar', 'https://wiki.example.org/releases/calendar', [], false, 'redirect'],
  ['chrome', ['Bookmarks bar', 'Reading'], 'How long-lived systems stay maintainable', 'https://blog.example.net/maintainable-systems', ['read later'], true, 'ok'],
  ['chrome', ['Bookmarks bar', 'Reading'], 'A short history of the hyperlink', 'https://blog.example.net/history-of-links', ['read later'], false, 'ok'],
  ['chrome', ['Bookmarks bar', 'Reading'], 'Notes on writing clearly', 'https://essays.example.org/writing-clearly', [], false, 'ok'],
  ['chrome', ['Bookmarks bar', 'Reading'], 'The case for plain text', 'https://essays.example.org/plain-text', ['read later'], false, 'broken'],
  ['chrome', ['Other bookmarks'], 'Conference talk: building for the long term', 'https://talks.example.com/long-term', [], false, 'ok'],
  ['chrome', ['Other bookmarks'], 'Old project tracker', 'https://tracker.example.net/projects/alpha', [], false, 'broken'],
  ['chrome', ['Other bookmarks'], 'Team calendar', 'https://calendar.example.com/team', [], false, 'login'],
  ['chrome', ['Other bookmarks'], 'Shared drive', 'https://drive.example.com/folders/shared', [], false, 'login'],
  ['edge', ['Favorites bar'], 'Weekend recipes', 'https://kitchen.example.com/recipes/weekend', ['recipes'], true, 'ok'],
  ['edge', ['Favorites bar'], 'Slow-cooked tomato soup', 'https://kitchen.example.com/recipes/tomato-soup', ['recipes'], false, 'ok'],
  ['edge', ['Favorites bar'], 'Sourdough for beginners', 'https://kitchen.example.com/recipes/sourdough', ['recipes'], false, 'ok'],
  ['edge', ['Favorites bar', 'Travel'], 'Rail passes explained', 'https://travel.example.org/rail-passes', ['travel'], false, 'ok'],
  ['edge', ['Favorites bar', 'Travel'], 'Packing list that fits one bag', 'https://travel.example.org/packing-list', ['travel'], false, 'ok'],
  ['edge', ['Favorites bar', 'Travel'], 'Visa checker', 'https://travel.example.org/visa-checker', [], false, 'verify'],
  ['edge', ['Other favorites'], 'Weather radar', 'https://weather.example.net/radar', [], false, 'ok'],
  ['edge', ['Other favorites'], 'Local bike repair shop', 'https://bikes.example.com/repair', [], false, 'temporary'],
  ['edge', ['Other favorites'], 'Defunct newsletter archive', 'https://newsletter-archive.example.org/2019', [], false, 'domain'],
  ['firefox', ['Bookmarks toolbar'], 'Open source licenses compared', 'https://licenses.example.org/compare', ['reference'], false, 'ok'],
  ['firefox', ['Bookmarks toolbar'], 'Keyboard shortcuts cheat sheet', 'https://shortcuts.example.com/cheatsheet', ['reference'], true, 'ok'],
  ['firefox', ['Bookmarks toolbar'], 'Regular expressions, explained', 'https://learn.example.net/regex', ['reference'], false, 'ok'],
  ['firefox', ['Bookmarks menu', 'Learning'], 'Introduction to statistics', 'https://courses.example.org/statistics', ['learning'], false, 'ok'],
  ['firefox', ['Bookmarks menu', 'Learning'], 'Typography basics', 'https://courses.example.org/typography', ['learning'], false, 'redirect'],
  ['firefox', ['Bookmarks menu', 'Learning'], 'Understanding time zones', 'https://learn.example.net/time-zones', ['learning'], false, 'ok'],
  ['firefox', ['Bookmarks menu', 'Learning'], 'Accessible color palettes', 'https://learn.example.net/color-contrast', ['learning'], false, 'ok'],
  ['firefox', ['Other bookmarks'], 'Public transport timetable', 'https://transit.example.com/timetable', [], false, 'ok'],
  ['firefox', ['Other bookmarks'], 'Neighborhood library catalog', 'https://library.example.org/catalog', [], false, 'unchecked'],
  ['firefox', ['Other bookmarks'], 'Community garden signup', 'https://garden.example.org/signup', [], false, 'unchecked'],
  // The same pages saved again, so the Duplicates screen has real groups to show:
  ['edge', ['Favorites bar'], 'Weekend recipes', 'https://kitchen.example.com/recipes/weekend', ['recipes'], false, 'ok'],                       // exact copy
  ['firefox', ['Bookmarks toolbar'], 'Design review checklist', 'http://www.docs.example.com/design/review/?utm_source=newsletter', [], false, 'ok'], // same page, written differently
  ['edge', ['Other favorites'], 'Release calendar (old address)', 'https://calendar.example.org/releases', [], false, 'redirect-dup'],         // redirects to the same page as another bookmark
];

const T0 = Date.parse('2026-12-01T09:00:00Z');
const HOUR = 3600000;

function rawResult(kind, url) {
  const u = new URL(url);
  switch (kind) {
    case 'ok': return { status: 200, redirects: [], finalUrl: url };
    case 'redirect': return { status: 200, redirects: [{ status: 301, from: url, to: `${u.origin}/new${u.pathname}` }], finalUrl: `${u.origin}/new${u.pathname}` };
    case 'redirect-dup': return { status: 200, redirects: [{ status: 301, from: url, to: 'https://wiki.example.org/new/releases/calendar' }], finalUrl: 'https://wiki.example.org/new/releases/calendar' };
    case 'broken': return { status: 404, redirects: [], finalUrl: url };
    case 'login': return { status: 401, redirects: [], finalUrl: url };
    case 'verify': return { status: 403, redirects: [], finalUrl: url, snippet: '<title>Just a moment...</title>', headers: {} };
    case 'temporary': return { status: 503, redirects: [], finalUrl: url, snippet: '' };
    case 'domain': return { error: { code: 'ENOTFOUND' } };
    default: return null;
  }
}

function buildSampleData(now = '2026-12-14T09:00:00.000Z') {
  const folders = [{ id: 'f_projects', name: 'Projects', parentId: null }, { id: 'f_reading', name: 'Reading list', parentId: null }];
  const bookmarks = [];
  const health = {};
  ROWS.forEach(([src, folderPath, title, url, tags, favorite, outcome], i) => {
    const s = SOURCES[src];
    const sourceKey = `${s.key}|sample-${i}`;
    const id = bookmarkId(sourceKey);
    const added = new Date(T0 - (i + 2) * 9 * 24 * HOUR).toISOString();
    bookmarks.push({
      id, sourceKey, source: s.key, browser: s.browser, profile: s.profile, storage: s.storage, profileName: s.profileName,
      url, title, sourcePath: folderPath, addedAt: added, firstSeenAt: i % 4 === 0 ? '2026-12-11T09:00:00.000Z' : '2026-11-20T09:00:00.000Z', lastSeenAt: now,
      missingAtSource: false, missingSince: null, favorite, tags: [...tags], notes: '',
      folderId: folderPath[folderPath.length - 1] === 'Projects' ? 'f_projects' : tags.includes('read later') ? 'f_reading' : null,
    });
    const raw = rawResult(outcome, url);
    if (!raw) return;
    const obs = classify(raw, url);
    let rec = null;
    const checks = obs.hard ? 2 : 1;
    for (let k = 0; k < checks; k++) rec = applyObservation(rec, url, obs, new Date(T0 + 12 * 24 * HOUR + k * 13 * HOUR).toISOString(), { confirmGapHours: 12 });
    health[id] = rec;
  });
  const sources = {};
  for (const s of Object.values(SOURCES)) sources[s.key] = { browser: s.browser, profile: s.profile, profileName: s.profileName, storage: s.storage, lastScanAt: now, count: bookmarks.filter((b) => b.source === s.key).length, lastError: null };
  const runs = [
    { startedAt: '2026-12-13T08:00:00.000Z', finishedAt: '2026-12-13T08:04:00.000Z', trigger: 'manual', mode: 'all', checked: bookmarks.length - 2, bookmarks: bookmarks.length - 2, counts: { working: 20, redirected: 4, broken: 2, 'temporarily-unavailable': 3, 'authentication-required': 2, 'verification-required': 1 }, cancelled: false },
    { startedAt: '2026-12-06T08:00:00.000Z', finishedAt: '2026-12-06T08:03:00.000Z', trigger: 'auto', mode: 'due', checked: 31, bookmarks: 31, counts: { working: 27, redirected: 4 }, cancelled: false },
  ];
  return { data: { bookmarks, folders, tags: [], sources }, health, runs };
}

module.exports = { buildSampleData, ROWS };
