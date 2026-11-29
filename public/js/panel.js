// Seitenleiste / Bottom-Sheet mit allen Ansichten
import { $, $$, esc, icon, logoHtml, debounce, on, toast, download, pickFile, copyText, isMobile } from './util.js';
import { t, applyI18n } from './i18n.js';
import { settings, favorites, history, songs } from './store.js';
import { api } from './api.js';
import { spotifyLogin, spotifyLogout, spotifyMe, openInSpotify } from './spotify.js';

export function initPanel(app) {
  const panel = $('#panel');
  const view = $('#panel-view');
  const reg = new Map(); // id -> Station (für Event-Delegation)
  const placeReg = new Map();
  let tab = 'explore';
  let detail = null; // Station in der Detailansicht
  let searchQ = '';
  let searchRes = null;
  let searchSeq = 0;

  /* ---------- Bausteine ---------- */
  const remember = (s) => (reg.set(s.id, s), s);
  const rememberPlace = (p) => (placeReg.set(p.id, p), p);

  function stationRow(s, { sub, extra = '', drag = false, index } = {}) {
    remember(s);
    const active = app.state.station?.id === s.id;
    const fav = favorites.has(s.id);
    const playing = active && ['playing', 'loading'].includes(app.state.playerState);
    const subText = sub ?? [s.placeTitle, s.country].filter(Boolean).join(', ');
    return `<li class="row ${active ? 'active' : ''} ${playing ? '' : 'paused'}" data-id="${esc(s.id)}" ${drag ? `draggable="true" data-index="${index}"` : ''}>
      ${drag ? `<span class="drag-handle" aria-hidden="true">${icon('drag')}</span>` : ''}
      <button class="row-main" data-action="play" data-id="${esc(s.id)}" aria-label="${esc(t('playStation'))}: ${esc(s.name)}">
        ${logoHtml(s)}
        <span class="row-text">
          <span class="row-title">${active ? '<span class="eq"><i></i><i></i><i></i></span>' : ''}${esc(s.name)}</span>
          <span class="row-sub">${esc(subText)}</span>
        </span>
      </button>
      ${extra}
      <button class="icon-btn small ${fav ? 'on' : ''}" data-action="fav" data-id="${esc(s.id)}" aria-pressed="${fav}" title="${esc(t('favorite'))}" aria-label="${esc(t('favorite'))}">${icon(fav ? 'heart-fill' : 'heart')}</button>
      <button class="icon-btn small" data-action="detail" data-id="${esc(s.id)}" title="${esc(t('stationDetails'))}" aria-label="${esc(t('stationDetails'))}">${icon('chevron')}</button>
    </li>`;
  }

  const stationList = (arr, opts) => `<ul class="list">${arr.map((s, i) => stationRow(s, typeof opts === 'function' ? opts(s, i) : opts)).join('')}</ul>`;

  function placeChip(p, label) {
    rememberPlace(p);
    const extra = p.distanceKm != null ? `<small>${p.distanceKm} km</small>` : `<small>${p.count}</small>`;
    return `<button class="chip-btn" data-action="place" data-place="${esc(p.id)}">${esc(label || p.title)}${extra}</button>`;
  }

  function placeRow(p, sub) {
    rememberPlace(p);
    return `<li class="row"><button class="row-main" data-action="place" data-place="${esc(p.id)}">
      <span class="logo type-place" aria-hidden="true">${icon('pin')}</span>
      <span class="row-text"><span class="row-title">${esc(p.title)}</span><span class="row-sub">${esc(sub)}</span></span></button></li>`;
  }

  function render(html) {
    view.innerHTML = html;
    view.classList.remove('view-enter');
    void view.offsetWidth;
    view.classList.add('view-enter');
  }

  /* ---------- Ansichten ---------- */
  const views = {
    explore() {
      const { place, placeData, placeLoading, placeError, demo } = app.state;
      const demoNote = demo ? `<p class="hint section">${esc(t('demoData'))}</p>` : '';
      if (!place) {
        return `${demoNote}<div class="empty">${esc(t('exploreHint'))}</div>
          <div class="btn-row" style="justify-content:center"><button class="chip-btn primary" data-action="random">${icon('shuffle')} ${esc(t('shuffle').replace(/\s*\(R\)/, ''))}</button></div>
          ${history.list.length ? `<div class="section"><div class="section-title">${esc(t('tabHistory'))}</div></div>${stationList(history.list.slice(0, 6))}` : ''}`;
      }
      const head = `<div class="place-head"><h1>${esc(place.title)}</h1>
        <div class="sub">${icon('flag')} ${esc(place.country || '')} <span class="badge accent">${place.count} ${esc(place.count === 1 ? t('station') : t('stations'))}</span></div></div>`;
      if (placeError) return `${demoNote}${head}<div class="empty">${esc(t('loadError'))}<br><button class="chip-btn" data-action="retry-place">${esc(t('retry'))}</button></div>`;
      if (placeLoading || !placeData) return `${demoNote}${head}<div class="empty"><span class="spinner" style="display:inline-block"></span></div>`;
      const d = placeData;
      const country = place.country || '';
      return `${demoNote}${head}
        <div class="section"><div class="section-title">${esc(t('stationsHere'))}</div></div>
        ${stationList(d.stations, { sub: '' })}
        ${d.popular?.length ? `<div class="section"><div class="section-title">${esc(t('popularIn', { country }))}</div></div>${stationList(d.popular)}` : ''}
        ${d.featured?.length ? `<div class="section"><div class="section-title">${esc(t('featured'))}</div></div>${stationList(d.featured)}` : ''}
        ${d.nearby?.length ? `<div class="section"><div class="section-title">${esc(t('nearby'))}</div></div><div class="chips">${d.nearby.map((p) => placeChip(p)).join('')}</div>` : ''}
        ${d.cities?.length > 1 ? `<div class="section"><div class="section-title">${esc(t('citiesIn', { country }))}</div></div><div class="chips">${d.cities.map((p) => placeChip(p)).join('')}</div>` : ''}`;
    },

    search() {
      let res = '';
      if (searchQ.length < 2) res = `<div class="empty">${esc(t('searchHint'))}</div>`;
      else if (!searchRes) res = `<div class="empty"><span class="spinner" style="display:inline-block"></span></div>`;
      else {
        const { stations, places, countries } = searchRes;
        if (!stations.length && !places.length && !countries.length) res = `<div class="empty">${esc(t('noResults'))}</div>`;
        else {
          if (stations.length) res += `<div class="section"><div class="section-title">${icon('radio')} ${esc(t('stations'))}</div></div>${stationList(stations)}`;
          if (places.length) res += `<div class="section"><div class="section-title">${icon('pin')} ${esc(t('places'))}</div></div><ul class="list">${places.map((p) => placeRow(p, `${p.country} · ${p.count} ${t('stations')}`)).join('')}</ul>`;
          if (countries.length) res += `<div class="section"><div class="section-title">${icon('flag')} ${esc(t('countries'))}</div></div><ul class="list">${countries.map((c) => placeRow({ ...c.place, title: c.title }, `${c.count} ${t('stations')}`)).join('')}</ul>`;
        }
      }
      return `<div class="search-box"><label class="search-field">${icon('search')}
          <input id="search-input" type="search" autocomplete="off" spellcheck="false" placeholder="${esc(t('searchPlaceholder'))}" aria-label="${esc(t('tabSearch'))}" value="${esc(searchQ)}"></label></div>
        <div id="search-results">${res}</div>`;
    },

    favorites() {
      const list = favorites.list;
      const tools = `<div class="btn-row">
          <select id="fav-sort" aria-label="${esc(t('sortBy'))}">
            <option value="">${esc(t('sortBy'))}: ${esc(t('sortManual'))}</option>
            <option value="name">${esc(t('sortName'))}</option><option value="country">${esc(t('sortCountry'))}</option><option value="added">${esc(t('sortAdded'))}</option>
          </select>
          <button class="chip-btn" data-action="fav-export">${icon('download')} ${esc(t('export'))}</button>
          <button class="chip-btn" data-action="fav-import">${icon('upload')} ${esc(t('import'))}</button></div>`;
      if (!list.length) return `<div class="section"><div class="section-title">${esc(t('tabFavorites'))}</div></div>${tools}<div class="empty">${esc(t('favEmpty'))}</div>`;
      const extra = (i) => `<button class="icon-btn small" data-action="fav-up" data-index="${i}" ${i === 0 ? 'disabled' : ''} title="${esc(t('moveUp'))}" aria-label="${esc(t('moveUp'))}">${icon('up')}</button>
        <button class="icon-btn small" data-action="fav-down" data-index="${i}" ${i === list.length - 1 ? 'disabled' : ''} title="${esc(t('moveDown'))}" aria-label="${esc(t('moveDown'))}">${icon('down')}</button>`;
      return `<div class="section"><div class="section-title">${esc(t('tabFavorites'))} <span class="badge">${list.length}</span></div></div>${tools}
        <ul class="list" id="fav-list">${list.map((s, i) => stationRow(s, { drag: true, index: i, extra: extra(i) })).join('')}</ul>
        <p class="hint section">${esc(t('favOffline'))}</p>`;
    },

    history() {
      const list = history.list;
      if (!list.length) return `<div class="section"><div class="section-title">${esc(t('tabHistory'))}</div></div><div class="empty">${esc(t('historyEmpty'))}</div>`;
      return `<div class="section"><div class="section-title">${esc(t('tabHistory'))}<button class="chip-btn danger" data-action="history-clear">${icon('trash')} ${esc(t('clear'))}</button></div></div>
        ${stationList(list, (s) => ({ sub: `${[s.placeTitle, s.country].filter(Boolean).join(', ')} · ${timeAgo(s.playedAt)}` }))}`;
    },

    songs() {
      const list = songs.list;
      const head = `<div class="section"><div class="section-title">${esc(t('songsTitle'))}</div></div>`;
      if (!list.length) return `${head}<div class="empty">${esc(t('songsEmpty'))}</div>`;
      return `${head}<div class="btn-row"><button class="chip-btn" data-action="songs-csv">${icon('download')} ${esc(t('exportCsv'))}</button>
          <button class="chip-btn danger" data-action="songs-clear">${icon('trash')} ${esc(t('clear'))}</button></div>
        <ul class="list">${list.map((s, i) => `<li class="row">
          <span class="logo" aria-hidden="true">${icon('music')}${s.cover ? `<img src="${esc(s.cover)}" alt="" loading="lazy" onerror="this.remove()">` : ''}</span>
          <span class="row-text"><span class="row-title">${esc(s.title)}${s.artist ? ` – ${esc(s.artist)}` : ''}</span>
            <span class="row-sub">${new Date(s.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${esc(s.station)}</span></span>
          <button class="icon-btn small" data-action="song-copy" data-index="${i}" title="${esc(t('copySong'))}" aria-label="${esc(t('copySong'))}">${icon('copy')}</button>
          <button class="spotify-btn small" data-action="song-spotify" data-index="${i}" title="${esc(t('openSpotify'))}">${icon('spotify')}<span>Spotify</span></button>
        </li>`).join('')}</ul>`;
    },

    settings() {
      const s = settings.data;
      const cfg = app.state.config || {};
      const seg = (key, opts) => `<div class="seg" role="group">${opts.map(([v, l]) => `<button data-action="set" data-key="${key}" data-value="${v}" aria-pressed="${String(s[key]) === String(v)}">${esc(l)}</button>`).join('')}</div>`;
      const sw = (key) => `<span class="switch"><input type="checkbox" data-setting="${key}" ${s[key] ? 'checked' : ''} aria-label="${esc(t(key))}"><span></span></span>`;
      const fpAvail = !!cfg.fingerprint?.provider;
      const sp = cfg.spotify || {};
      const user = app.state.spotifyUser;
      return `<div class="section"><div class="section-title">${esc(t('settingsTitle'))}</div></div>
        <div class="setting"><span class="lbl">${esc(t('theme'))}</span>${seg('theme', [['dark', t('dark')], ['light', t('light')]])}</div>
        <div class="setting"><span class="lbl">${esc(t('language'))}</span>${seg('lang', [['de', 'Deutsch'], ['en', 'English']])}</div>
        <div class="setting"><span class="lbl">${esc(t('quality'))}<span class="desc">${esc(t('qualityDesc'))}</span></span>${seg('quality', [['auto', t('qAuto')], ['low', t('qLow')], ['medium', t('qMedium')], ['high', t('qHigh')]])}</div>
        <div class="setting"><label>${esc(t('staticSound'))}</label>${sw('staticSound')}</div>
        <div class="setting"><label>${esc(t('autoplay'))}<span class="desc">${esc(t('autoplayDesc'))}</span></label>${sw('autoplay')}</div>
        <div class="section"><div class="section-title">${esc(t('tabSongs'))}</div></div>
        <div class="setting"><label>${esc(t('recognition'))}<span class="desc">${esc(fpAvail ? t('recognitionDesc') + ` (${cfg.fingerprint.provider})` : t('recognitionNoKey'))}</span></label>${fpAvail ? sw('recognition') : ''}</div>
        ${fpAvail ? `<div class="setting"><label for="fp-interval">${esc(t('interval'))}</label>
          <span style="display:flex;align-items:center;gap:8px"><input type="range" id="fp-interval" min="20" max="300" step="5" value="${s.recognitionInterval}"><output id="fp-interval-out">${esc(t('seconds', { n: s.recognitionInterval }))}</output></span></div>` : ''}
        <div class="setting"><span class="lbl">${esc(t('spotifyOpen'))}</span>${seg('spotifyOpen', [['auto', t('soAuto')], ['app', t('soApp')], ['web', t('soWeb')]])}</div>
        <div class="section"><div class="section-title">${esc(t('spotifyAccount'))}</div></div>
        ${sp.oauth
          ? `<div class="setting"><span class="lbl">${user?.loggedIn ? esc(t('spotifyConnected', { name: user.name })) : esc(t('spotifyLoginDesc'))}</span>
              ${user?.loggedIn ? `<button class="chip-btn" data-action="sp-logout">${esc(t('spotifyLogout'))}</button>` : `<button class="spotify-btn" data-action="sp-login">${icon('spotify')}<span>${esc(t('spotifyLogin'))}</span></button>`}</div>`
          : ''}
        ${!sp.search ? `<p class="hint section">${esc(t('spotifyNoKey'))}</p>` : ''}
        <div class="section"><div class="section-title">${icon('keyboard')} ${esc(t('shortcuts'))}</div></div>
        <div class="kbd-list"><kbd>Space</kbd><span>${esc(t('kSpace'))}</span><kbd>↑ ↓</kbd><span>${esc(t('kArrows'))}</span><kbd>M</kbd><span>${esc(t('kM'))}</span>
          <kbd>F</kbd><span>${esc(t('kF'))}</span><kbd>S</kbd><span>${esc(t('kS'))}</span><kbd>R</kbd><span>${esc(t('kR'))}</span><kbd>Esc</kbd><span>${esc(t('kEsc'))}</span></div>`;
    },

    about() {
      return `<div class="about"><h2>Globe Radio</h2>${t('aboutText')}
        ${app.state.installPrompt ? `<p><button class="chip-btn primary" data-action="install">${esc(t('installApp'))}</button></p>` : ''}
        <p class="hint">v${esc(app.state.config?.version || '1.0.0')}</p></div>`;
    },

    detail() {
      const s = detail;
      remember(s);
      const fav = favorites.has(s.id);
      const active = app.state.station?.id === s.id;
      return `<div class="detail-top"><button class="icon-btn" data-action="detail-back" aria-label="${esc(t('back'))}" title="${esc(t('back'))}">${icon('back')}</button></div>
        <div class="detail-hero">${logoHtml(s)}<h1>${esc(s.name)}</h1>
          <div class="sub">${esc([s.placeTitle, s.country].filter(Boolean).join(', '))}</div></div>
        <div class="btn-row" style="justify-content:center">
          <button class="chip-btn primary" data-action="play" data-id="${esc(s.id)}">${icon(active && app.state.playerState === 'playing' ? 'pause' : 'play')} ${esc(t('playStation'))}</button>
          <button class="chip-btn ${fav ? 'on' : ''}" data-action="fav" data-id="${esc(s.id)}" aria-pressed="${fav}">${icon(fav ? 'heart-fill' : 'heart')} ${esc(t('favShort'))}</button>
          <button class="chip-btn" data-action="share" data-id="${esc(s.id)}">${icon('share')} ${esc(t('share'))}</button>
        </div>
        <dl class="kv">
          ${s.placeTitle ? `<dt>${esc(t('location'))}</dt><dd>${s.placeId ? `<button class="chip-btn" data-action="place" data-place="${esc(s.placeId)}">${esc(s.placeTitle)}</button>` : esc(s.placeTitle)}</dd>` : ''}
          ${s.country ? `<dt>${esc(t('country'))}</dt><dd>${esc(s.country)}</dd>` : ''}
          ${s.tags?.length ? `<dt>${esc(t('tags'))}</dt><dd>${s.tags.map((x) => `<span class="badge">${esc(x)}</span>`).join(' ')}</dd>` : ''}
          ${s.codec || s.bitrate ? `<dt>${esc(t('codec'))}</dt><dd>${esc([s.codec, s.bitrate ? s.bitrate + ' kbit/s' : ''].filter(Boolean).join(' · '))}</dd>` : ''}
          ${s.homepage ? `<dt>${esc(t('website'))}</dt><dd><a href="${esc(s.homepage)}" target="_blank" rel="noopener">${esc(s.homepage.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))} ${icon('external')}</a></dd>` : ''}
        </dl>`;
    },
  };

  function show(name, { focus = false } = {}) {
    if (name !== 'detail') {
      tab = name;
      detail = null;
    }
    for (const b of $$('.tabs [role=tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
    render(views[name]());
    if (name === 'search') {
      const inp = $('#search-input');
      if (focus) setTimeout(() => inp?.focus(), 30);
    }
    if (name === 'favorites') bindFavDnD();
    if (isMobile() && panel.dataset.sheet === 'peek' && focus) setSheet('half');
  }

  function refresh() {
    if (detail) render(views.detail());
    else if (tab === 'search') updateSearchResults();
    else show(tab);
  }

  function showDetail(station) {
    detail = station;
    show('detail');
    if (isMobile() && panel.dataset.sheet === 'peek') setSheet('half');
    view.focus();
  }

  /* ---------- Suche ---------- */
  const doSearch = debounce(async () => {
    const q = searchQ;
    const seq = ++searchSeq;
    if (q.length < 2) {
      searchRes = null;
      return updateSearchResults();
    }
    try {
      const r = await api.search(q);
      if (seq !== searchSeq) return;
      searchRes = r;
    } catch {
      if (seq !== searchSeq) return;
      searchRes = { stations: [], places: [], countries: [] };
    }
    updateSearchResults();
  }, 260);

  function updateSearchResults() {
    if (tab !== 'search' || detail) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = views.search();
    const box = $('#search-results');
    if (box) box.innerHTML = tmp.querySelector('#search-results').innerHTML;
    else show('search');
  }

  view.addEventListener('input', (e) => {
    if (e.target.id === 'search-input') {
      searchQ = e.target.value.trim();
      searchRes = null;
      if (searchQ.length >= 2) updateSearchResults();
      doSearch();
    } else if (e.target.id === 'fp-interval') {
      $('#fp-interval-out').textContent = t('seconds', { n: e.target.value });
    }
  });
  view.addEventListener('keydown', (e) => {
    if (e.target.id === 'search-input' && e.key === 'Enter') {
      const first = view.querySelector('#search-results [data-action]');
      first?.click();
    }
  });

  /* ---------- Aktionen (Event-Delegation) ---------- */
  view.addEventListener('change', (e) => {
    const el = e.target;
    if (el.dataset.setting) settings.set({ [el.dataset.setting]: el.checked });
    else if (el.id === 'fp-interval') settings.set({ recognitionInterval: Number(el.value) });
    else if (el.id === 'fav-sort' && el.value) {
      favorites.sort(el.value);
      show('favorites');
    }
  });

  view.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const a = el.dataset.action;
    const id = el.dataset.id;
    const st = id && reg.get(id);
    switch (a) {
      case 'play':
        if (st) {
          if (app.state.station?.id === st.id) app.togglePlay();
          else app.playStation(st, { fly: true });
        }
        break;
      case 'fav':
        if (st) app.toggleFavorite(st);
        break;
      case 'detail':
        if (st) showDetail(st);
        break;
      case 'detail-back':
        detail = null;
        show(tab);
        break;
      case 'place': {
        const p = placeReg.get(el.dataset.place) || app.state.placeById.get(el.dataset.place);
        if (p) app.tuneToPlace(app.state.placeById.get(p.id) || p, { fly: true, autoplay: true, showPanel: true });
        break;
      }
      case 'random':
        app.random();
        break;
      case 'retry-place':
        app.tuneToPlace(app.state.place, { fly: false, autoplay: false });
        break;
      case 'share':
        if (st) app.share(st);
        break;
      case 'set':
        settings.set({ [el.dataset.key]: el.dataset.value });
        break;
      case 'fav-up':
        favorites.move(+el.dataset.index, +el.dataset.index - 1);
        show('favorites');
        $(`#fav-list [data-index="${+el.dataset.index - 1}"] [data-action="fav-up"]`)?.focus();
        break;
      case 'fav-down':
        favorites.move(+el.dataset.index, +el.dataset.index + 1);
        show('favorites');
        $(`#fav-list [data-index="${+el.dataset.index + 1}"] [data-action="fav-down"]`)?.focus();
        break;
      case 'fav-export':
        download(`globe-radio-favoriten-${new Date().toISOString().slice(0, 10)}.json`, favorites.exportJson());
        break;
      case 'fav-import': {
        const text = await pickFile('.json,application/json');
        if (!text) return;
        try {
          toast(t('imported', { n: favorites.importJson(text) }));
        } catch (err) {
          toast(err.message);
        }
        break;
      }
      case 'history-clear':
        history.clear();
        break;
      case 'songs-clear':
        songs.clear();
        break;
      case 'songs-csv':
        download(`globe-radio-songs-${new Date().toISOString().slice(0, 10)}.csv`, songs.csv(), 'text/csv;charset=utf-8');
        break;
      case 'song-copy': {
        const s = songs.list[+el.dataset.index];
        if (s && (await copyText(s.artist ? `${s.artist} – ${s.title}` : s.title))) toast(t('copied'));
        break;
      }
      case 'song-spotify': {
        const s = songs.list[+el.dataset.index];
        if (s) {
          const track = { artist: s.artist, title: s.title, spotify: s.spotifyId ? { id: s.spotifyId, uri: `spotify:track:${s.spotifyId}`, url: s.spotifyUrl } : null };
          if (!track.spotify) {
            try {
              Object.assign(track, await api.track(s.artist, s.title));
            } catch { /* Suchlink-Fallback */ }
          }
          openInSpotify(track);
        }
        break;
      }
      case 'sp-login':
        if (await spotifyLogin()) {
          app.state.spotifyUser = await spotifyMe();
          app.onSpotifyUser?.();
        }
        refresh();
        break;
      case 'sp-logout':
        await spotifyLogout();
        app.state.spotifyUser = { loggedIn: false };
        app.onSpotifyUser?.();
        refresh();
        break;
      case 'install':
        app.state.installPrompt?.prompt();
        app.state.installPrompt = null;
        break;
    }
  });

  /* ---------- Favoriten: Drag & Drop ---------- */
  function bindFavDnD() {
    const list = $('#fav-list');
    if (!list) return;
    let from = null;
    list.addEventListener('dragstart', (e) => {
      const li = e.target.closest('li[data-index]');
      if (!li) return;
      from = +li.dataset.index;
      li.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(from));
    });
    list.addEventListener('dragover', (e) => {
      const li = e.target.closest('li[data-index]');
      if (!li || from === null) return;
      e.preventDefault();
      $$('.drop-target', list).forEach((x) => x.classList.remove('drop-target'));
      li.classList.add('drop-target');
    });
    list.addEventListener('drop', (e) => {
      const li = e.target.closest('li[data-index]');
      if (!li || from === null) return;
      e.preventDefault();
      favorites.move(from, +li.dataset.index);
      from = null;
      show('favorites');
    });
    list.addEventListener('dragend', () => {
      from = null;
      $$('.dragging, .drop-target', list).forEach((x) => x.classList.remove('dragging', 'drop-target'));
    });
  }

  /* ---------- Tabs ---------- */
  $('.tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[role=tab]');
    if (b) show(b.dataset.tab, { focus: b.dataset.tab === 'search' });
  });
  $('.tabs').addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const tabs = $$('.tabs [role=tab]');
    const i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    const n = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    n.focus();
    n.click();
  });

  /* ---------- Einklappen (Desktop) ---------- */
  const collapseBtn = $('#btn-collapse');
  const reopen = $('#btn-reopen');
  collapseBtn.addEventListener('click', () => setCollapsed(true));
  reopen.addEventListener('click', () => setCollapsed(false));
  function setCollapsed(c) {
    panel.classList.toggle('collapsed', c);
    collapseBtn.setAttribute('aria-expanded', String(!c));
    reopen.hidden = !c;
    if (!c) collapseBtn.focus();
    else reopen.focus();
  }

  /* ---------- Bottom-Sheet (Mobil) ---------- */
  const handle = $('#sheet-handle');
  const order = ['peek', 'half', 'full'];
  function setSheet(state) {
    panel.dataset.sheet = state;
    requestAnimationFrame(updateStage);
    setTimeout(updateStage, 320);
  }
  function updateStage() {
    if (!isMobile()) return document.documentElement.style.removeProperty('--stage-bottom');
    const top = panel.getBoundingClientRect().top;
    const sheetState = panel.dataset.sheet;
    const ref = sheetState === 'full' ? window.innerHeight * 0.5 : top;
    document.documentElement.style.setProperty('--stage-bottom', `${Math.max(0, window.innerHeight - ref - 12)}px`);
  }
  window.addEventListener('resize', debounce(updateStage, 150));
  setTimeout(updateStage, 50);

  let drag = null;
  handle.addEventListener('pointerdown', (e) => {
    drag = { y: e.clientY, h: panel.getBoundingClientRect().height, moved: false };
    handle.setPointerCapture(e.pointerId);
    panel.classList.add('dragging');
  });
  handle.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dy = drag.y - e.clientY;
    if (Math.abs(dy) > 4) drag.moved = true;
    panel.style.setProperty('--sheet-h', `${Math.max(90, Math.min(window.innerHeight - 60, drag.h + dy))}px`);
  });
  const endDrag = () => {
    if (!drag) return;
    panel.classList.remove('dragging');
    const h = panel.getBoundingClientRect().height;
    panel.style.removeProperty('--sheet-h');
    if (!drag.moved) {
      setSheet(order[(order.indexOf(panel.dataset.sheet) + 1) % order.length]);
    } else {
      const vh = window.innerHeight;
      setSheet(h < vh * 0.3 ? 'peek' : h < vh * 0.65 ? 'half' : 'full');
    }
    drag = null;
  };
  handle.addEventListener('pointerup', endDrag);
  handle.addEventListener('pointercancel', endDrag);
  handle.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setSheet(order[(order.indexOf(panel.dataset.sheet) + 1) % order.length]);
    }
  });

  /* ---------- Reaktionen auf App-Ereignisse ---------- */
  const rerenderIf = (...tabs) => () => {
    if (detail) return render(views.detail());
    if (tabs.includes(tab)) refresh();
  };
  on('favorites', () => {
    if (detail) render(views.detail());
    else if (tab === 'search') updateSearchResults();
    else refresh();
  });
  on('history', rerenderIf('history', 'explore'));
  on('songs', rerenderIf('songs'));
  on('settings', (patch) => {
    if ('lang' in patch) applyI18n();
    if (!detail && tab === 'settings' && !('recognitionInterval' in patch)) show('settings');
  });

  function markActive() {
    const id = app.state.station?.id;
    const playing = ['playing', 'loading'].includes(app.state.playerState);
    for (const li of $$('li.row[data-id]', view)) {
      const act = li.dataset.id === id;
      li.classList.toggle('active', act);
      li.classList.toggle('paused', !(act && playing));
      const title = li.querySelector('.row-title');
      const eq = title?.querySelector('.eq');
      if (act && !eq) title.insertAdjacentHTML('afterbegin', '<span class="eq"><i></i><i></i><i></i></span>');
      if (!act && eq) eq.remove();
    }
    if (detail) {
      const btn = view.querySelector('.detail-hero ~ .btn-row [data-action="play"]');
      if (btn) btn.innerHTML = `${icon(detail.id === id && app.state.playerState === 'playing' ? 'pause' : 'play')} ${esc(t('playStation'))}`;
    }
  }

  function focusSearch() {
    if (isMobile() && panel.dataset.sheet === 'peek') setSheet('half');
    if (panel.classList.contains('collapsed')) setCollapsed(false);
    show('search', { focus: true });
  }

  return { show, showDetail, refresh, markActive, focusSearch, get tab() { return detail ? 'detail' : tab; }, setSheet };
}

function timeAgo(ts) {
  if (!ts) return '';
  const m = Math.round((Date.now() - ts) / 60000);
  const de = settings.get('lang') === 'de';
  if (m < 1) return de ? 'gerade eben' : 'just now';
  if (m < 60) return de ? `vor ${m} min` : `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return de ? `vor ${h} h` : `${h} h ago`;
  return new Date(ts).toLocaleDateString();
}
