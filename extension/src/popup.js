'use strict';
(() => {
  const HOST = 'com.bookmarkmanager.host';
  const $ = (id) => document.getElementById(id);

  function send(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendNativeMessage(HOST, message, (reply) => {
        const err = chrome.runtime.lastError;
        if (err) reject(new Error(err.message)); else resolve(reply);
      });
    });
  }
  function friendly(err) {
    const m = String((err && err.message) || err);
    if (/not found|no such native application/i.test(m)) return 'Not set up yet. Open Bookmark Manager, go to Settings, and choose "Set up browser extension".';
    if (/forbidden/i.test(m)) return 'This extension is not allowed to talk to Bookmark Manager. Run the setup again from the app.';
    if (/exited|communicating/i.test(m)) return 'Bookmark Manager could not be reached. Run the setup again from the app.';
    return m;
  }
  const isWeb = (u) => /^https?:\/\//i.test(u || '');

  // ---------- Save panel (kept compatible with extension tests) ----------
  async function initSave() {
    let tab = null;
    try { [tab] = await new Promise((r) => chrome.tabs.query({ active: true, currentWindow: true }, r)); } catch { /* handled below */ }
    try {
      const pong = await send({ type: 'ping' });
      $('status').textContent = pong && pong.appRunning ? 'Connected to Bookmark Manager.' : 'Connected. Bookmark Manager is not open; pages you save will be added when it opens.';
    } catch (e) {
      $('status').textContent = friendly(e);
      const sp = $('save-panel'); if (sp) sp.hidden = false;
      return;
    }
    if (!tab || !isWeb(tab.url)) { $('result').textContent = 'Only web pages can be saved.'; const sp = $('save-panel'); if (sp) sp.hidden = false; return; }
    $('title').textContent = tab.title || tab.url;
    $('url').textContent = tab.url;
    $('page').hidden = false;

    $('save').addEventListener('click', async () => {
      $('save').disabled = true;
      $('result').className = 'result';
      $('result').textContent = '';
      const tags = $('tags').value.split(',').map((t) => t.trim()).filter(Boolean).slice(0, 20);
      const notes = ($('notes') ? $('notes').value : '').trim().slice(0, 500);
      const favorite = !!($('favorite') && $('favorite').checked);
      try {
        const r = await send({ type: 'save', url: tab.url, title: tab.title || '', tags, notes, favorite });
        if (!r || !r.ok) throw new Error(r && r.error ? `Could not save (${r.error}).` : 'Could not save.');
        $('result').className = 'result good';
        $('result').textContent = r.appRunning ? 'Saved to your library.' : 'Saved. It will appear when Bookmark Manager opens.';
      } catch (e) {
        $('result').className = 'result bad';
        $('result').textContent = friendly(e);
        $('save').disabled = false;
      }
    });
  }

  // ---------- Dashboard (real browser bookmarks) ----------
  const state = {
    all: [],
    query: '',
    filter: 'all',
    category: '',
    sort: 'recent',
    page: 1,
    perPage: 8,
    favorites: loadSet('bm_favs'),
    visits: loadMap('bm_visits'),
  };

  function loadSet(key) {
    try { return new Set(JSON.parse(localStorage.getItem(key) || '[]')); } catch { return new Set(); }
  }
  function saveSet(key, set) {
    try { localStorage.setItem(key, JSON.stringify([...set])); } catch { /* ignore */ }
  }
  function loadMap(key) {
    try { return JSON.parse(localStorage.getItem(key) || '{}'); } catch { return {}; }
  }
  function saveMap(key, obj) {
    try { localStorage.setItem(key, JSON.stringify(obj)); } catch { /* ignore */ }
  }

  function domainOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
  }
  function faviconLetter(url, title) {
    const d = domainOf(url);
    const src = d || title || '?';
    return (src.trim()[0] || '?').toUpperCase();
  }
  function colorFor(text) {
    const palette = ['#dcebe7', '#e6ece8', '#ece8df', '#e7ecef', '#ece6e3', '#e4ece6'];
    let h = 0;
    for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
    return palette[h % palette.length];
  }
  function when(ts) {
    if (!ts) return '';
    const d = Date.now() - ts;
    const min = 60000, hr = 3600000, day = 86400000;
    if (d < hr) return Math.max(1, Math.round(d / min)) + 'm ago';
    if (d < day) return Math.round(d / hr) + 'h ago';
    if (d < day * 30) return Math.round(d / day) + 'd ago';
    try { return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); } catch { return ''; }
  }

  function flatten(nodes, path, out) {
    for (const n of nodes || []) {
      const isFolder = !n.url;
      const nextPath = isFolder ? (n.title ? path.concat(n.title) : path) : path;
      if (n.url && isWeb(n.url)) {
        out.push({
          id: n.id,
          title: n.title || n.url,
          url: n.url,
          domain: domainOf(n.url),
          path: path.slice(),
          category: path[path.length - 1] || 'Uncategorized',
          dateAdded: n.dateAdded || 0,
        });
      }
      if (n.children) flatten(n.children, nextPath, out);
    }
    return out;
  }

  async function loadBookmarks() {
    if (!chrome.bookmarks || !chrome.bookmarks.getTree) return [];
    const tree = await new Promise((resolve) => {
      try { chrome.bookmarks.getTree((nodes) => resolve(nodes || [])); } catch { resolve([]); }
    });
    const items = flatten(tree, [], []);
    // dedupe by id (getTree is unique) and keep real items
    return items;
  }

  function getCategories(items) {
    const counts = new Map();
    for (const it of items) {
      const c = it.category || 'Uncategorized';
      counts.set(c, (counts.get(c) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8);
  }

  function matchesFilter(it) {
    switch (state.filter) {
      case 'favorites': return state.favorites.has(it.id);
      case 'recent': return (Date.now() - (it.dateAdded || 0)) < 30 * 86400000;
      case 'visited': return !!state.visits[it.id];
      case 'uncategorized': return !it.path.length || it.category === 'Uncategorized';
      case 'category': return it.category === state.category;
      default: return true;
    }
  }

  function filteredItems() {
    const q = state.query.trim().toLowerCase();
    let items = state.all.filter(matchesFilter);
    if (q) {
      items = items.filter((it) => {
        const hay = [it.title, it.url, it.domain, it.category, ...(it.path || [])].join(' ').toLowerCase();
        return hay.includes(q);
      });
    }
    items.sort((a, b) => {
      if (state.sort === 'az') return a.title.localeCompare(b.title);
      if (state.sort === 'za') return b.title.localeCompare(a.title);
      if (state.sort === 'visited') return (state.visits[b.id] || 0) - (state.visits[a.id] || 0) || (b.dateAdded - a.dateAdded);
      return (b.dateAdded || 0) - (a.dateAdded || 0);
    });
    return items;
  }

  function pageCount(total) { return Math.max(1, Math.ceil(total / state.perPage)); }

  function setFilter(filter, category) {
    state.filter = filter;
    state.category = category || '';
    state.page = 1;
    render();
  }

  function el(tag, attrs, children) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k === 'hidden') n.hidden = !!v;
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else if (k === 'dataset') { for (const [dk, dv] of Object.entries(v)) n.dataset[dk] = dv; }
      else n.setAttribute(k, v);
    }
    for (const c of (children || [])) {
      if (c == null) continue;
      n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return n;
  }

  function icon(name) {
    const ns = 'http:' + '//www.w3.org/2000/svg';
    const s = document.createElementNS(ns, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('fill', 'none');
    s.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '1.7');
    p.setAttribute('stroke-linecap', 'round');
    p.setAttribute('stroke-linejoin', 'round');
    const paths = {
      open: 'M7 17 17 7M7 7h10v10',
      star: 'm12 3.8 2.47 5 5.53.8-4 3.9.94 5.5L12 16.4 7.06 19l.94-5.5-4-3.9 5.53-.8L12 3.8Z',
      edit: 'M4 20h4l10.2-10.2a1 1 0 0 0 0-1.4L16 6.2a1 1 0 0 0-1.4 0L4.4 16.4V20Z',
      trash: 'M5 7h14M9 7V5h6v2M8 7l1 12h6l1-12',
    };
    p.setAttribute('d', paths[name] || paths.open);
    s.appendChild(p);
    return s;
  }

  function render() {
    const cards = $('cards');
    const pagination = $('pagination');
    const resultsInfo = $('results-info');
    const activeFilterLabel = $('active-filter-label');
    const totalCount = $('total-count');
    const clearSearch = $('clear-search');
    if (!cards) return;

    if (totalCount) totalCount.textContent = state.all.length + ' bookmark' + (state.all.length === 1 ? '' : 's');
    if (clearSearch) clearSearch.hidden = !state.query;

    const items = filteredItems();
    const total = items.length;
    const pages = pageCount(total);
    if (state.page > pages) state.page = pages;
    const start = (state.page - 1) * state.perPage;
    const pageItems = items.slice(start, start + state.perPage);

    if (resultsInfo) {
      if (total === 0) resultsInfo.textContent = 'No bookmarks found';
      else {
        const from = start + 1;
        const to = Math.min(start + pageItems.length, total);
        resultsInfo.textContent = 'Showing ' + from + '-' + to + ' of ' + total + ' bookmark' + (total === 1 ? '' : 's');
      }
    }
    if (activeFilterLabel) {
      const labels = { all: 'All bookmarks', favorites: 'Favorites', recent: 'Added in the last 30 days', visited: 'Recently visited', uncategorized: 'Uncategorized' };
      const label = state.filter === 'category' ? ('Category: ' + state.category) : (labels[state.filter] || '');
      activeFilterLabel.textContent = (label && state.filter !== 'all') ? label : '';
    }

    // filter chips active state
    const chips = document.querySelectorAll('.chip[data-filter]');
    for (const chip of chips) {
      const f = chip.getAttribute('data-filter');
      const active = (f === state.filter) || (f === 'category' && state.filter === 'category');
      chip.classList.toggle('active', !!active);
    }
    // category chips
    renderCategoryChips();

    cards.replaceChildren();
    if (!pageItems.length) {
      const empty = el('div', { class: 'empty-state' }, [
        el('h3', { text: state.query ? 'No matching bookmarks' : 'No bookmarks here' }),
        el('p', { text: state.query ? 'Try a different search, or clear your filters to see more bookmarks.' : 'Bookmarks from your browser will appear here. You can also save the current page to your local library.' }),
      ]);
      cards.appendChild(empty);
    } else {
      for (const it of pageItems) cards.appendChild(renderCard(it));
    }

    renderPagination(pagination, pages, total);
  }

  function renderCategoryChips() {
    const wrap = $('filter-chips');
    if (!wrap) return;
    // remove old category chips
    const old = wrap.querySelectorAll('[data-dynamic="1"]');
    for (const n of old) n.remove();
    const cats = getCategories(state.all);
    for (const [name, count] of cats) {
      if (['All bookmarks', 'Favorites', 'Recently added', 'Recently visited', 'Uncategorized'].includes(name)) continue;
      const btn = el('button', { class: 'chip' + (state.filter === 'category' && state.category === name ? ' active' : ''), type: 'button', 'data-filter': 'category', 'data-category': name, 'data-dynamic': '1' }, []);
      btn.appendChild(document.createTextNode(name));
      const c = el('span', { class: 'chip-count', text: String(count) });
      btn.appendChild(c);
      btn.addEventListener('click', () => setFilter('category', name));
      wrap.appendChild(btn);
    }
  }

  function renderCard(it) {
    const fav = state.favorites.has(it.id);
    const letter = faviconLetter(it.url, it.title);
    const avatar = el('div', { class: 'favicon', text: letter, title: it.domain || it.title });
    avatar.style.background = colorFor(it.domain || it.title);

    const title = el('p', { class: 'card-title', text: it.title, title: it.title });
    const domain = el('p', { class: 'card-domain', text: it.domain || it.url, title: it.url });
    const main = el('div', { class: 'card-main' }, [title, domain]);
    const top = el('div', { class: 'card-top' }, [avatar, main]);

    const desc = el('p', { class: 'card-desc', text: it.path.length ? it.path.join(' / ') : '' });

    const tags = el('div', { class: 'card-tags' }, []);
    const tagValues = [];
    if (it.category && it.category !== 'Uncategorized') tagValues.push(it.category);
    for (const p of it.path) { if (p !== it.category && !tagValues.includes(p)) tagValues.push(p); }
    const shown = tagValues.slice(0, 2);
    for (const t of shown) tags.appendChild(el('span', { class: 'tag-pill', text: t, title: t }));
    if (tagValues.length > shown.length) tags.appendChild(el('span', { class: 'tag-pill more', text: '+' + (tagValues.length - shown.length) }));

    const age = el('span', { class: 'card-age', text: when(state.visits[it.id] || it.dateAdded) });

    const openBtn = el('button', { class: 'open-btn', type: 'button', text: 'Open' });
    openBtn.addEventListener('click', () => {
      state.visits[it.id] = Date.now();
      saveMap('bm_visits', state.visits);
      try { chrome.tabs.create({ url: it.url }); } catch { window.open(it.url, '_blank'); }
    });

    const favBtn = el('button', { class: 'icon-btn' + (fav ? ' fav-on' : ''), type: 'button', title: fav ? 'Remove favorite' : 'Add to favorites', 'aria-label': fav ? 'Remove favorite' : 'Add to favorites' }, [icon('star')]);
    favBtn.addEventListener('click', () => {
      if (state.favorites.has(it.id)) state.favorites.delete(it.id); else state.favorites.add(it.id);
      saveSet('bm_favs', state.favorites);
      render();
    });

    const editBtn = el('button', { class: 'icon-btn', type: 'button', title: 'Edit title', 'aria-label': 'Edit title' }, [icon('edit')]);
    editBtn.addEventListener('click', () => {
      if (main.querySelector('.edit-row')) return;
      const input = el('input', { type: 'text', value: it.title, maxlength: '200' });
      input.style.width = '100%';
      input.style.padding = '6px 8px';
      input.style.border = '1px solid #b9c8c2';
      input.style.borderRadius = '6px';
      input.style.font = '13px "Segoe UI", system-ui, sans-serif';
      const save = el('button', { class: 'btn primary', type: 'button', text: 'Save' });
      save.style.padding = '5px 10px';
      save.style.fontSize = '11px';
      const cancel = el('button', { class: 'btn ghost', type: 'button', text: 'Cancel' });
      cancel.style.padding = '5px 8px';
      cancel.style.fontSize = '11px';
      const row = el('div', { class: 'edit-row' }, [input, save, cancel]);
      row.style.display = 'flex';
      row.style.gap = '6px';
      row.style.marginTop = '6px';
      row.style.alignItems = 'center';
      main.appendChild(row);
      input.focus();
      cancel.addEventListener('click', () => row.remove());
      save.addEventListener('click', () => {
        const next = input.value.trim();
        if (!next) return;
        try {
          chrome.bookmarks.update(it.id, { title: next }, () => {
            it.title = next;
            render();
          });
        } catch { row.remove(); }
      });
    });

    const delBtn = el('button', { class: 'icon-btn danger', type: 'button', title: 'Delete bookmark', 'aria-label': 'Delete bookmark' }, [icon('trash')]);
    delBtn.addEventListener('click', () => {
      if (!confirm('Delete "' + it.title + '" from your browser bookmarks?')) return;
      try {
        chrome.bookmarks.remove(it.id, () => {
          state.all = state.all.filter((x) => x.id !== it.id);
          state.favorites.delete(it.id);
          saveSet('bm_favs', state.favorites);
          render();
        });
      } catch { /* ignore */ }
    });

    const actions = el('div', { class: 'card-actions' }, [favBtn, editBtn, delBtn, openBtn]);
    const footer = el('div', { class: 'card-footer' }, [age, actions]);

    return el('article', { class: 'card' }, [top, desc, tags, footer]);
  }

  function renderPagination(container, pages, total) {
    if (!container) return;
    container.replaceChildren();
    if (total <= state.perPage) return;

    const makeBtn = (label, page, opts) => {
      const b = el('button', { class: 'page-btn' + (opts && opts.nav ? ' nav' : '') + (opts && opts.active ? ' active' : ''), type: 'button', text: label });
      b.disabled = !!(opts && opts.disabled);
      if (!b.disabled) b.addEventListener('click', () => { state.page = page; render(); const c = $('cards'); if (c) c.scrollIntoView({ block: 'nearest' }); });
      return b;
    };

    container.appendChild(makeBtn('Prev', state.page - 1, { nav: true, disabled: state.page <= 1 }));

    const windowSize = 5;
    let start = Math.max(1, state.page - Math.floor(windowSize / 2));
    let end = Math.min(pages, start + windowSize - 1);
    if (end - start < windowSize - 1) start = Math.max(1, end - windowSize + 1);

    if (start > 1) {
      container.appendChild(makeBtn('1', 1, { active: state.page === 1 }));
      if (start > 2) container.appendChild(el('span', { class: 'page-ellipsis', text: '...' }));
    }
    for (let p = start; p <= end; p++) {
      container.appendChild(makeBtn(String(p), p, { active: p === state.page }));
    }
    if (end < pages) {
      if (end < pages - 1) container.appendChild(el('span', { class: 'page-ellipsis', text: '...' }));
      container.appendChild(makeBtn(String(pages), pages, { active: state.page === pages }));
    }

    container.appendChild(makeBtn('Next', state.page + 1, { nav: true, disabled: state.page >= pages }));
  }

  function wireDashboard() {
    const search = $('search');
    const clearSearch = $('clear-search');
    const sort = $('sort');
    const toggleSave = $('toggle-save');
    const closeSave = $('close-save');
    const savePanel = $('save-panel');

    if (toggleSave && savePanel) {
      toggleSave.addEventListener('click', () => {
        savePanel.hidden = !savePanel.hidden;
        if (!savePanel.hidden) {
          const t = $('tags');
          if (t) t.focus();
        }
      });
    }
    if (closeSave && savePanel) {
      closeSave.addEventListener('click', () => { savePanel.hidden = true; });
    }

    if (search) {
      search.addEventListener('input', () => {
        state.query = search.value;
        state.page = 1;
        render();
      });
    }
    if (clearSearch && search) {
      clearSearch.addEventListener('click', () => {
        search.value = '';
        state.query = '';
        state.page = 1;
        render();
        search.focus();
      });
    }
    if (sort) {
      sort.addEventListener('change', () => {
        state.sort = sort.value;
        state.page = 1;
        render();
      });
    }

    const chips = document.querySelectorAll('.chip[data-filter]');
    for (const chip of chips) {
      const f = chip.getAttribute('data-filter');
      if (f === 'category') continue; // dynamic
      chip.addEventListener('click', () => setFilter(f));
    }
  }

  async function initDashboard() {
    if (!$('cards')) return; // test environment / missing dashboard DOM
    wireDashboard();
    try {
      state.all = await loadBookmarks();
    } catch {
      state.all = [];
    }
    render();
  }

  async function init() {
    // Run save flow first (keeps test contract)
    await initSave();
    // Then dashboard (defensive)
    await initDashboard();
  }

  init();
})();



