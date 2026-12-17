/*
 * Release data for the download section. Used twice from the same code:
 *   - at build time (Node) to write the download table straight into the HTML, so it works without JavaScript and search engines see it
 *   - in the browser to refresh that table from the GitHub API
 * Everything coming from GitHub is treated as untrusted: text is escaped, and a link is only accepted if it points at
 * this repository's own release downloads.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BMReleases = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '([0-9][0-9A-Za-z.+-]*)';
  var INSTALLER = new RegExp('^BookmarkManager-Setup-' + VERSION + '-(x64)\\.exe$');
  var PORTABLE = new RegExp('^BookmarkManager-' + VERSION + '-win-(x64)-portable\\.zip$');
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  /** Builds this app does not have. Listed so nobody wonders, never linked. */
  var NOT_BUILT = [
    { os: 'Windows on ARM', note: 'No ARM64 build yet.' },
    { os: 'macOS', note: 'Not built. The app is Windows-only today.' },
    { os: 'Linux', note: 'Not built. The app is Windows-only today.' }
  ];

  function classifyAsset(name) {
    var m;
    name = String(name);
    if ((m = name.match(INSTALLER))) return { kind: 'installer', version: m[1], arch: m[2] };
    if ((m = name.match(PORTABLE))) return { kind: 'portable', version: m[1], arch: m[2] };
    if (name === 'SHA256SUMS.txt') return { kind: 'checksums' };
    if (name === 'latest.yml') return { kind: 'updater' };
    if (/\.blockmap$/.test(name)) return { kind: 'blockmap' };
    return { kind: 'other' };
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }

  function isRepoSlug(repo) { return typeof repo === 'string' && /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo); }

  /** True only for https://github.com/<repo>/releases/download/<tag>/<file> or .../releases/tag/<tag>. */
  function safeUrl(url, repo, kind) {
    if (typeof url !== 'string' || !isRepoSlug(repo)) return false;
    var prefix = 'https://github.com/' + repo + '/releases/' + (kind === 'download' ? 'download/' : 'tag/');
    if (url.indexOf(prefix) !== 0) return false;
    var rest = url.slice(prefix.length);
    return rest.length > 0 && !/[\s"'<>\\]/.test(rest) && rest.indexOf('..') === -1;
  }

  function normalizeReleases(raw, repo) {
    var out = [];
    if (!Array.isArray(raw)) return out;
    raw.forEach(function (r) {
      if (!r || typeof r !== 'object' || r.draft === true || typeof r.tag_name !== 'string') return;
      var published = Date.parse(r.published_at || r.created_at || '');
      var assets = [];
      (Array.isArray(r.assets) ? r.assets : []).forEach(function (a) {
        if (!a || typeof a.name !== 'string' || !safeUrl(a.browser_download_url, repo, 'download')) return;
        var c = classifyAsset(a.name);
        assets.push({ name: a.name, size: Number.isFinite(a.size) ? a.size : 0, url: a.browser_download_url, kind: c.kind, arch: c.arch || null });
      });
      out.push({
        tag: r.tag_name, version: r.tag_name.replace(/^v/, ''), name: typeof r.name === 'string' && r.name ? r.name : r.tag_name,
        prerelease: r.prerelease === true, publishedAt: Number.isNaN(published) ? null : new Date(published).toISOString(),
        url: safeUrl(r.html_url, repo, 'tag') ? r.html_url : 'https://github.com/' + repo + '/releases', assets: assets
      });
    });
    out.sort(function (a, b) { return (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0); });
    return out;
  }

  /** Newest stable release, and a pre-release only when it is newer than that stable one. */
  function pickReleases(list) {
    var stable = null; var pre = null;
    list.forEach(function (r) { if (!r.prerelease && !stable) stable = r; });
    list.forEach(function (r) {
      if (r.prerelease && !pre && (!stable || (Date.parse(r.publishedAt) || 0) > (Date.parse(stable.publishedAt) || 0))) pre = r;
    });
    return { stable: stable, prerelease: pre };
  }

  function formatSize(bytes) { return bytes > 0 ? (bytes / 1048576).toFixed(1) + ' MB' : ''; }
  function formatDate(iso) {
    var d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCFullYear();
  }

  function findAsset(release, kind) {
    for (var i = 0; i < release.assets.length; i++) if (release.assets[i].kind === kind) return release.assets[i];
    return null;
  }

  var ROWS = [
    { kind: 'installer', title: 'Installer for Windows, 64-bit', ext: '.exe',
      detail: 'Recommended. Installs for your user account, no administrator rights needed, and updates itself.' },
    { kind: 'portable', title: 'Portable for Windows, 64-bit', ext: '.zip',
      detail: 'Unzip anywhere and run Bookmark Manager.exe. It does not update itself.' }
  ];

  function renderRelease(release, label, rootPath) {
    var h = '<article class="dl-release" aria-label="' + escapeHtml(label) + '">';
    h += '<div class="dl-head"><h3>' + escapeHtml(label) + ' ' + escapeHtml(release.version) + '</h3>';
    if (release.publishedAt) h += '<p><time datetime="' + escapeHtml(release.publishedAt) + '">' + escapeHtml(formatDate(release.publishedAt)) + '</time>';
    h += (release.publishedAt ? ' &middot; ' : '<p>') + '<a href="' + escapeHtml(release.url) + '">Release notes</a></p></div>';
    if (release.prerelease) h += '<p class="dl-warn" role="note">This is a pre-release. It may have bugs. Use the stable version unless you want to help test.</p>';
    h += '<ul class="dl-list">';
    ROWS.forEach(function (row) {
      var a = findAsset(release, row.kind);
      h += '<li class="dl-row' + (row.kind === 'installer' ? ' dl-primary' : '') + '" data-kind="' + row.kind + '">';
      h += '<div class="dl-info"><strong>' + escapeHtml(row.title) + '</strong><span>' + escapeHtml(row.detail) + '</span></div>';
      if (a) {
        h += '<a class="btn' + (row.kind === 'installer' ? ' btn-primary' : '') + '" href="' + escapeHtml(a.url) + '" download>Download ' + escapeHtml(row.ext) + (a.size ? ' (' + escapeHtml(formatSize(a.size)) + ')' : '') + '</a>';
        h += '<code class="dl-file">' + escapeHtml(a.name) + '</code>';
      } else {
        h += '<p class="dl-missing" role="note">Not part of this release. The build is missing.</p>';
      }
      h += '</li>';
    });
    h += '</ul>';
    var sums = findAsset(release, 'checksums');
    h += sums
      ? '<p class="dl-note">Check your download against <a href="' + escapeHtml(sums.url) + '">SHA256SUMS.txt</a>. <a href="' + escapeHtml(rootPath) + 'install/#verify">How to check</a>.</p>'
      : '<p class="dl-note">This release has no checksum file.</p>';
    return h + '</article>';
  }

  /** model = { repo, stable, prerelease, root } where root is the relative path to the site root ('' or '../'). Returns the inner HTML of the download section. */
  function renderDownloads(model) {
    var repo = model.repo;
    var rootPath = model.root || '';
    var h = '';
    if (!model.stable && !model.prerelease) {
      h += '<p class="dl-empty" role="status">No release has been published yet, so there is nothing to download from here. You can <a href="' + escapeHtml(rootPath) + 'install/#source">build it from source</a> or watch <a href="https://github.com/' + escapeHtml(repo) + '/releases">the releases page</a> for the first one.</p>';
    } else {
      if (model.stable) h += renderRelease(model.stable, 'Latest stable version', rootPath);
      else h += '<p class="dl-empty" role="status">There is no stable release yet. Only a pre-release is available.</p>';
      if (model.prerelease) h += renderRelease(model.prerelease, 'Pre-release', rootPath);
    }
    h += '<h3 class="dl-other-title">Not available</h3><ul class="dl-none">';
    NOT_BUILT.forEach(function (n) { h += '<li><strong>' + escapeHtml(n.os) + '</strong> ' + escapeHtml(n.note) + '</li>'; });
    h += '</ul>';
    return h;
  }

  return {
    classifyAsset: classifyAsset, normalizeReleases: normalizeReleases, pickReleases: pickReleases, renderDownloads: renderDownloads,
    escapeHtml: escapeHtml, safeUrl: safeUrl, formatSize: formatSize, formatDate: formatDate, isRepoSlug: isRepoSlug, NOT_BUILT: NOT_BUILT
  };
});
