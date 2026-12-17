/* Progressive enhancement only: the page is complete without this file. */
(function () {
  'use strict';
  var R = window.BMReleases;
  var repo = document.body.getAttribute('data-repo');
  var root = document.body.getAttribute('data-root') || '';

  /* Theme toggle. The saved choice is applied earlier by theme-init.js. */
  var toggle = document.getElementById('theme-toggle');
  function currentTheme() {
    var t = document.documentElement.getAttribute('data-theme');
    return t || (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  }
  function labelToggle() { toggle.setAttribute('aria-label', currentTheme() === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'); }
  if (toggle) {
    toggle.addEventListener('click', function () {
      var next = currentTheme() === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem('bm-theme', next); } catch (e) { /* storage blocked */ }
      labelToggle();
    });
    labelToggle();
  }

  /* Be straight with visitors on systems there is no build for. */
  var note = document.getElementById('os-note');
  if (note) {
    var uad = navigator.userAgentData && navigator.userAgentData.platform;
    var ua = (uad || navigator.platform || '') + ' ' + (navigator.userAgent || '');
    var name = /android/i.test(ua) ? 'Android' : /iphone|ipad|ipod/i.test(ua) ? 'iOS' : /mac/i.test(ua) ? 'macOS' : /linux|cros/i.test(ua) ? 'Linux' : null;
    if (name) {
      note.textContent = 'You seem to be using ' + name + '. Bookmark Manager runs on Windows only for now, so there is no download for your system. You can still read the source or send it to a Windows PC.';
      note.hidden = false;
    }
  }

  /* Copy buttons on command blocks. */
  Array.prototype.forEach.call(document.querySelectorAll('pre'), function (pre) {
    if (!navigator.clipboard) return;
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'copy'; b.textContent = 'Copy'; b.setAttribute('aria-label', 'Copy these commands');
    b.addEventListener('click', function () {
      navigator.clipboard.writeText(pre.querySelector('code').textContent).then(function () {
        b.textContent = 'Copied'; setTimeout(function () { b.textContent = 'Copy'; }, 1800);
      }, function () { b.textContent = 'Press Ctrl+C'; });
    });
    pre.appendChild(b);
  });

  /* Refresh the download table from GitHub so it never goes stale. The build already filled it in. */
  var box = document.getElementById('downloads');
  var hero = document.getElementById('hero-download');
  function show(raw) {
    var picked = R.pickReleases(R.normalizeReleases(raw, repo));
    box.innerHTML = R.renderDownloads({ repo: repo, stable: picked.stable, prerelease: picked.prerelease, root: root });
    if (hero && picked.stable) {
      var inst = picked.stable.assets.filter(function (a) { return a.kind === 'installer'; })[0];
      hero.setAttribute('href', inst ? inst.url : '#download');
      hero.textContent = 'Download for Windows (' + picked.stable.version + ')';
    }
  }
  function getJson(url, cacheKey, cb) {
    try { var c = JSON.parse(sessionStorage.getItem(cacheKey)); if (c && Date.now() - c.t < 600000) return cb(c.d); } catch (e) { /* no cache */ }
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl && setTimeout(function () { ctl.abort(); }, 6000);
    fetch(url, { headers: { Accept: 'application/vnd.github+json' }, signal: ctl ? ctl.signal : undefined })
      .then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(function (d) { try { sessionStorage.setItem(cacheKey, JSON.stringify({ t: Date.now(), d: d })); } catch (e) { /* ignore */ } cb(d); })
      .catch(function () { /* keep what the build wrote */ })
      .then(function () { if (timer) clearTimeout(timer); });
  }
  var online = R && repo && window.fetch && /^https?:$/.test(location.protocol);
  if (online && box) getJson('https://api.github.com/repos/' + repo + '/releases?per_page=15', 'bm-releases', show);

  var stars = document.getElementById('star-count');
  if (online && stars) {
    getJson('https://api.github.com/repos/' + repo, 'bm-repo', function (d) {
      if (d && Number.isFinite(d.stargazers_count) && d.stargazers_count > 0) { stars.textContent = d.stargazers_count.toLocaleString('en-US'); stars.hidden = false; }
    });
  }
})();
