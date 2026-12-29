// SPA router + list/reader views.
// Requires window.Player (loaded by player.js first).

(function () {
  'use strict';

  // ── Router ───────────────────────────────────────────────────────────────────

  function navigate(hash) {
    window.location.hash = hash;
  }
  window.navigate = navigate; // exposed for player.js

  function route() {
    const hash = window.location.hash || '#list';
    if (hash === '#list' || hash === '' || hash === '#') {
      showListView();
    } else if (hash.startsWith('#reader/')) {
      const id = parseInt(hash.slice(8), 10);
      if (!isNaN(id)) showReaderView(id);
      else showListView();
    } else if (hash === '#settings') {
      showSettingsView();
    } else if (hash === '#playlists') {
      showPlaylistsView();
    } else {
      showListView();
    }
  }

  window.addEventListener('hashchange', route);

  // ── Shared utils ─────────────────────────────────────────────────────────────

  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // YYYY-MM-DD is a calendar day. Parsing it as an instant is the previous evening locally.
  function calendarDay(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? '').trim());
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const d = new Date(Date.UTC(year, month - 1, day));
    if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
    return d;
  }

  function fmtDate(iso) {
    const raw = String(iso ?? '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      const day = calendarDay(raw);
      return day
        ? day.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
        : raw;
    }
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function fmtDateShort(iso) {
    const raw = String(iso ?? '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      const day = calendarDay(raw);
      return day
        ? day.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
        : raw;
    }
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function fmtSmartDate(iso) {
    if (!iso) return '–';
    const raw = String(iso).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      const day = calendarDay(raw);
      if (!day) return '–';
      const base = day.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
      const yearAgo = new Date();
      const cutoff = (yearAgo.getFullYear() - 1) + '-'
        + String(yearAgo.getMonth() + 1).padStart(2, '0') + '-'
        + String(yearAgo.getDate()).padStart(2, '0');
      return raw >= cutoff ? base : base + " '" + raw.slice(2, 4);
    }
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '–';
    const yearAgo = new Date();
    yearAgo.setFullYear(yearAgo.getFullYear() - 1);
    const base = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return d >= yearAgo ? base : base + " '" + String(d.getFullYear()).slice(2);
  }

  function openUrl(url) {
    const a = document.createElement('a');
    a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
  }

  function copyText(text) {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:-9999px;left:0;width:2em;height:2em;opacity:0;';
    document.body.appendChild(ta);
    ta.focus(); ta.select(); ta.setSelectionRange(0, text.length);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    document.body.removeChild(ta);
    if (ok) return Promise.resolve();
    if (navigator.clipboard && navigator.clipboard.writeText)
      return navigator.clipboard.writeText(text).catch(() => Promise.resolve());
    return Promise.resolve();
  }

  // Shown in Settings. Bump together with CACHE in sw.js.
  const APP_VERSION = 29;

  const CATEGORY_NAMES = { youtube: 'YouTube', ars_technica: 'Ars Technica', x: 'X', web: 'Web article', ai_update: 'AI Update', spudtronomy: 'Spudtronomy' };
  function categoryDisplayName(s) {
    return CATEGORY_NAMES[s] ?? s.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  }

  // ── List view state ──────────────────────────────────────────────────────────

  let current        = null;
  let fetchTimer     = null;
  let previewTimer   = null;
  let previewGen     = 0;
  let sortBy         = 'added_at';
  let sortDir        = 'desc';
  let allLabels      = [];
  let selectedIds    = new Set();
  let trashActive    = false;
  let activeCategory = '';
  let filterText     = '';
  let filterLabels   = [];
  let filterMode     = 'or';
  let filterAfter    = '';
  let filterBefore   = '';
  let listVideos     = [];   // last loaded list (for player queue)

  const STATE_KEY = 'watchlist-state';

  function saveState() {
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify({
        filterText, filterLabels, filterMode, filterAfter, filterBefore,
        sortBy, sortDir, activeCategory, trashActive, scrollY: window.scrollY,
      }));
    } catch {}
  }

  function restoreListState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STATE_KEY) || 'null');
      if (!saved) return 0;
      filterText     = saved.filterText     || '';
      filterLabels   = saved.filterLabels   || [];
      filterMode     = saved.filterMode     || 'or';
      filterAfter    = saved.filterAfter    || '';
      filterBefore   = saved.filterBefore   || '';
      sortBy         = saved.sortBy         || 'added_at';
      sortDir        = saved.sortDir        || 'desc';
      activeCategory = saved.activeCategory || '';
      trashActive    = !!saved.trashActive;
      return saved.scrollY || 0;
    } catch {}
    return 0;
  }

  // ── List view render ─────────────────────────────────────────────────────────

  function buildListHTML() {
    return `
<div class="list-container">
  <div class="list-header-row">
    <h1>📺 Watchlist</h1>
    <span class="count" id="count"></span>
    <button class="btn-ghost sm" id="btn-labels">Labels</button>
    <button class="btn-ghost sm trash-btn" id="btn-show-trash">Trash</button>
    <button class="btn-ghost sm add-btn" id="btn-show-add">+ Add</button>
    <button class="btn-ghost sm" id="btn-nav-playlists">Playlists</button>
    <button class="btn-ghost icon-btn" id="btn-nav-settings" title="Settings" aria-label="Settings"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/></svg></button>
  </div>

  <div class="filter-row">
    <div class="filter-search-wrap">
      <input type="search" class="filter-search" id="filter-text" placeholder="Search title or channel…"
        autocomplete="off" autocorrect="off" spellcheck="false" value="${esc(filterText)}">
      <button type="button" class="filter-search-clear" id="btn-clear-search" title="Clear search" aria-label="Clear search"${filterText ? '' : ' hidden'}>×</button>
    </div>
    <select id="category-filter" class="category-select">
      <option value="">All</option>
    </select>
    <button class="btn-ghost" id="btn-filter-labels">Filter</button>
  </div>

  <div class="sort-row">
    <span class="sort-label">Sort</span>
    <select id="sort-field" class="sort-select">
      <option value="added_at"${sortBy === 'added_at' ? ' selected' : ''}>Date added</option>
      <option value="published_at"${sortBy === 'published_at' ? ' selected' : ''}>Date posted</option>
      <option value="status"${sortBy === 'status' ? ' selected' : ''}>Status</option>
      <option value="channel_name"${sortBy === 'channel_name' ? ' selected' : ''}>Channel</option>
      <option value="title"${sortBy === 'title' ? ' selected' : ''}>Title</option>
    </select>
    <button class="sort-dir ${sortDir}" id="sort-dir" title="Toggle sort direction">${sortDir === 'asc' ? '↑' : '↓'}</button>
  </div>

  <div class="list-col-header" aria-hidden="true">
    <span>Channel</span><span>Title</span><span>Status</span><span>Added</span>
  </div>

  <div class="bulk-bar" id="bulk-bar" style="${trashActive ? '' : 'display:none'}">
    <button class="bulk-btn sel-all" id="btn-select-all">Select all</button>
    <span class="bulk-count" id="bulk-count">0 selected</span>
    <button class="bulk-btn restore" id="btn-bulk-restore" disabled>Restore</button>
    <button class="bulk-btn del"     id="btn-bulk-delete"  disabled>Delete</button>
  </div>

  <ul id="list"></ul>
  <div class="empty" id="empty" style="display:none">Nothing here.</div>
</div>`;
  }

  function wireListHandlers() {
    document.getElementById('btn-labels').addEventListener('click', openLabelsModal);
    document.getElementById('btn-show-trash').addEventListener('click', () => {
      trashActive = !trashActive; selectedIds.clear(); load();
    });
    document.getElementById('btn-show-add').addEventListener('click', openAddModal);
    document.getElementById('btn-nav-playlists').addEventListener('click', () => navigate('#playlists'));
    document.getElementById('btn-nav-settings').addEventListener('click', () => navigate('#settings'));
    document.getElementById('sort-field').addEventListener('change', e => { sortBy = e.target.value; load(); });
    document.getElementById('sort-dir').addEventListener('click', () => {
      sortDir = sortDir === 'desc' ? 'asc' : 'desc';
      const btn = document.getElementById('sort-dir');
      btn.textContent = sortDir === 'asc' ? '↑' : '↓';
      btn.className   = 'sort-dir ' + sortDir;
      load();
    });
    document.getElementById('btn-filter-labels').addEventListener('click', () => {
      buildFilterModal(); document.getElementById('filter-overlay').classList.add('open');
    });
    document.getElementById('filter-text').addEventListener('input', e => {
      clearTimeout(fetchTimer);
      filterText = e.target.value.trim();
      syncSearchClear();
      fetchTimer = setTimeout(load, 300);
    });
    document.getElementById('btn-clear-search').addEventListener('click', () => {
      clearTimeout(fetchTimer);
      const input = document.getElementById('filter-text');
      input.value = '';
      filterText = '';
      syncSearchClear();
      input.focus();
      load();
    });
    document.getElementById('btn-select-all').addEventListener('click', () => {
      const cards = document.querySelectorAll('#list .video-card.selectable');
      const allSel = cards.length > 0 && [...cards].every(c => c.classList.contains('selected'));
      if (allSel) { cards.forEach(c => { c.classList.remove('selected'); selectedIds.delete(c.dataset.id); }); }
      else        { cards.forEach(c => { c.classList.add('selected');    selectedIds.add(c.dataset.id);    }); }
      updateBulkBar();
    });
    document.getElementById('btn-bulk-restore').addEventListener('click', function () {
      confirmBulkAction(this, async () => {
        await Promise.all([...selectedIds].map(id =>
          fetch('/api/videos/' + id + '/restore', { method: 'POST' })));
        selectedIds.clear(); load();
      });
    });
    document.getElementById('btn-bulk-delete').addEventListener('click', function () {
      confirmBulkAction(this, async () => {
        await Promise.all([...selectedIds].map(id =>
          fetch('/api/videos/' + id, { method: 'DELETE' })));
        selectedIds.clear(); load();
      });
    });
    document.getElementById('list').addEventListener('click', onListClick);
    document.getElementById('category-filter').addEventListener('change', e => {
      activeCategory = e.target.value;
      e.target.classList.toggle('active', !!activeCategory);
      load();
    });
  }

  let listEverMounted = false;

  function readSavedScrollY() {
    try { return JSON.parse(localStorage.getItem(STATE_KEY) || 'null')?.scrollY || 0; } catch { return 0; }
  }

  async function showListView() {
    const view = document.getElementById('view');
    const alreadyInDom = !!view.querySelector('.list-container');
    let scrollToY = 0;
    if (!alreadyInDom) {
      scrollToY = listEverMounted ? readSavedScrollY() : restoreListState();
      view.innerHTML = buildListHTML();
      wireListHandlers();
      listEverMounted = true;
    } else {
      scrollToY = readSavedScrollY();
    }

    updateFilterBtn();

    const trashBtn = document.getElementById('btn-show-trash');
    if (trashBtn) {
      trashBtn.classList.toggle('active', trashActive);
      document.getElementById('bulk-bar').style.display = trashActive ? '' : 'none';
    }

    await loadLabels();
    await loadCategories();
    await load();
    if (scrollToY) window.scrollTo(0, scrollToY);
  }

  function buildFilterParams() {
    const p = new URLSearchParams();
    const activeLabels = trashActive ? [2, ...filterLabels] : filterLabels;
    if (filterText)           p.set('q',         filterText);
    if (activeLabels.length)  p.set('labels',     activeLabels.join(','));
    if (activeLabels.length > 1) p.set('label_mode', trashActive ? 'and' : filterMode);
    if (filterAfter)          p.set('after',      filterAfter);
    if (filterBefore)         p.set('before',     filterBefore);
    if (activeCategory)       p.set('source',     activeCategory);
    return p;
  }

  async function loadLabels() {
    allLabels = await fetch('/api/labels').then(r => r.json());
  }

  function userLabels() {
    return allLabels.filter(l => l.id !== 1 && l.id !== 2);
  }

  function syncSearchClear() {
    const input = document.getElementById('filter-text');
    const btn = document.getElementById('btn-clear-search');
    if (!input || !btn) return;
    btn.hidden = !input.value;
  }

  async function loadCategories() {
    try {
      const cats = await fetch('/api/categories').then(r => r.json());
      const sel = document.getElementById('category-filter');
      if (!sel) return;
      while (sel.options.length > 1) sel.remove(1);
      for (const cat of cats) {
        const opt = document.createElement('option');
        opt.value = cat.source;
        opt.textContent = categoryDisplayName(cat.source) + ' (' + cat.count + ')';
        sel.appendChild(opt);
      }
      if (activeCategory) { sel.value = activeCategory; sel.classList.add('active'); }
    } catch {}
  }

  async function load() {
    const params = buildFilterParams();
    const data = await fetch('/api/videos?' + params).then(r => r.json());
    listVideos = data.videos || [];
    render(listVideos);
    updateTrashBtn(data.trash_count || 0);
    Player.setQueue(listVideos);
    saveState();
  }

  function sortVideos(videos) {
    const statusOrder = { new: 0, started: 1 };
    return [...videos].sort((a, b) => {
      let va, vb;
      if (sortBy === 'added_at') {
        va = new Date(a.added_at).getTime(); vb = new Date(b.added_at).getTime();
      } else if (sortBy === 'published_at') {
        va = a.published_at ? new Date(a.published_at).getTime() : -Infinity;
        vb = b.published_at ? new Date(b.published_at).getTime() : -Infinity;
      } else if (sortBy === 'status') {
        va = statusOrder[a.status] ?? 9; vb = statusOrder[b.status] ?? 9;
      } else {
        va = (a[sortBy] || '').toLowerCase(); vb = (b[sortBy] || '').toLowerCase();
      }
      if (va < vb) return sortDir === 'asc' ? -1 : 1;
      if (va > vb) return sortDir === 'asc' ?  1 : -1;
      return 0;
    });
  }

  function render(videos) {
    const listEl  = document.getElementById('list');
    const emptyEl = document.getElementById('empty');
    const countEl = document.getElementById('count');
    if (!listEl) return;

    if (!videos.length) {
      listEl.innerHTML = ''; emptyEl.style.display = ''; countEl.textContent = ''; return;
    }
    emptyEl.style.display = 'none';
    const nNew      = videos.filter(v => v.status === 'new').length;
    const nStarted  = videos.filter(v => v.status === 'started').length;
    const nFinished = videos.filter(v => v.status === 'finished').length;
    countEl.textContent = [
      nNew      && nNew      + ' new',
      nStarted  && nStarted  + ' started',
      nFinished && nFinished + ' finished',
    ].filter(Boolean).join(', ');

    const trash = trashActive;
    listEl.innerHTML = sortVideos(videos).map(v => {
      const badge = v.status === 'finished'
        ? '<span class="badge badge-finished">Finished</span>'
        : v.status === 'started'
          ? '<span class="badge badge-started">Started</span>'
          : '<span class="badge badge-new">New</span>';
      const displayLabels = trash
        ? (v.labels || [])
        : (v.labels || []).filter(l => l.label_id !== 2);
      const chipsHtml = displayLabels.length
        ? '<div class="card-chips-row label-chips">' +
          displayLabels.map(l =>
            '<span class="label-chip">' + esc(l.label_name) +
            ' <span class="label-chip-date">· ' + fmtDateShort(l.labeled_at) + '</span></span>'
          ).join('') + '</div>'
        : '';
      const labelsJson = esc(JSON.stringify(v.labels || []));
      const sel = selectedIds.has(String(v.id));
      const audioSt = v.audio_status || 'none';
      const audioIcon = !trash && (v.content_type === 'article' || v.content_type === 'video')
        ? (audioSt === 'pending' || audioSt === 'generating'
            ? '<span class="card-audio-icon spinning" title="Fetching audio…">⚙</span>'
            : audioSt === 'failed'
              ? '<button class="card-audio-icon audio-failed-btn" data-id="' + v.id + '" title="Audio failed — tap for error">⚠</button>'
              : '')
        : '';
      return '<li class="video-card' + (trash ? ' selectable' : '') + (sel ? ' selected' : '') + '"' +
        ' data-id="' + v.id + '" data-title="' + esc(v.title) + '"' +
        ' data-url="' + esc(v.url) + '" data-status="' + v.status + '"' +
        ' data-content-type="' + esc(v.content_type || 'video') + '"' +
        ' data-source="' + esc(v.source || 'youtube') + '"' +
        ' data-emoji="' + esc(v.emoji || '') + '"' +
        ' data-channel="' + esc(v.channel_name || '') + '"' +
        ' data-summary="' + esc(v.summary || '') + '"' +
        ' data-labels="' + labelsJson + '"' +
        ' data-audio-status="' + audioSt + '"' +
        ' data-audio-error="' + esc(v.audio_error || '') + '">' +
        '<span class="card-channel">' + esc(v.emoji) + ' ' + esc(v.channel_name) + '</span>' +
        '<span class="card-title">' + esc(v.title) + '</span>' +
        '<div class="card-footer">' +
          '<span class="card-badge">' + badge +
            (v.audio_fetched_at ? '<span class="fetched-icon" title="Fetched by Overcast">🦴</span>' : '') +
          '</span>' +
          '<div class="card-dates">' +
            '<span class="card-date-item">✎ ' + fmtSmartDate(v.published_at) + '</span>' +
            '<span class="card-date-item">↓ ' + fmtSmartDate(v.added_at) + '</span>' +
          '</div>' +
          '<div class="card-actions">' +
            audioIcon +
            (trash ? '' : '<button class="card-menu-btn" data-id="' + v.id + '" title="More options">···</button>') +
            '<button class="card-trash-btn" data-id="' + v.id + '" title="Move to Trash">🗑</button>' +
          '</div>' +
        '</div>' +
        chipsHtml +
        '</li>';
    }).join('');
  }

  function updateTrashBtn(count) {
    const btn = document.getElementById('btn-show-trash');
    if (!btn) return;
    btn.textContent = trashActive ? 'Exit Trash' : (count > 0 ? 'Trash (' + count + ')' : 'Trash');
    btn.classList.toggle('has-items', !trashActive && count > 0);
    btn.classList.toggle('active', trashActive);
    const bar = document.getElementById('bulk-bar');
    if (bar) bar.style.display = trashActive ? '' : 'none';
    if (!trashActive) selectedIds.clear();
    updateBulkBar();
  }

  function updateTrashBtnClass(count) { updateTrashBtn(count); }

  function updateBulkBar() {
    const n = selectedIds.size;
    const el = document.getElementById('bulk-count');
    if (el) el.textContent = n === 0 ? '0 selected' : n + ' selected';
    const btnR = document.getElementById('btn-bulk-restore');
    const btnD = document.getElementById('btn-bulk-delete');
    if (btnR) btnR.disabled = n === 0;
    if (btnD) btnD.disabled = n === 0;
  }

  function confirmTap(btn, onConfirm) {
    if (btn.dataset.confirm === 'pending') {
      clearTimeout(btn._confirmTimer);
      btn.classList.remove('confirming');
      delete btn.dataset.confirm;
      btn.textContent = btn.dataset.orig;
      onConfirm();
      return;
    }
    btn.dataset.orig = btn.textContent;
    btn.dataset.confirm = 'pending';
    btn.textContent = 'Sure?';
    btn.classList.add('confirming');
    btn._confirmTimer = setTimeout(function() {
      delete btn.dataset.confirm;
      btn.textContent = btn.dataset.orig;
      btn.classList.remove('confirming');
    }, 2500);
  }

  function confirmBulkAction(btn, onConfirm) {
    if (btn.dataset.confirm === 'pending') { onConfirm(); return; }
    btn.dataset.confirm = 'pending';
    const orig = btn.textContent;
    btn.textContent = 'Sure? (' + selectedIds.size + ')';
    btn.classList.add('confirming');
    btn._confirmTimer = setTimeout(() => {
      btn.dataset.confirm = ''; btn.textContent = orig;
    }, 3000);
  }

  // ── Card & action modal ──────────────────────────────────────────────────────

  async function onListClick(e) {
    const trashBtn = e.target.closest('.card-trash-btn');
    if (trashBtn) {
      confirmTap(trashBtn, async () => {
        await fetch('/api/videos/' + trashBtn.dataset.id + '/trash', { method: 'POST' });
        load();
      });
      return;
    }

    const failedBtn = e.target.closest('.audio-failed-btn');
    if (failedBtn) {
      const card = failedBtn.closest('.video-card');
      const err = card?.dataset.audioError || 'Unknown error';
      alert('Audio generation failed:\n' + err);
      return;
    }

    const menuBtn = e.target.closest('.card-menu-btn');
    if (menuBtn) {
      const card = menuBtn.closest('.video-card');
      if (!card) return;
      let labels = [];
      try { labels = JSON.parse(card.dataset.labels || '[]'); } catch {}
      current = {
        id: card.dataset.id, title: card.dataset.title, url: card.dataset.url,
        status: card.dataset.status, contentType: card.dataset.contentType || 'video',
        source: card.dataset.source || 'youtube', emoji: card.dataset.emoji || '',
        channel_name: card.dataset.channel || '', summary: card.dataset.summary || '', labels,
        audioStatus: card.dataset.audioStatus || 'none',
      };
      openMenuModal(current);
      return;
    }

    const card = e.target.closest('.video-card');
    if (!card) return;

    if (card.classList.contains('selectable')) {
      const id = card.dataset.id;
      if (selectedIds.has(id)) { selectedIds.delete(id); card.classList.remove('selected'); }
      else                     { selectedIds.add(id);    card.classList.add('selected');    }
      updateBulkBar(); return;
    }

    // Direct primary action — no modal
    const id          = card.dataset.id;
    const contentType = card.dataset.contentType || 'video';
    const url         = card.dataset.url;
    const status      = card.dataset.status;

    if (status === 'new')
      fetch('/api/videos/' + id + '/started', { method: 'POST' }).catch(() => {});
    navigate('#reader/' + id);
  }

  function openMenuModal(v) {
    document.getElementById('action-title').textContent       = v.title;
    document.getElementById('action-url').textContent         = v.url;
    document.getElementById('action-url-row').style.display   = '';
    document.getElementById('action-modal-label').textContent = (v.emoji ? v.emoji + ' ' : '') + v.channel_name;
    buildActionBtns(v.status, v.contentType);
    document.getElementById('action-overlay').classList.add('open');
  }

  function buildActionBtns(status, contentType) {
    const el = document.getElementById('action-btns');
    const isArticle = contentType === 'article';
    const audioSt = current ? current.audioStatus : 'none';
    const audioLabel = (audioSt === 'pending' || audioSt === 'generating')
      ? 'Fetching audio…'
      : audioSt === 'ready' ? 'Play audio' : 'Download audio';
    const canOpen = /^https?:\/\//i.test((current && current.url) || '');
    el.innerHTML =
      (canOpen ? '<button class="btn btn-muted" id="ab-source">Open original ↗</button>' : '') +
      (!isArticle
        ? '<button class="btn btn-muted" id="ab-play-audio"' +
          (audioSt === 'pending' || audioSt === 'generating' ? ' disabled' : '') + '>' +
          audioLabel + '</button>'
        : '') +
      (current && current.source === 'youtube' ? '<button class="btn btn-muted" id="ab-summary">Summary</button>' : '') +
      '<button class="btn btn-muted"   id="ab-fileinfo">File Info…</button>' +
      '<div class="modal-divider"></div>' +
      '<button class="btn btn-indigo"  id="ab-labels">Labels…</button>' +
      '<button class="btn btn-cancel"  id="ab-cancel">Cancel</button>';

    const sourceBtn = document.getElementById('ab-source');
    if (sourceBtn) sourceBtn.addEventListener('click', () => {
      if (!current) return;
      const url = current.url;
      openUrl(url); closeActionModal();
    });
    const playAudioBtn = document.getElementById('ab-play-audio');
    if (playAudioBtn) playAudioBtn.addEventListener('click', () => {
      if (!current) return;
      const id = current.id;
      const audioSt = current.audioStatus || 'none';
      const meta = { ...current };
      closeActionModal();
      if (audioSt === 'ready') {
        // Audio ready — load into player (stay in list, use mini-player)
        Player.load(meta);
      } else {
        // Not ready — navigate to reader which shows the Download Audio button
        navigate('#reader/' + id);
      }
    });
    const summaryBtn = document.getElementById('ab-summary');
    if (summaryBtn) summaryBtn.addEventListener('click', () => {
      if (!current) return;
      const v = { ...current }; closeActionModal(); openSummaryOverlay(v);
    });
    document.getElementById('ab-labels').addEventListener('click', showLabelEditor);
    document.getElementById('ab-fileinfo').addEventListener('click', showFileInfo);
    document.getElementById('ab-cancel').addEventListener('click', closeActionModal);
  }

  function fmtBytes(n) {
    if (n == null) return '–';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function fmtDuration(seconds) {
    if (seconds == null) return '–';
    const m = Math.floor(seconds / 60);
    const s = Math.round(seconds % 60);
    return m + ':' + String(s).padStart(2, '0');
  }

  async function showFileInfo() {
    if (!current) return;
    const id = current.id;
    document.getElementById('action-modal-label').textContent = 'File info';
    document.getElementById('action-url-row').style.display = 'none';
    const el = document.getElementById('action-btns');
    el.innerHTML = '<p class="file-info-loading">Loading…</p>' +
      '<button class="btn btn-cancel" id="ab-fileinfo-back">Back</button>';
    document.getElementById('ab-fileinfo-back').addEventListener('click', () => {
      document.getElementById('action-url-row').style.display = '';
      document.getElementById('action-modal-label').textContent =
        current ? (current.emoji ? current.emoji + ' ' : '') + current.channel_name : '';
      buildActionBtns(current.status, current.contentType);
    });

    let info;
    try { info = await fetch('/api/videos/' + id + '/fileinfo').then(r => r.json()); }
    catch { info = null; }
    if (!current || current.id !== id) return; // modal moved on while we were fetching

    function row(label, value) {
      return '<div class="file-info-row"><span class="file-info-key">' + esc(label) + '</span>' +
        '<span class="file-info-val">' + esc(value) + '</span></div>';
    }

    let html = '<div class="file-info-block">' +
      '<div class="file-info-heading">Item</div>' +
      row('Added to watchlist', fmtDate(info?.added_at)) +
      row('Content created', info?.published_at ? fmtDate(info.published_at) : '–') +
      '</div>';

    if (info?.audio) {
      const a = info.audio;
      html += '<div class="file-info-block">' +
        '<div class="file-info-heading">Audio file</div>' +
        row('Location', a.path) +
        row('Size', fmtBytes(a.size)) +
        row('Duration', fmtDuration(a.duration_seconds)) +
        (a.voice ? row('Voice', a.voice) : '') +
        row('Generated', a.generated_at ? fmtDate(a.generated_at) : '–') +
        row('Downloaded by Overcast', a.fetched_at ? fmtDate(a.fetched_at) : 'not yet') +
        '</div>';
    } else {
      html += '<div class="file-info-block"><div class="file-info-heading">Audio file</div>' +
        '<p class="file-info-empty">No audio file.</p></div>';
    }

    if (info?.text) {
      const t = info.text;
      html += '<div class="file-info-block">' +
        '<div class="file-info-heading">Text / transcript file</div>' +
        row('Location', t.path) +
        row('Size', fmtBytes(t.size)) +
        row('Modified', fmtDate(t.modified_at)) +
        '</div>';
    } else {
      html += '<div class="file-info-block"><div class="file-info-heading">Text / transcript file</div>' +
        '<p class="file-info-empty">No text file.</p></div>';
    }

    el.innerHTML = html + '<button class="btn btn-cancel" id="ab-fileinfo-back">Back</button>';
    document.getElementById('ab-fileinfo-back').addEventListener('click', () => {
      document.getElementById('action-url-row').style.display = '';
      document.getElementById('action-modal-label').textContent =
        current ? (current.emoji ? current.emoji + ' ' : '') + current.channel_name : '';
      buildActionBtns(current.status, current.contentType);
    });
  }

  async function showLabelEditor() {
    if (!current) return;
    if (!allLabels.length) await loadLabels();
    document.getElementById('action-modal-label').textContent = 'Edit labels';
    document.getElementById('action-url-row').style.display = 'none';
    const currentLabelIds = (current.labels || []).map(l => l.label_id);
    const labeledAtMap = {};
    (current.labels || []).forEach(l => { labeledAtMap[l.label_id] = l.labeled_at; });
    const el = document.getElementById('action-btns');
    el.innerHTML =
      '<div class="label-picker" id="label-editor-picker">' +
      allLabels.map(l => {
        const on = currentLabelIds.includes(l.id);
        const since = on ? '<span class="label-picker-since">since ' + fmtDateShort(labeledAtMap[l.id]) + '</span>' : '';
        return '<div class="label-picker-item' + (on ? ' selected' : '') + '" data-label-id="' + l.id + '">' +
          '<span class="label-picker-check">' + (on ? '✓' : '') + '</span>' +
          '<span class="label-picker-name">' + esc(l.name) + '</span>' + since + '</div>';
      }).join('') +
      '</div>' +
      '<button class="btn btn-indigo" id="ab-labels-apply">Apply</button>' +
      '<button class="btn btn-cancel" id="ab-labels-back">Cancel</button>';

    document.getElementById('label-editor-picker').addEventListener('click', e => {
      const item = e.target.closest('.label-picker-item');
      if (!item) return;
      const on = item.classList.toggle('selected');
      item.querySelector('.label-picker-check').textContent = on ? '✓' : '';
    });
    document.getElementById('ab-labels-apply').addEventListener('click', async () => {
      if (!current) return;
      const id = current.id; // capture before closeActionModal nulls current
      const selected = Array.from(
        document.querySelectorAll('#label-editor-picker .label-picker-item.selected')
      ).map(el => parseInt(el.dataset.labelId, 10));
      await fetch('/api/videos/' + id + '/labels', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ labelIds: selected }),
      });
      closeActionModal();
      if (window.location.hash.startsWith('#reader/')) {
        // Update the reader label chips in-place — load() won't reach DOM in reader view
        fetch('/api/videos/' + id).then(r => r.json()).then(v => {
          const displayLabels = (v.labels || []).filter(l => l.label_id !== 1 && l.label_id !== 2);
          const chipsHtml = displayLabels.map(l =>
            '<span class="label-chip">' + esc(l.label_name) + '</span>'
          ).join('');
          const header = document.querySelector('.reader-header');
          if (!header) return;
          let chipsDiv = header.querySelector('.reader-label-chips');
          if (chipsHtml) {
            if (chipsDiv) { chipsDiv.innerHTML = chipsHtml; }
            else {
              const div = document.createElement('div');
              div.className = 'reader-label-chips';
              div.innerHTML = chipsHtml;
              header.querySelector('.reader-channel').insertAdjacentElement('afterend', div);
            }
          } else {
            if (chipsDiv) chipsDiv.remove();
          }
        }).catch(() => {});
      } else {
        load();
      }
    });
    document.getElementById('ab-labels-back').addEventListener('click', () => {
      document.getElementById('action-url-row').style.display = '';
      document.getElementById('action-modal-label').textContent =
        current ? (current.emoji ? current.emoji + ' ' : '') + current.channel_name : '';
      buildActionBtns(current.status, current.contentType);
    });
  }

  document.getElementById('btn-copy-url').addEventListener('click', () => {
    if (!current) return;
    copyText(current.url).then(() => {
      const btn = document.getElementById('btn-copy-url');
      btn.textContent = 'Copied!'; btn.classList.add('copied');
      setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('copied'); }, 1500);
    });
  });
  document.getElementById('action-overlay').addEventListener('click', e => {
    if (e.target === document.getElementById('action-overlay')) closeActionModal();
  });

  function closeActionModal() {
    document.getElementById('action-overlay').classList.remove('open');
    current = null;
  }

  // ── Filter modal ─────────────────────────────────────────────────────────────

  function buildFilterModal() {
    const list = document.getElementById('filter-label-list');
    const nonSystem = allLabels.filter(l => l.id !== 2);
    list.innerHTML = nonSystem.map(l => {
      const sel = filterLabels.includes(l.id);
      return '<div class="filter-label-item' + (sel ? ' selected' : '') + '" data-label-id="' + l.id + '">' +
        '<span class="label-picker-check">' + (sel ? '✓' : '') + '</span>' +
        '<span class="filter-label-name">' + esc(l.name) + '</span></div>';
    }).join('');
    document.getElementById('filter-after').value  = filterAfter;
    document.getElementById('filter-before').value = filterBefore;
    updateFilterModeRow();
    list.querySelectorAll('.filter-label-item').forEach(item => {
      item.addEventListener('click', () => {
        const on = item.classList.toggle('selected');
        item.querySelector('.label-picker-check').textContent = on ? '✓' : '';
        updateFilterModeRow();
      });
    });
  }

  function updateFilterModeRow() {
    const selected = document.querySelectorAll('#filter-label-list .filter-label-item.selected');
    const row = document.getElementById('filter-mode-row');
    row.style.display = selected.length > 1 ? '' : 'none';
    document.getElementById('fmode-or').classList.toggle('active',  filterMode === 'or');
    document.getElementById('fmode-and').classList.toggle('active', filterMode === 'and');
  }

  document.getElementById('filter-mode-row').addEventListener('click', e => {
    const btn = e.target.closest('[data-mode]');
    if (!btn) return;
    filterMode = btn.dataset.mode;
    document.getElementById('fmode-or').classList.toggle('active',  filterMode === 'or');
    document.getElementById('fmode-and').classList.toggle('active', filterMode === 'and');
  });
  document.getElementById('filter-overlay').addEventListener('click', e => {
    if (e.target === document.getElementById('filter-overlay')) closeFilterModal();
  });
  document.getElementById('btn-filter-cancel').addEventListener('click', closeFilterModal);
  document.getElementById('btn-filter-apply').addEventListener('click', () => {
    filterLabels = Array.from(
      document.querySelectorAll('#filter-label-list .filter-label-item.selected')
    ).map(el => parseInt(el.dataset.labelId, 10));
    filterAfter  = document.getElementById('filter-after').value;
    filterBefore = document.getElementById('filter-before').value;
    closeFilterModal(); updateFilterBtn(); load();
  });
  document.getElementById('btn-filter-clear').addEventListener('click', () => {
    filterLabels = []; filterAfter = ''; filterBefore = '';
    document.querySelectorAll('#filter-label-list .filter-label-item.selected').forEach(el => {
      el.classList.remove('selected');
      el.querySelector('.label-picker-check').textContent = '';
    });
    document.getElementById('filter-after').value  = '';
    document.getElementById('filter-before').value = '';
    updateFilterModeRow(); updateFilterBtn(); closeFilterModal(); load();
  });

  function closeFilterModal() { document.getElementById('filter-overlay').classList.remove('open'); }

  function updateFilterBtn() {
    const hasFilter = filterLabels.length > 0 || filterAfter || filterBefore;
    const btn = document.getElementById('btn-filter-labels');
    if (!btn) return;
    btn.classList.toggle('active', hasFilter);
    const count = filterLabels.length + (filterAfter ? 1 : 0) + (filterBefore ? 1 : 0);
    btn.textContent = hasFilter ? 'Filter (' + count + ')' : 'Filter';
  }

  // ── Labels management modal ───────────────────────────────────────────────────

  async function openLabelsModal() {
    await loadLabels(); renderLabelsList();
    document.getElementById('labels-overlay').classList.add('open');
  }

  function renderLabelsList() {
    const list = document.getElementById('labels-list');
    const ul   = allLabels.filter(l => l.id !== 1 && l.id !== 2);
    if (!ul.length) {
      list.innerHTML = '<div style="color:var(--text-faint);font-size:14px;padding:8px 0">No labels yet.</div>';
      return;
    }
    list.innerHTML = ul.map(l =>
      '<div class="labels-list-item" data-label-id="' + l.id + '">' +
        '<span class="labels-list-name">' + esc(l.name) + '</span>' +
        '<div class="label-item-actions">' +
          '<button class="pl-btn lbl-rename" data-label-id="' + l.id + '" title="Rename">✎</button>' +
          '<button class="pl-btn lbl-delete" data-label-id="' + l.id + '" title="Delete">✕</button>' +
        '</div>' +
      '</div>'
    ).join('');

    list.querySelectorAll('.lbl-rename').forEach(btn => {
      btn.addEventListener('click', () => {
        const item = btn.closest('.labels-list-item');
        const id   = parseInt(btn.dataset.labelId, 10);
        const nameSpan = item.querySelector('.labels-list-name');
        const acts     = item.querySelector('.label-item-actions');
        const current  = nameSpan.textContent;

        nameSpan.replaceWith(Object.assign(document.createElement('input'), {
          type: 'text', value: current, className: 'settings-input label-rename-input',
        }));
        acts.innerHTML =
          '<button class="pl-btn lbl-save-rename" title="Save">✓</button>' +
          '<button class="pl-btn lbl-cancel-rename" title="Cancel">✕</button>';

        const input = item.querySelector('.label-rename-input');
        input.focus(); input.select();

        async function doSave() {
          const newName = input.value.trim();
          if (!newName) { input.focus(); return; }
          const res = await fetch('/api/labels/' + id, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: newName }),
          });
          if (res.ok) { await loadLabels(); renderLabelsList(); load(); }
          else {
            input.style.borderColor = 'var(--red)';
            setTimeout(() => { input.style.borderColor = ''; }, 1500);
          }
        }

        acts.querySelector('.lbl-save-rename').addEventListener('click', doSave);
        acts.querySelector('.lbl-cancel-rename').addEventListener('click', () => renderLabelsList());
        input.addEventListener('keydown', e => {
          if (e.key === 'Enter')  { e.preventDefault(); doSave(); }
          if (e.key === 'Escape') renderLabelsList();
        });
      });
    });

    list.querySelectorAll('.lbl-delete').forEach(btn => {
      btn.addEventListener('click', () => {
        confirmTap(btn, async () => {
          const id  = parseInt(btn.dataset.labelId, 10);
          const res = await fetch('/api/labels/' + id, { method: 'DELETE' });
          if (!res.ok) {
            const { error } = await res.json().catch(() => ({}));
            btn.style.color = 'var(--red)';
            btn.title = error || 'cannot delete';
            setTimeout(() => { btn.style.color = ''; }, 1500);
          } else { await loadLabels(); renderLabelsList(); load(); }
        });
      });
    });
  }

  document.getElementById('btn-labels-close').addEventListener('click', () => {
    document.getElementById('labels-overlay').classList.remove('open');
  });
  document.getElementById('labels-overlay').addEventListener('click', e => {
    if (e.target === document.getElementById('labels-overlay'))
      document.getElementById('labels-overlay').classList.remove('open');
  });
  document.getElementById('new-label-input').addEventListener('input', e => {
    document.getElementById('btn-create-label').disabled = !e.target.value.trim();
  });
  document.getElementById('btn-create-label').addEventListener('click', async () => {
    const input = document.getElementById('new-label-input');
    const name  = input.value.trim();
    if (!name) return;
    const res = await fetch('/api/labels', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    if (res.ok) {
      input.value = ''; document.getElementById('btn-create-label').disabled = true;
      await loadLabels(); renderLabelsList();
    } else {
      input.style.borderColor = 'var(--red)';
      setTimeout(() => { input.style.borderColor = ''; }, 1500);
    }
  });

  // ── Add video modal ───────────────────────────────────────────────────────────

  function openAddModal() {
    ['add-url', 'add-title', 'add-channel'].forEach(id => document.getElementById(id).value = '');
    document.getElementById('add-emoji').value = '📺';
    delete document.getElementById('add-emoji').dataset.userEdited;
    document.getElementById('add-category').value = 'youtube';
    delete document.getElementById('add-voice').dataset.userEdited;
    updateVoiceField();
    loadVoiceDefaults();
    document.getElementById('fetch-status').textContent = '';
    document.getElementById('fetch-status').className   = 'fetch-status';
    document.getElementById('btn-add-submit').disabled  = true;
    document.getElementById('btn-add-submit').textContent = 'Add to watchlist';
    document.getElementById('add-overlay').classList.add('open');
    loadCategorySelectOptions('add-category');
    setTimeout(() => document.getElementById('add-url').focus(), 100);
  }

  async function loadCategorySelectOptions(selectId) {
    const sel = document.getElementById(selectId);
    try {
      const cats = await fetch('/api/categories').then(r => r.json());
      const existing = new Set(Array.from(sel.options).map(o => o.value).filter(Boolean));
      for (const cat of cats) {
        if (cat.source === 'ai_update' || cat.source === 'spudtronomy') continue;
        if (!existing.has(cat.source)) {
          const opt = document.createElement('option');
          opt.value = cat.source;
          opt.textContent = categoryDisplayName(cat.source) + ' (' + cat.count + ')';
          sel.appendChild(opt);
        }
      }
    } catch {}
  }

  function updateAddBtn() {
    const url   = document.getElementById('add-url').value.trim();
    const title = document.getElementById('add-title').value.trim();
    document.getElementById('btn-add-submit').disabled = !(url && title);
  }

  // Videos play their own audio, so only articles get a voice. The preview can
  // say an X post is a video; the category alone cannot.
  function updateVoiceField(contentType) {
    const isVideo = contentType === 'video' || document.getElementById('add-category').value === 'youtube';
    document.getElementById('add-voice-field').hidden = isVideo;
    const sel = document.getElementById('add-voice');
    if (!sel.dataset.userEdited) sel.value = voiceDefaults[document.getElementById('add-category').value] || 'say';
  }

  let voiceDefaults = {}; // source_key → default_voice, from Settings
  async function loadVoiceDefaults() {
    try {
      const sources = await fetch('/api/sources').then(r => r.json());
      voiceDefaults = Object.fromEntries(sources.map(s => [s.source_key, s.default_voice]));
      const sel = document.getElementById('add-voice');
      if (!sel.dataset.userEdited) sel.value = voiceDefaults[document.getElementById('add-category').value] || 'say';
    } catch {}
  }

  function autoDetectCategory(url) {
    if (/youtube\.com|youtu\.be/.test(url))           return 'youtube';
    if (/(?:^|\.)(?:x\.com|twitter\.com)\b/i.test(url) ||
        /https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\//i.test(url)) return 'x';
    if (/arstechnica\.com/.test(url))                 return 'ars_technica';
    return 'web';
  }

  const EMOJI_BY_SOURCE = { youtube: '📺', ars_technica: '🚀', web: '📰', x: '𝕏' };

  document.getElementById('add-url').addEventListener('input', () => {
    clearTimeout(previewTimer); updateAddBtn();
    const url = document.getElementById('add-url').value.trim();
    if (!url) { setFetchStatus('', ''); return; }
    const detected = autoDetectCategory(url);
    if (detected) {
      document.getElementById('add-category').value = detected;
      const emojiEl = document.getElementById('add-emoji');
      if (!emojiEl.dataset.userEdited) emojiEl.value = EMOJI_BY_SOURCE[detected] || '📺';
      updateVoiceField();
    }
    setFetchStatus('Fetching title…', '');
    const gen = ++previewGen;
    previewTimer = setTimeout(() => fetchPreview(url, gen), 600);
  });
  document.getElementById('add-emoji').addEventListener('input', e => { e.target.dataset.userEdited = '1'; });
  document.getElementById('add-voice').addEventListener('change', e => { e.target.dataset.userEdited = '1'; });
  document.getElementById('add-title').addEventListener('input', updateAddBtn);
  document.getElementById('add-category').addEventListener('change', () => updateVoiceField());

  // The app opens from cache, so the Add screen can be up while the server is not.
  const SERVER_UNREACHABLE = "Can't reach the server. Is Tailscale on?";

  async function fetchPreview(url, gen) {
    let res;
    try {
      res = await fetch('/api/preview?url=' + encodeURIComponent(url));
    } catch {
      if (gen === previewGen) setFetchStatus(SERVER_UNREACHABLE, 'err');
      return;
    }
    try {
      const data = await res.json().catch(() => ({}));
      if (gen !== previewGen) return;
      if (!res.ok) {
        setFetchStatus(data.error || 'Could not fetch title — enter it manually', 'err');
        return;
      }
      if (data.source) {
        const sel = document.getElementById('add-category');
        if (sel && ![...sel.options].some(o => o.value === data.source)) {
          const opt = document.createElement('option');
          opt.value = data.source;
          opt.textContent = categoryDisplayName(data.source);
          sel.appendChild(opt);
        }
        if (sel) sel.value = data.source;
        const emojiEl = document.getElementById('add-emoji');
        if (emojiEl && !emojiEl.dataset.userEdited && data.emoji) emojiEl.value = data.emoji;
        updateVoiceField(data.contentType);
      }
      if (gen !== previewGen) return;
      document.getElementById('add-title').value   = data.title        || '';
      document.getElementById('add-channel').value = data.channel_name || '';
      if (data.warning) {
        setFetchStatus((data.title ? 'Title fetched. ' : '') + data.warning.message, 'warn');
      } else {
        setFetchStatus(data.title ? 'Title fetched ✓' : 'No title returned — enter it manually',
                       data.title ? 'ok' : 'err');
      }
      updateAddBtn();
    } catch {
      if (gen !== previewGen) return;
      setFetchStatus('Could not fetch title — enter it manually', 'err');
    }
  }

  function setFetchStatus(msg, cls) {
    const el = document.getElementById('fetch-status');
    el.textContent = msg;
    el.className   = 'fetch-status' + (cls ? ' ' + cls : '');
  }

  document.getElementById('btn-add-submit').addEventListener('click', async () => {
    const url         = document.getElementById('add-url').value.trim();
    const title       = document.getElementById('add-title').value.trim();
    const channel     = document.getElementById('add-channel').value.trim();
    const emoji       = document.getElementById('add-emoji').value.trim() || '📺';
    const source      = document.getElementById('add-category').value || 'youtube';
    const content_type = source === 'youtube' ? 'video' : 'article';
    // Left alone, it is not sent and the server applies the source's default.
    const voiceEl     = document.getElementById('add-voice');
    const voice       = voiceEl.dataset.userEdited && !document.getElementById('add-voice-field').hidden ? voiceEl.value : undefined;
    if (!url || !title) return;
    const btn = document.getElementById('btn-add-submit');
    btn.disabled = true; btn.textContent = 'Adding…';
    previewGen++;
    clearTimeout(previewTimer);
    let res;
    try {
      res = await fetch('/api/videos', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, title, channel_name: channel, emoji, source, content_type, voice }),
      });
    } catch {
      btn.disabled = false; btn.textContent = 'Add to watchlist';
      setFetchStatus(SERVER_UNREACHABLE, 'err');
      return;
    }
    if (res.ok) {
      const data = await res.json().catch(() => null);
      const trashed = res.status === 200 && data?.labels?.some(l => l.label_id === 2);
      if (trashed) {
        btn.disabled = false; btn.textContent = 'Add to watchlist';
        setFetchStatus('Already in Trash — left it there', 'warn');
        return;
      }
      closeAddModal(); load();
    }
    else {
      btn.disabled = false; btn.textContent = 'Add to watchlist';
      const data = await res.json().catch(() => null);
      setFetchStatus(data?.error || 'Error adding — try again', 'err');
    }
  });
  document.getElementById('btn-add-cancel').addEventListener('click', closeAddModal);
  document.getElementById('add-overlay').addEventListener('click', e => {
    if (e.target === document.getElementById('add-overlay')) closeAddModal();
  });
  function closeAddModal() { document.getElementById('add-overlay').classList.remove('open'); }

  // ── Summary overlay ───────────────────────────────────────────────────────────

  function setCopyBtnsDisabled(disabled) {
    document.querySelectorAll('.btn-copy-opt').forEach(b => b.disabled = disabled);
  }

  async function openSummaryOverlay(video) {
    document.getElementById('summary-overlay-title').textContent = video.title;
    const contentEl = document.getElementById('summary-html-content');
    document.getElementById('summary-overlay').classList.add('open');
    if (video.summary) {
      contentEl.innerHTML = video.summary; setCopyBtnsDisabled(false); return;
    }
    contentEl.innerHTML = '<p style="color:var(--text-muted);padding:8px 0">Fetching transcript and generating summary…</p>';
    setCopyBtnsDisabled(true);
    try {
      const res  = await fetch('/api/videos/' + video.id + '/summary', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'failed');
      const card = document.querySelector('.video-card[data-id="' + video.id + '"]');
      if (card) card.dataset.summary = data.summary;
      contentEl.innerHTML = data.summary; setCopyBtnsDisabled(false);
    } catch (err) {
      contentEl.innerHTML = '<p style="color:var(--red)">Could not generate summary: ' + err.message + '</p>';
      setCopyBtnsDisabled(false);
    }
  }

  function closeSummaryOverlay() { document.getElementById('summary-overlay').classList.remove('open'); }
  document.getElementById('summary-overlay').addEventListener('click', e => {
    if (e.target === document.getElementById('summary-overlay')) closeSummaryOverlay();
  });
  document.getElementById('btn-summary-overlay-close').addEventListener('click', closeSummaryOverlay);

  function htmlToMarkdown(html) {
    const div = document.createElement('div');
    div.innerHTML = html;
    function toMd(node) {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent;
      if (node.nodeType !== Node.ELEMENT_NODE) return '';
      const tag = node.tagName.toLowerCase();
      const inner = Array.from(node.childNodes).map(toMd).join('');
      switch (tag) {
        case 'h3': case 'h4': return '### ' + inner + '\n\n';
        case 'p':  return inner + '\n\n';
        case 'ul': return Array.from(node.children).map(li => '- ' + toMd(li).trim()).join('\n') + '\n\n';
        case 'ol': return Array.from(node.children).map((li, i) => (i + 1) + '. ' + toMd(li).trim()).join('\n') + '\n\n';
        case 'li': return inner;
        case 'strong': case 'b': return '**' + inner + '**';
        case 'em':     case 'i': return '*' + inner + '*';
        default: return inner;
      }
    }
    return Array.from(div.childNodes).map(toMd).join('').trim();
  }

  function flashCopyBtn(btn, original) {
    btn.textContent = 'Copied!'; btn.classList.add('copied');
    setTimeout(() => { btn.textContent = original; btn.classList.remove('copied'); }, 1500);
  }

  document.getElementById('btn-copy-plain').addEventListener('click', () => {
    const text = document.getElementById('summary-html-content').innerText;
    copyText(text).then(() => flashCopyBtn(document.getElementById('btn-copy-plain'), 'Plain text'));
  });
  document.getElementById('btn-copy-html').addEventListener('click', () => {
    const html = document.getElementById('summary-html-content').innerHTML;
    copyText(html).then(() => flashCopyBtn(document.getElementById('btn-copy-html'), 'HTML'));
  });
  document.getElementById('btn-copy-md').addEventListener('click', () => {
    const md = htmlToMarkdown(document.getElementById('summary-html-content').innerHTML);
    copyText(md).then(() => flashCopyBtn(document.getElementById('btn-copy-md'), 'Markdown'));
  });

  // ── Settings view ────────────────────────────────────────────────────────────

  async function showSettingsView() {
    const view = document.getElementById('view');
    view.innerHTML = '<div class="settings-container"><div class="empty">Loading…</div></div>';

    let settings = {}, sources = [];
    try {
      [settings, sources] = await Promise.all([
        fetch('/api/settings').then(r => r.json()),
        fetch('/api/sources').then(r => r.json()),
      ]);
    } catch {}

    function lcState(key, fallback) {
      const n = parseInt(settings[key], 10);
      const on = Number.isFinite(n) && n > 0;
      return { on: on, value: on ? n : fallback };
    }
    const fin = lcState('lifecycle_trash_after_finished_hours', 24);
    const ina = lcState('lifecycle_inbox_inactive_days', 30);
    const aud = lcState('lifecycle_strip_audio_after_trash_seconds', 60);
    const pur = lcState('lifecycle_purge_trash_days', 30);

    // Same choices as the Add screen. A null voice is a source that plays its own audio.
    function voiceSelect(s) {
      const label = ' aria-label="' + esc(s.display_name) + ' voice"';
      if (s.default_voice === null) {
        return '<select class="settings-voice" disabled' + label + '><option>No TTS</option></select>';
      }
      return '<select class="settings-voice" data-voice-for="' + s.id + '"' + label + '>' +
        Array.from(document.getElementById('add-voice').options).map(function(o) {
          return '<option value="' + o.value + '"' + (o.value === (s.default_voice || 'say') ? ' selected' : '') + '>' + esc(o.textContent) + '</option>';
        }).join('') + '</select>';
    }

    function lcRow(id, label, hint, value, on, unit) {
      return '<div class="settings-row">' +
        '<div class="settings-label-wrap">' +
          '<span class="settings-label">' + label + '</span>' +
          (hint ? '<span class="settings-hint">' + hint + '</span>' : '') +
        '</div>' +
        '<span class="settings-controls">' +
          '<input type="number" class="settings-num" id="' + id + '-val" min="1" step="1" value="' + value + '"' + (on ? '' : ' disabled') + '>' +
          '<span class="settings-unit">' + unit + '</span>' +
          '<label class="toggle-label"><input type="checkbox" id="' + id + '-on"' + (on ? ' checked' : '') + '><span class="toggle-track"></span></label>' +
        '</span>' +
      '</div>';
    }

    view.innerHTML =
      '<div class="settings-container">' +
        '<div class="settings-nav">' +
          '<button class="btn-back" id="btn-settings-back">← Back</button>' +
          '<h2 class="settings-heading">Settings</h2>' +
        '</div>' +
        '<div class="settings-section">' +
          '<div class="settings-row">' +
            '<span class="settings-label">Autoplay next</span>' +
            '<label class="toggle-label"><input type="checkbox" id="s-autoplay"' + (settings.autoplay !== 'false' ? ' checked' : '') + '><span class="toggle-track"></span></label>' +
          '</div>' +
          '<div class="settings-row">' +
            '<span class="settings-label">Audio on add</span>' +
            '<label class="toggle-label"><input type="checkbox" id="s-audio-on-add"' + (settings.audio_on_add === 'true' ? ' checked' : '') + '><span class="toggle-track"></span></label>' +
          '</div>' +
        '</div>' +
        '<div class="settings-section">' +
          '<div class="settings-section-title">Voice and playback speed per source</div>' +
          '<p class="settings-section-note">The voice applies to new articles. The Add screen, or whoever sends an episode, can pick another. xAI voices are paid.</p>' +
          sources.map(function(s) {
            return '<div class="settings-row">' +
              '<span class="settings-label">' + esc(s.display_name) + '</span>' +
              '<span class="settings-controls">' +
                voiceSelect(s) +
                '<input type="number" class="settings-speed" data-source-id="' + s.id + '" value="' + s.default_speed + '" min="0.5" max="3" step="0.05" aria-label="' + esc(s.display_name) + ' speed">' +
              '</span>' +
            '</div>';
          }).join('') +
        '</div>' +
        '<div class="settings-section">' +
          '<div class="settings-row">' +
            '<span class="settings-label">Labels</span>' +
            '<button class="btn btn-muted sm" id="btn-settings-labels">Manage…</button>' +
          '</div>' +
        '</div>' +
        '<div class="settings-section">' +
          '<div class="settings-section-title">Share AI Update</div>' +
          '<p class="settings-section-note">Each friend gets a private link to the AI Update podcast. Every new episode goes to everyone listed here and stays for 30 days. Remove stops new downloads, not episodes already on their phone.</p>' +
          '<form class="settings-row share-form" id="share-form">' +
            '<input type="text" class="settings-input" id="share-name" placeholder="Friend’s name" aria-label="Friend’s name" maxlength="60" autocomplete="off">' +
            '<button class="btn btn-indigo sm" type="submit">Share</button>' +
          '</form>' +
          '<p class="settings-section-note" id="share-status" role="status" hidden></p>' +
          '<div id="share-list"></div>' +
        '</div>' +
        '<div class="settings-section">' +
          '<div class="settings-section-title">Inbox</div>' +
          '<p class="settings-section-note">Move to Trash rules for items with the Inbox label. Filing to another label keeps the item and its audio. Podcast RSS feed activity has no impact.</p>' +
          lcRow('s-lc-fin', 'After full listen in this app', 'Then move to Trash.', fin.value, fin.on, 'hours') +
          lcRow('s-lc-ina', 'After last activity', 'Activities are adding, opening, and partial or full listen in this app.', ina.value, ina.on, 'days') +
        '</div>' +
        '<div class="settings-section">' +
          '<div class="settings-section-title">Trash</div>' +
          lcRow('s-lc-aud', 'Delete audio', 'After moving to Trash, so a quick restore keeps the file. Text is always kept.', aud.value, aud.on, 'seconds') +
          lcRow('s-lc-pur', 'Permanently delete items', 'The row and remaining files, including text. Counted from the day it entered Trash.', pur.value, pur.on, 'days') +
        '</div>' +
        '<div class="settings-section">' +
          '<div class="settings-section-title">Audio storage</div>' +
          '<div class="settings-row" id="audio-stats-row"><span class="settings-label">Used</span><span id="audio-stats-val">…</span></div>' +
        '</div>' +
        '<button class="btn btn-indigo settings-save-btn" id="btn-settings-save">Save</button>' +
        '<div class="app-version"><span id="app-version">Version ' + APP_VERSION + '</span> ' +
          '<button class="btn btn-muted" id="btn-app-update" hidden>Update now</button></div>' +
      '</div>';

    document.getElementById('btn-settings-back').addEventListener('click', () => navigate('#list'));
    document.getElementById('btn-settings-save').addEventListener('click', saveSettings);
    document.getElementById('btn-settings-labels').addEventListener('click', openLabelsModal);

    ['s-lc-fin', 's-lc-ina', 's-lc-aud', 's-lc-pur'].forEach(function(id) {
      const t = document.getElementById(id + '-on');
      const i = document.getElementById(id + '-val');
      t.addEventListener('change', function() { i.disabled = !t.checked; });
    });

    document.getElementById('share-form').addEventListener('submit', createShare);
    loadShares();
    checkAppVersion();

    fetch('/api/audio/stats').then(r => r.json()).then(function(stats) {
      const el = document.getElementById('audio-stats-val');
      if (el) el.textContent = stats.mb + ' MB';
    }).catch(function() {});
  }

  // Compares the code that is running with the sw.js on the server. The service
  // worker does not cache sw.js, so this is always the server's answer.
  async function checkAppVersion() {
    let latest;
    try {
      const r = await fetch('/sw.js', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
      latest = Number((await r.text()).match(/v6-audio-v(\d+)/)[1]);
    } catch {}
    const el = document.getElementById('app-version');
    const btn = document.getElementById('btn-app-update');
    if (!el || !btn) return;
    const state = !latest ? 'can’t reach the watchlist'
      : latest === APP_VERSION ? 'up to date'
      : 'version ' + latest + ' is available';
    el.textContent = 'Version ' + APP_VERSION + ' · ' + state;
    btn.hidden = !latest || latest === APP_VERSION;
    btn.onclick = function() {
      btn.disabled = true;
      btn.textContent = 'Updating…';
      if (window.AppUpdate) window.AppUpdate.now(); else location.reload();
    };
  }

  // ── Share AI Update (Settings) ──

  function shareStatus(text) {
    const el = document.getElementById('share-status');
    if (!el) return;
    el.textContent = text;
    el.hidden = !text;
  }

  // Throws Error('offline') when the server cannot be reached. The app itself
  // still opens then, from the service worker's cache.
  async function shareApi(path, options) {
    let r;
    try {
      r = await fetch('/api/shares' + path, Object.assign({ signal: AbortSignal.timeout(10000) }, options));
    } catch {
      throw new Error('offline');
    }
    if (!r.ok) throw new Error('refused');
    return r.json();
  }

  function shareFailed(e, what) {
    shareStatus(e.message === 'offline'
      ? 'Can’t reach the watchlist. Check that Tailscale is on, then try again.'
      : what + ' Try again.');
  }

  async function sendShare(share) {
    const text = 'Here’s a private link to my AI Update podcast. Tap it to add the show to Overcast or Apple Podcasts, or to copy the address for another app: ' + share.url;
    if (navigator.share) {
      try {
        // One string, no separate url: Copy and Signal keep only the url and drop the text.
        await navigator.share({ text: text });
        shareStatus('');
        return;
      } catch (e) {
        if (e.name === 'AbortError') return; // closed the share sheet
        // iOS can refuse the sheet once the request has used up the tap.
        if (e.name === 'NotAllowedError') {
          shareStatus('Link ready. Tap Share again next to ' + share.name + '.');
          return;
        }
      }
    }
    await copyText(text);
    shareStatus('Message for ' + share.name + ' copied. Paste it into a text.');
  }

  async function createShare(e) {
    e.preventDefault();
    const input = document.getElementById('share-name');
    const btn = e.target.querySelector('button');
    const name = input.value.trim();
    if (!name) { input.focus(); return; }
    btn.disabled = true;
    shareStatus('');
    let share;
    try {
      share = await shareApi('', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name }),
      });
    } catch (e) {
      shareFailed(e, 'Could not create the link.');
      return;
    } finally {
      btn.disabled = false;
    }
    input.value = '';
    loadShares();
    await sendShare(share);
  }

  async function loadShares() {
    const list = document.getElementById('share-list');
    let shares;
    try {
      shares = await shareApi('');
    } catch (e) {
      shareFailed(e, 'Could not load the list of friends.');
      return;
    }
    list.innerHTML = shares.map(function(s) {
      const seen = s.last_feed_at
        ? 'Last checked ' + new Date(s.last_feed_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
        : 'Not added yet';
      return '<div class="settings-row">' +
        '<div class="settings-label-wrap">' +
          '<span class="settings-label">' + esc(s.name) + '</span>' +
          '<span class="settings-hint">' + seen + '</span>' +
        '</div>' +
        '<span class="settings-controls">' +
          '<button class="btn btn-muted sm" data-share-again>Share again</button>' +
          '<button class="btn btn-muted sm" data-share-remove>Remove</button>' +
        '</span>' +
      '</div>';
    }).join('');
    Array.from(list.children).forEach(function(row, i) {
      const share = shares[i];
      row.querySelector('[data-share-again]').addEventListener('click', function() { sendShare(share); });
      const removeBtn = row.querySelector('[data-share-remove]');
      removeBtn.addEventListener('click', function() {
        confirmTap(removeBtn, async function() {
          try {
            await shareApi('/' + share.id, { method: 'DELETE' });
          } catch (e) {
            shareFailed(e, 'Could not remove ' + share.name + '.');
            return;
          }
          shareStatus(share.name + '’s link no longer works.');
          loadShares();
        });
      });
    });
  }

  async function saveSettings() {
    const autoplay    = document.getElementById('s-autoplay').checked;
    const audioOnAdd  = document.getElementById('s-audio-on-add').checked;

    function lcSave(id, fallback) {
      if (!document.getElementById(id + '-on').checked) return '0';
      const n = parseInt(document.getElementById(id + '-val').value, 10);
      if (!Number.isFinite(n) || n < 1) return String(fallback);
      return String(Math.round(n));
    }

    await fetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        autoplay: String(autoplay),
        audio_on_add: String(audioOnAdd),
        lifecycle_trash_after_finished_hours: lcSave('s-lc-fin', 24),
        lifecycle_inbox_inactive_days: lcSave('s-lc-ina', 30),
        lifecycle_strip_audio_after_trash_seconds: lcSave('s-lc-aud', 60),
        lifecycle_purge_trash_days: lcSave('s-lc-pur', 30),
      }),
    }).catch(function() {});

    // Sync autoplay to localStorage so player.js picks it up
    localStorage.setItem('v6-autoplay', String(autoplay));

    const speedInputs = document.querySelectorAll('.settings-speed[data-source-id]');
    const saved = await Promise.all(Array.from(speedInputs).map(function(inp) {
      const id    = inp.dataset.sourceId;
      const speed = parseFloat(inp.value);
      const voice = document.querySelector('.settings-voice[data-voice-for="' + id + '"]')?.value;
      if (isNaN(speed) || speed < 0.5 || speed > 3) return false;
      return fetch('/api/sources/' + id, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ default_speed: speed, default_voice: voice }),
      }).then(function(r) { return r.ok; }, function() { return false; });
    }));

    const btn = document.getElementById('btn-settings-save');
    if (btn) { btn.textContent = saved.every(Boolean) ? 'Saved ✓' : 'Some sources not saved'; setTimeout(function() { if (btn) btn.textContent = 'Save'; }, 1500); }
  }

  // ── Playlists view ────────────────────────────────────────────────────────────

  function buildCurrentFilter() {
    const f = {};
    if (filterText)       f.q          = filterText;
    if (filterLabels.length) f.labels   = filterLabels;
    if (filterMode !== 'or') f.label_mode = filterMode;
    if (activeCategory)   f.source      = activeCategory;
    if (sortBy !== 'added_at') f.sort   = sortBy;
    if (sortDir !== 'desc')    f.sort_dir = sortDir;
    if (filterAfter)      f.after       = filterAfter;
    if (filterBefore)     f.before      = filterBefore;
    return f;
  }

  function buildFilterDescription() {
    const parts = [];
    if (filterText)        parts.push('search: "' + filterText + '"');
    if (filterLabels.length) parts.push(filterLabels.length + ' label filter' + (filterLabels.length > 1 ? 's' : ''));
    if (activeCategory)    parts.push(categoryDisplayName(activeCategory));
    if (sortBy !== 'added_at') parts.push('sort: ' + sortBy);
    return parts.join(', ') || 'inbox, newest first (default)';
  }

  function applyPlaylistFilter(filterJsonStr) {
    try {
      const f       = JSON.parse(filterJsonStr || '{}');
      filterText     = f.q          || '';
      filterLabels   = f.labels     || [];
      filterMode     = f.label_mode || 'or';
      activeCategory = f.source     || '';
      sortBy         = f.sort       || 'added_at';
      sortDir        = f.sort_dir   || 'desc';
      filterAfter    = f.after      || '';
      filterBefore   = f.before     || '';
    } catch {}
  }

  function playlistFilterDesc(filterJson) {
    try {
      const f = JSON.parse(filterJson || '{}');
      const parts = [];
      if (f.q)      parts.push('"' + f.q + '"');
      if (f.source) parts.push(categoryDisplayName(f.source));
      if (f.labels && f.labels.length) parts.push(f.labels.length + ' label(s)');
      if (f.sort && f.sort !== 'added_at') parts.push('sort: ' + f.sort);
      return parts.join(', ') || 'inbox, newest first';
    } catch { return ''; }
  }

  function renderPlaylistItems(playlists) {
    if (!playlists.length) return '<div class="empty">No saved playlists yet.</div>';
    return playlists.map(function(p) {
      return '<div class="playlist-item" data-id="' + p.id + '" data-filter=\'' + esc(p.filter_json) + '\'>' +
        '<div class="playlist-info">' +
          '<span class="playlist-name">' + esc(p.name) + '</span>' +
          '<span class="playlist-desc">' + esc(playlistFilterDesc(p.filter_json)) + '</span>' +
        '</div>' +
        '<div class="playlist-actions">' +
          '<button class="pl-btn pl-rename" data-id="' + p.id + '" title="Rename">✎</button>' +
          '<button class="pl-btn pl-overwrite" data-id="' + p.id + '" data-name="' + esc(p.name) + '" title="Update with current filter">↻</button>' +
          '<button class="pl-btn pl-delete" data-id="' + p.id + '" title="Delete">✕</button>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function startRename(item) {
    const id   = item.dataset.id;
    const info = item.querySelector('.playlist-info');
    const acts = item.querySelector('.playlist-actions');
    const name = item.querySelector('.playlist-name').textContent;

    info.innerHTML = '<input type="text" class="settings-input playlist-rename-input" value="' + esc(name) + '">';
    acts.innerHTML =
      '<button class="pl-btn pl-save-rename" title="Save">✓</button>' +
      '<button class="pl-btn pl-cancel-rename" title="Cancel">✕</button>';

    const input = info.querySelector('.playlist-rename-input');
    input.focus(); input.select();

    async function doSave() {
      const newName = input.value.trim();
      if (!newName) { input.focus(); return; }
      await fetch('/api/playlists/' + id, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newName, filter_json: item.dataset.filter }),
      }).catch(function() {});
      showPlaylistsView();
    }

    acts.querySelector('.pl-save-rename').addEventListener('click', doSave);
    acts.querySelector('.pl-cancel-rename').addEventListener('click', function() { showPlaylistsView(); });
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter')  { e.preventDefault(); doSave(); }
      if (e.key === 'Escape') showPlaylistsView();
    });
  }

  async function showPlaylistsView() {
    const view = document.getElementById('view');
    view.innerHTML = '<div class="playlists-container"><div class="empty">Loading…</div></div>';

    let playlists = [];
    try { playlists = await fetch('/api/playlists').then(r => r.json()); } catch {}

    const filterDesc    = buildFilterDescription();
    const currentFilter = JSON.stringify(buildCurrentFilter());

    view.innerHTML =
      '<div class="playlists-container">' +
        '<div class="settings-nav">' +
          '<button class="btn-back" id="btn-playlists-back">← Back</button>' +
          '<h2 class="settings-heading">Playlists</h2>' +
        '</div>' +
        '<div class="save-playlist-form">' +
          '<div class="save-playlist-desc">Current filter: ' + esc(filterDesc) + '</div>' +
          '<div class="save-playlist-row">' +
            '<input type="text" class="settings-input" id="new-playlist-name" placeholder="New playlist name…">' +
            '<button class="btn btn-indigo" id="btn-save-playlist">Save</button>' +
          '</div>' +
        '</div>' +
        '<div id="playlists-list">' + renderPlaylistItems(playlists) + '</div>' +
      '</div>';

    document.getElementById('btn-playlists-back').addEventListener('click', function() { navigate('#list'); });

    document.getElementById('btn-save-playlist').addEventListener('click', async function() {
      const nameInput = document.getElementById('new-playlist-name');
      const name = nameInput.value.trim();
      if (!name) { nameInput.focus(); return; }
      const res = await fetch('/api/playlists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, filter_json: currentFilter }),
      }).catch(function() { return { ok: false }; });
      if (res.ok) { showPlaylistsView(); }
      else {
        nameInput.style.borderColor = 'var(--red)';
        setTimeout(function() { nameInput.style.borderColor = ''; }, 1500);
      }
    });

    document.getElementById('playlists-list').addEventListener('click', async function(e) {
      const renBtn = e.target.closest('.pl-rename');
      if (renBtn) { startRename(renBtn.closest('.playlist-item')); return; }

      const delBtn = e.target.closest('.pl-delete');
      if (delBtn) {
        confirmTap(delBtn, async function() {
          await fetch('/api/playlists/' + delBtn.dataset.id, { method: 'DELETE' }).catch(function() {});
          showPlaylistsView();
        });
        return;
      }

      const ovwBtn = e.target.closest('.pl-overwrite');
      if (ovwBtn) {
        confirmTap(ovwBtn, async function() {
          await fetch('/api/playlists/' + ovwBtn.dataset.id, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: ovwBtn.dataset.name, filter_json: currentFilter }),
          }).catch(function() {});
          showPlaylistsView();
        });
        return;
      }

      const item = e.target.closest('.playlist-item');
      if (item && !e.target.closest('button') && !e.target.closest('input')) {
        applyPlaylistFilter(item.dataset.filter);
        saveState();
        listEverMounted = false;
        navigate('#list');
      }
    });
  }

  // ── Reader view ──────────────────────────────────────────────────────────────

  async function showReaderView(id) {
    const view = document.getElementById('view');
    view.innerHTML = '<div class="reader-container"><div class="empty">Loading…</div></div>';

    let video, textData;
    try {
      [video, textData] = await Promise.all([
        fetch('/api/videos/' + id).then(r => r.json()),
        fetch('/api/videos/' + id + '/text').then(r => r.json()),
      ]);
    } catch {
      view.innerHTML = '<div class="reader-container"><div class="empty">Failed to load.</div></div>';
      return;
    }

    if (!video || video.error) {
      view.innerHTML = '<div class="reader-container"><div class="empty">Article not found.</div></div>';
      return;
    }

    fetch('/api/videos/' + id + '/started', { method: 'POST' }).catch(() => {});

    // Load this video into the player
    Player.load({
      id:           video.id,
      title:        video.title,
      channel_name: video.channel_name,
      emoji:        video.emoji,
      source:       video.source,
      content_type: video.content_type,
    });

    const displayLabels = (video.labels || []).filter(l => l.label_id !== 1 && l.label_id !== 2);
    const labelChips = displayLabels.map(l =>
      '<span class="label-chip">' + esc(l.label_name) + '</span>'
    ).join('');

    const badge = video.status === 'finished'
      ? '<span class="badge badge-finished">Finished</span>'
      : video.status === 'started'
        ? '<span class="badge badge-started">Started</span>'
        : '<span class="badge badge-new">New</span>';

    const isNativeAudio = video.content_type === 'video';
    const audioSt = video.audio_status || 'none';
    const audioErr = video.audio_error || '';

    function textBlockHtml(text) {
      return '<div class="text-toolbar">' +
          '<button class="btn-text-tool" id="btn-copy-text">Copy</button>' +
          '<button class="btn-text-tool" id="btn-download-text">Download</button>' +
        '</div>' +
        '<pre class="article-text">' + esc(text) + '</pre>';
    }
    function transcriptSectionHtml(text) {
      return '<div class="article-text-empty"><button class="btn btn-green" id="btn-show-transcript">Show Transcript</button></div>' +
        '<div id="transcript-wrap" hidden>' + textBlockHtml(text) + '</div>';
    }
    function bindTextTools(text) {
      const cBtn = document.getElementById('btn-copy-text');
      if (cBtn) cBtn.addEventListener('click', () => copyText(text).then(() => {
        cBtn.textContent = 'Copied ✓';
        setTimeout(() => { cBtn.textContent = 'Copy'; }, 1500);
      }));
      const tBtn = document.getElementById('btn-show-transcript');
      if (tBtn) tBtn.addEventListener('click', () => {
        const w = document.getElementById('transcript-wrap');
        w.hidden = !w.hidden;
        tBtn.textContent = w.hidden ? 'Show Transcript' : 'Hide Transcript';
      });
      const dBtn = document.getElementById('btn-download-text');
      if (dBtn) dBtn.addEventListener('click', () => {
        const safe = (video.title || '').replace(/[^\w\- ]+/g, '').trim().slice(0, 60) || ('watchlist-' + id);
        const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = safe + '.txt';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
    }

    let textSection;
    if (textData && textData.text) {
      textSection = isNativeAudio ? transcriptSectionHtml(textData.text) : textBlockHtml(textData.text);
    } else if (isNativeAudio && audioSt === 'ready') {
      textSection = '<div class="article-text-empty"><p>Audio ready.</p></div>';
    } else if (isNativeAudio && (audioSt === 'pending' || audioSt === 'generating')) {
      textSection = '<div class="article-text-empty" id="reader-text-zone"><p class="reader-gen-status">Downloading audio…</p></div>';
    } else {
      const emptyMsg = audioSt === 'failed'
        ? '<p class="reader-audio-status failed">' + esc(audioErr || 'Audio generation failed.') + '</p>'
        : (isNativeAudio ? '' : '<p>Generate audio to load article text.</p>');
      const btnLabel = audioSt === 'failed'
        ? 'Try again'
        : (isNativeAudio ? 'Download Audio' : 'Generate Audio');
      textSection =
        '<div class="article-text-empty" id="reader-text-zone">' +
          emptyMsg +
          '<button class="btn btn-green" id="btn-reader-gen">' + btnLabel + '</button>' +
        '</div>';
    }

    view.innerHTML =
      '<div class="reader-container">' +
        '<div class="reader-nav">' +
          '<button class="btn-back" id="btn-back">← Back</button>' +
          '<button class="btn-reader-menu" id="btn-reader-menu" title="More options">···</button>' +
        '</div>' +
        '<div class="reader-header">' +
          '<span class="reader-channel">' + esc(video.emoji) + ' ' + esc(video.channel_name) + '</span>' +
          (labelChips ? '<div class="reader-label-chips">' + labelChips + '</div>' : '') +
          '<h1 class="reader-title">' + esc(video.title) + '</h1>' +
          '<div class="reader-meta">' +
            '<span class="meta-date">✎ ' + fmtSmartDate(video.published_at) + '</span>' +
            '<span class="meta-date">↓ ' + fmtSmartDate(video.added_at) + '</span>' +
            badge +
            (video.audio_fetched_at ? '<span class="fetched-icon" title="Fetched by Overcast">🦴</span>' : '') +
          '</div>' +
        '</div>' +
        textSection +
      '</div>';

    document.getElementById('btn-back').addEventListener('click', () => {
      navigate('#list');
    });

    if (textData && textData.text) bindTextTools(textData.text);

    document.getElementById('btn-reader-menu').addEventListener('click', async () => {
      // Fetch fresh so labels/status reflect any changes made since the reader loaded
      const fresh = await fetch('/api/videos/' + video.id).then(r => r.json()).catch(() => video);
      current = {
        id:           fresh.id,
        title:        fresh.title,
        url:          fresh.url,
        status:       fresh.status,
        contentType:  fresh.content_type || 'article',
        source:       fresh.source || '',
        emoji:        fresh.emoji || '',
        channel_name: fresh.channel_name || '',
        summary:      fresh.summary || '',
        labels:       fresh.labels || [],
        audioStatus:  fresh.audio_status || 'none',
      };
      openMenuModal(current);
    });

    function startReaderPoll() {
      let textShown = false;
      const readerPoll = setInterval(async () => {
        if (!document.querySelector('.reader-container')) { clearInterval(readerPoll); return; }
        try {
          if (!textShown && !isNativeAudio) {
            const td = await fetch('/api/videos/' + id + '/text').then(r => r.json());
            if (td && td.text) {
              textShown = true;
              const z = document.getElementById('reader-text-zone');
              if (z) { z.insertAdjacentHTML('afterend', textBlockHtml(td.text)); bindTextTools(td.text); }
            }
          }
          const sd = await fetch('/api/videos/' + id + '/audio/status').then(r => r.json());
          if (sd.status === 'ready' || sd.status === 'failed') {
            clearInterval(readerPoll);
            if (sd.status === 'ready') {
              const z = document.getElementById('reader-text-zone');
              if (z) z.remove();
              if (!textShown) {
                const td = await fetch('/api/videos/' + id + '/text').then(r => r.json());
                if (td && td.text) {
                  const c = document.querySelector('.reader-container');
                  if (c) {
                    c.insertAdjacentHTML('beforeend', isNativeAudio ? transcriptSectionHtml(td.text) : textBlockHtml(td.text));
                    bindTextTools(td.text);
                  }
                }
              }
              if (!isNativeAudio) {
                fetch('/api/videos/' + id).then(r => r.json()).then(v => {
                  if (v.published_at) {
                    const el = document.querySelector('.reader-meta .meta-date');
                    if (el) el.textContent = '✎ ' + fmtSmartDate(v.published_at);
                  }
                }).catch(() => {});
              }
            } else {
              const z = document.getElementById('reader-text-zone');
              const msg = sd.error || 'Audio generation failed.';
              if (z) {
                z.innerHTML = '<p class="reader-audio-status failed">' + esc(msg) + '</p>' +
                  '<button class="btn btn-green" id="btn-reader-gen">Try again</button>';
                const again = document.getElementById('btn-reader-gen');
                if (again) again.addEventListener('click', () => {
                  z.innerHTML = '<p class="reader-gen-status">' +
                    (isNativeAudio ? 'Downloading audio…' : 'Generating audio…') + '</p>';
                  Player.triggerGenerate(id);
                  startReaderPoll();
                });
              } else {
                const el = document.querySelector('.reader-gen-status');
                if (el) { el.textContent = msg; el.style.color = 'var(--red)'; }
              }
            }
          }
        } catch {}
      }, 2000);
    }

    const genBtn = document.getElementById('btn-reader-gen');
    if (genBtn) {
      genBtn.addEventListener('click', () => {
        const zone = document.getElementById('reader-text-zone');
        const genStatusMsg = isNativeAudio ? 'Downloading audio…' : 'Generating audio…';
        if (zone) zone.innerHTML = '<p class="reader-gen-status">' + genStatusMsg + '</p>';
        Player.triggerGenerate(id);
        startReaderPoll();
      });
    } else if (isNativeAudio && (audioSt === 'pending' || audioSt === 'generating')) {
      startReaderPoll();
    }

    window.scrollTo(0, 0);
  }

  // ── Scroll + visibility state save ───────────────────────────────────────────

  window.addEventListener('pagehide', saveState);
  let scrollSaveTimer = null;
  window.addEventListener('scroll', () => {
    clearTimeout(scrollSaveTimer);
    scrollSaveTimer = setTimeout(saveState, 250);
  }, { passive: true });

  // ── Init ─────────────────────────────────────────────────────────────────────

  // Sync DB settings → localStorage on startup so player.js picks them up
  fetch('/api/settings').then(function(r) { return r.json(); }).then(function(s) {
    if (s.autoplay !== undefined) localStorage.setItem('v6-autoplay', s.autoplay);
  }).catch(function() {});

  restoreListState();
  route();
  setInterval(() => {
    if (window.location.hash === '#list' || !window.location.hash) load();
  }, 30000);
})();
