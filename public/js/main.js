// Globe Radio – App-Einstieg: verbindet Globus, Panel, Player, Now Playing, Routing
import { $, esc, icon, on, emit, bus, toast, copyText, slugify, haversineKm, isMobile } from './util.js';
import { t, applyI18n } from './i18n.js';
import { settings, favorites, history, songs, session } from './store.js';
import { api } from './api.js';
import { createGlobe, autoQuality } from './globe.js';
import { player } from './player.js';
import { watchStation, stopWatching, refreshWatch } from './nowplaying.js';
import { initPanel } from './panel.js';
import { openInSpotify, spotifyMe, spotifyPlaylists, addTrack } from './spotify.js';

const state = {
  config: null,
  places: [],
  placeById: new Map(),
  place: null,
  placeData: null,
  placeLoading: false,
  placeError: false,
  station: null,
  playerState: 'idle',
  track: null,
  npStatus: null,
  demo: false,
  spotifyUser: null,
  installPrompt: null,
};

const app = { state };
let globe;
let panel;
let tuneSeq = 0;
let autoplayTimer = null;

/* ======================= Aktionen ======================= */

/** Ort einstellen (Panel zeigt Sender; optional erster Sender startet) */
app.tuneToPlace = async (place, { fly = false, autoplay = false, push = true, showPanel = false } = {}) => {
  if (!place) return;
  const seq = ++tuneSeq;
  state.place = place;
  state.placeData = null;
  state.placeLoading = true;
  state.placeError = false;
  globe.highlight(place);
  if (fly) globe.flyToPlace(place);
  if (push) setUrl(`/visit/${slugify(place.title)}/${place.id}`, `${place.title} – Globe Radio`);
  if (panel.tab === 'explore' || showPanel || panel.tab === 'detail') panel.show('explore');
  clearTimeout(autoplayTimer);
  try {
    const data = await api.place(place.id);
    if (seq !== tuneSeq) return null;
    state.placeData = data;
    state.placeLoading = false;
    if (panel.tab === 'explore') panel.show('explore');
    if (autoplay && settings.get('autoplay') && data.stations.length) {
      // kurze Verzögerung wie beim echten Radio-Tuning
      autoplayTimer = setTimeout(() => {
        if (seq === tuneSeq) app.playStation(data.stations[0], { push: false });
      }, fly ? 650 : 250);
    }
    return data;
  } catch {
    if (seq !== tuneSeq) return null;
    state.placeLoading = false;
    state.placeError = true;
    if (panel.tab === 'explore') panel.show('explore');
    return null;
  }
};

/** Sender abspielen */
app.playStation = async (station, { fly = false, push = true, autoplay = true } = {}) => {
  if (!station) return;
  clearTimeout(autoplayTimer);
  state.station = station;
  state.track = null;
  hideError();
  renderStation();
  renderNowPlaying();
  await player.load(station, { autoplay });
  if (autoplay && player.state !== 'blocked') {
    history.add(station);
    api.click(station.id);
    if (!navigator.onLine) stopWatching();
    else watchStation(station.id);
  }
  if (push) setUrl(`/listen/${slugify(station.name)}/${station.id}`, `${station.name} – Globe Radio`);
  else document.title = `${station.name} – Globe Radio`;
  // Ort des Senders auf dem Globus einstellen
  const p = station.placeId && state.placeById.get(station.placeId);
  if (p && p !== state.place) {
    app.tuneToPlace(p, { fly, autoplay: false, push: false });
  } else if (fly && p) {
    globe.flyToPlace(p);
  } else if (fly && !p && Number.isFinite(station.lat)) {
    globe.flyTo(station.lat, station.lon, 0.8, 1400);
  }
  panel.markActive();
};

app.togglePlay = () => {
  if (!state.station) return app.random();
  const wasPlaying = ['playing', 'loading'].includes(player.state);
  player.toggle();
  if (wasPlaying) stopWatching();
  else {
    watchStation(state.station.id);
    history.add(state.station);
  }
};

app.toggleFavorite = (station) => {
  const now = favorites.toggle(station);
  toast(now ? t('addedFav') : t('removedFav'));
  renderStation();
};

app.random = async () => {
  const btn = $('#btn-shuffle');
  btn.classList.add('busy');
  try {
    const st = await api.random();
    await app.playStation(st, { fly: true });
  } catch (e) {
    toast(e.message);
  } finally {
    btn.classList.remove('busy');
  }
};

function siblings() {
  const list = state.placeData?.place?.id === state.station?.placeId ? state.placeData.stations : null;
  return list && list.length ? list : null;
}

app.next = (dir = 1) => {
  const list = siblings();
  if (!list || !state.station) return app.random();
  const i = list.findIndex((s) => s.id === state.station.id);
  const n = list[(i + dir + list.length) % list.length];
  if (n.id === state.station.id && list.length === 1) return toast(t('stationsHere') + ': 1');
  app.playStation(n);
};

app.share = async (station) => {
  const url = `${location.origin}/listen/${slugify(station.name)}/${station.id}`;
  if (navigator.share && isMobile()) {
    try {
      return await navigator.share({ title: station.name, text: `${station.name} – Globe Radio`, url });
    } catch { /* abgebrochen */ }
  }
  if (await copyText(url)) toast(t('linkCopied'));
};

app.onSpotifyUser = () => renderNowPlaying();

/* ======================= Player-Leiste ======================= */

function renderStation() {
  const s = state.station;
  const img = $('#pl-logo-img');
  if (!s) return;
  $('#pl-name').textContent = s.name;
  $('#pl-place').textContent = [s.placeTitle, s.country].filter(Boolean).join(', ');
  if (s.favicon) {
    img.hidden = false;
    img.src = s.favicon;
    img.onerror = () => (img.hidden = true);
  } else img.hidden = true;
  const fav = favorites.has(s.id);
  const fb = $('#pl-fav');
  fb.classList.toggle('on', fav);
  fb.setAttribute('aria-pressed', String(fav));
  fb.innerHTML = icon(fav ? 'heart-fill' : 'heart');
}

function renderPlayState() {
  const btn = $('#pl-play');
  const s = player.state;
  const playing = s === 'playing' || s === 'loading';
  btn.innerHTML = `${icon(playing ? 'pause' : 'play')}<span class="buffer-ring"></span>`;
  btn.classList.toggle('loading', s === 'loading');
  btn.setAttribute('aria-label', playing ? t('pause') : t('play'));
  if (s === 'loading' && !state.track) setNpText(t('connecting'), true);
  if (s === 'blocked') setNpText(t('tapToPlay'), true);
  if (s === 'playing' && !state.track) renderNowPlaying();
}

let lastNpKey = '';
function setNpText(text, idle = false, label = null) {
  const el = $('#np-text');
  const key = `${text}|${idle}`;
  if (key !== lastNpKey) {
    lastNpKey = key;
    el.textContent = text;
    el.classList.toggle('idle', idle);
    el.classList.remove('swap', 'scroll');
    void el.offsetWidth;
    el.classList.add('swap');
    requestAnimationFrame(() => updateMarquee());
  }
  $('#np-label').innerHTML = label ?? esc(t('nowPlaying'));
}

function updateMarquee() {
  const wrap = $('#np-marquee');
  const el = $('#np-text');
  const overflow = el.scrollWidth - wrap.clientWidth;
  if (overflow > 4) {
    el.style.setProperty('--shift', `${-overflow - 20}px`);
    el.style.setProperty('--dur', `${Math.max(8, overflow / 25 + 6)}s`);
    setTimeout(() => el.classList.add('scroll'), 450);
  } else el.classList.remove('scroll');
}

function renderNowPlaying() {
  const tr = state.track;
  const cover = $('#np-cover');
  const actions = $('#np-actions');
  if (tr) {
    const srcLabel = { icy: t('srcIcy'), hls: t('srcHls'), fingerprint: t('srcFingerprint') }[state.trackSource] || '';
    setNpText(`♪ ${tr.title}${tr.artist ? ` – ${tr.artist}` : ''}`, false, `${esc(t('nowPlaying'))}${srcLabel ? ` <span class="src">${esc(srcLabel)}</span>` : ''}`);
    if (tr.cover) {
      if (cover.src !== tr.cover) cover.src = tr.cover;
      cover.hidden = false;
      cover.onerror = () => (cover.hidden = true);
    } else cover.hidden = true;
    actions.hidden = false;
    $('#np-playlist').hidden = !(state.spotifyUser?.loggedIn && tr.spotify?.id);
    return;
  }
  cover.hidden = true;
  actions.hidden = true;
  if (!state.station) return setNpText('—', true);
  const ps = player.state;
  if (ps === 'loading') return setNpText(t('connecting'), true);
  if (ps === 'blocked') return setNpText(t('tapToPlay'), true);
  if (ps !== 'playing') return setNpText(state.station.name, true);
  const st = state.npStatus;
  if (st === 'fingerprinting') setNpText(t('recognizing'), true);
  else if (st === 'fp-limit') setNpText(t('fpLimit'), true);
  else if (st === 'listening' && !state.trackSeen) setNpText(t('listening'), true);
  else if (st === 'nometa' || st === 'error' || state.trackSeen) setNpText(`${t('noTitle')} · ${state.station.name}`, true);
  else setNpText(state.station.name, true);
}

function showError(msg) {
  $('#pl-error-text').textContent = msg;
  $('#pl-error').hidden = false;
}
function hideError() {
  $('#pl-error').hidden = true;
}

/* ---------- Menüs (Sleep, weitere Dienste, Playlists) ---------- */
const menu = $('#menu');
let menuAnchor = null;
function openMenu(anchor, html) {
  if (!menu.hidden && menuAnchor === anchor) return closeMenu();
  menuAnchor = anchor;
  menu.innerHTML = html;
  menu.hidden = false;
  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - mw - 8, r.left + r.width / 2 - mw / 2))}px`;
  menu.style.top = `${Math.max(8, r.top - mh - 10)}px`;
  anchor.setAttribute('aria-expanded', 'true');
  menu.querySelector('button, a')?.focus();
}
function closeMenu() {
  if (menu.hidden) return;
  menu.hidden = true;
  menuAnchor?.setAttribute('aria-expanded', 'false');
  menuAnchor?.focus?.();
  menuAnchor = null;
}
document.addEventListener('pointerdown', (e) => {
  if (!menu.hidden && !menu.contains(e.target) && !menuAnchor?.contains(e.target)) closeMenu();
});
menu.addEventListener('keydown', (e) => {
  const items = [...menu.querySelectorAll('button, a')];
  const i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') items[(i + 1) % items.length]?.focus(), e.preventDefault();
  if (e.key === 'ArrowUp') items[(i - 1 + items.length) % items.length]?.focus(), e.preventDefault();
});

function sleepMenu() {
  const rem = player.sleepRemaining();
  const opts = [15, 30, 60, 90].map((m) => `<button role="menuitemradio" aria-checked="false" data-sleep="${m}">${icon('timer')} ${esc(t('minutes', { n: m }))}</button>`).join('');
  openMenu($('#pl-sleep'), `<div class="menu-title">${esc(t('sleepTimer'))}${rem ? ` · ${esc(t('sleepIn', { n: rem }))}` : ''}</div>${opts}
    <button role="menuitemradio" aria-checked="${!rem}" data-sleep="0">${icon('close')} ${esc(t('sleepOff'))}</button>`);
}

function moreMenu() {
  const tr = state.track;
  if (!tr) return;
  const l = tr.links || {};
  const enc = encodeURIComponent(`${tr.artist} ${tr.title}`.trim());
  const a = (href, ic, label) => `<a role="menuitem" href="${esc(href)}" target="_blank" rel="noopener">${icon(ic)} ${esc(label)}</a>`;
  openMenu($('#np-more'), `<div class="menu-title">${esc(tr.title)}</div>
    ${a(l.spotifySearch || `https://open.spotify.com/search/${enc}`, 'search', t('spotifySearch'))}
    ${a(l.youtubeMusic || `https://music.youtube.com/search?q=${enc}`, 'youtube', t('openYoutube'))}
    ${a(l.appleMusic || `https://music.apple.com/search?term=${enc}`, 'apple', t('openApple'))}
    ${a(l.lyrics || `https://genius.com/search?q=${enc}`, 'lyrics', t('openLyrics'))}`);
}

async function playlistMenu() {
  const tr = state.track;
  if (!tr?.spotify?.id) return;
  const anchor = $('#np-playlist');
  openMenu(anchor, `<div class="menu-title">${esc(t('choosePlaylist'))}</div><div class="empty"><span class="spinner" style="display:inline-block"></span></div>`);
  try {
    const lists = await spotifyPlaylists();
    if (menu.hidden) return;
    menu.innerHTML = `<div class="menu-title">${esc(t('choosePlaylist'))}</div>
      <button data-pl="liked" data-name="${esc(t('likedSongs'))}">${icon('heart-fill')} ${esc(t('likedSongs'))}</button>
      ${lists.map((p) => `<button data-pl="${esc(p.id)}" data-name="${esc(p.name)}">${icon('playlist')} ${esc(p.name)}</button>`).join('')}`;
    menu.querySelector('button')?.focus();
  } catch (e) {
    menu.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

menu.addEventListener('click', async (e) => {
  const b = e.target.closest('button, a');
  if (!b) return;
  if (b.dataset.sleep != null) {
    const m = +b.dataset.sleep;
    player.setSleep(m);
    if (m) toast(t('sleepSet', { n: m }));
    closeMenu();
  } else if (b.dataset.pl) {
    const tr = state.track;
    closeMenu();
    if (tr?.spotify?.id) addTrack(b.dataset.pl, tr.spotify.id, b.dataset.name);
  } else if (b.tagName === 'A') closeMenu();
});

/* ======================= Routing ======================= */

function setUrl(path, title) {
  if (location.pathname !== path) history_.push(path);
  document.title = title;
}
const history_ = {
  push(path) {
    window.history.pushState({ path }, '', path);
  },
};

async function route(initial = false) {
  const parts = location.pathname.split('/').filter(Boolean);
  const [kind, , id] = parts;
  if (kind === 'listen' && id) {
    try {
      const st = await api.station(id);
      await app.playStation(st, { fly: true, push: false, autoplay: true });
      return true;
    } catch {
      toast(t('offline'));
    }
  } else if (kind === 'visit' && id) {
    const p = state.placeById.get(id) || [...state.placeById.values()].find((x) => slugify(x.title) === parts[1]);
    if (p) {
      await app.tuneToPlace(p, { fly: true, autoplay: !initial, push: false, showPanel: true });
      return true;
    }
  } else if (!initial && parts.length === 0) {
    panel.show('explore');
  }
  return false;
}
window.addEventListener('popstate', () => route(false));

/* ======================= Tastatur ======================= */

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!menu.hidden) return closeMenu();
    if (panel.tab === 'detail') return panel.show('explore');
  }
  const tag = (e.target.tagName || '').toLowerCase();
  if (['input', 'textarea', 'select'].includes(tag) || e.target.isContentEditable || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key;
  if (k === ' ' && tag !== 'button' && tag !== 'a') {
    e.preventDefault();
    app.togglePlay();
  } else if (k === 'ArrowUp' || k === 'ArrowDown') {
    if (tag === 'input') return;
    e.preventDefault();
    player.setVolume(player.audio.volume + (k === 'ArrowUp' ? 0.05 : -0.05));
    toast(`${t('volume')}: ${Math.round(player.audio.volume * 100)} %`, 900);
  } else if (k === 'm' || k === 'M') player.toggleMute();
  else if (k === 'f' || k === 'F') state.station && app.toggleFavorite(state.station);
  else if (k === 's' || k === 'S') {
    e.preventDefault();
    panel.focusSearch();
  } else if (k === 'r' || k === 'R') app.random();
});

/* ======================= Start ======================= */

function applyTheme() {
  document.documentElement.dataset.theme = settings.get('theme');
  document.querySelector('meta[name=theme-color]').content = settings.get('theme') === 'light' ? '#e9efec' : '#050807';
  globe?.setTheme(settings.get('theme'));
}
function effectiveQuality() {
  const q = settings.get('quality');
  return q === 'auto' ? autoQuality() : q;
}

async function loadPlaces() {
  $('#loading-globe').hidden = false;
  try {
    const data = await api.places();
    state.demo = !!data.demo;
    state.places = data.places.map(([id, lat, lon, count, title, country, countryCode]) => ({ id, lat, lon, count, title, country, countryCode }));
    state.placeById = new Map(state.places.map((p) => [p.id, p]));
    globe.setPlaces(state.places);
    $('#loading-globe').hidden = true;
  } catch (e) {
    $('#loading-globe').innerHTML = `<span>${esc(t('loadError'))}</span> <button class="chip-btn" id="retry-load">${esc(t('retry'))}</button>`;
    $('#retry-load').onclick = loadPlaces;
    throw e;
  }
}

async function init() {
  applyI18n();
  document.documentElement.dataset.theme = settings.get('theme');
  if (effectiveQuality() === 'low') document.body.classList.add('no-blur');

  globe = createGlobe($('#globe'), {
    onHover(p) {
      const label = $('#tune-label');
      $('#crosshair').classList.toggle('locked', !!p);
      if (p) {
        label.textContent = `${p.title}${p.country ? ', ' + p.country : ''}`;
        label.classList.add('show');
      } else label.classList.remove('show');
    },
    onSettle(p) {
      app.tuneToPlace(p, { autoplay: true });
    },
    onPick(p) {
      app.tuneToPlace(p, { fly: true, autoplay: true, showPanel: true });
    },
  });
  globe.setQuality(effectiveQuality());
  applyTheme();
  window.globeRadio = { app, globe, player, emit }; // für Debugging in der Konsole
  panel = initPanel(app);
  panel.show('explore');

  // Lautstärke wiederherstellen
  const vol = $('#pl-volume');
  vol.value = String(player.audio.volume);
  const setMuteIcon = () => {
    const m = player.audio.muted || player.audio.volume === 0;
    $('#pl-mute').innerHTML = icon(m ? 'mute' : 'volume');
    $('#pl-mute').setAttribute('aria-pressed', String(player.audio.muted));
  };
  setMuteIcon();

  // Player-Leiste
  $('#pl-play').onclick = () => app.togglePlay();
  $('#pl-next').onclick = () => app.next(1);
  $('#pl-prev').onclick = () => app.next(-1);
  $('#pl-fav').onclick = () => state.station && app.toggleFavorite(state.station);
  $('#pl-mute').onclick = () => player.toggleMute();
  vol.oninput = () => player.setVolume(Number(vol.value));
  $('#pl-sleep').onclick = sleepMenu;
  $('#pl-name').onclick = $('#pl-logo').onclick = () => state.station && panel.showDetail(state.station);
  $('#pl-error-next').onclick = () => {
    hideError();
    app.next(1);
  };
  $('#pl-error-close').onclick = hideError;
  $('#np-copy').onclick = async () => {
    const tr = state.track;
    if (tr && (await copyText(tr.artist ? `${tr.artist} – ${tr.title}` : tr.title))) toast(t('copied'));
  };
  $('#np-spotify').onclick = () => state.track && openInSpotify(state.track);
  $('#np-more').onclick = moreMenu;
  $('#np-playlist').onclick = playlistMenu;

  // Karten-Buttons
  $('#btn-shuffle').onclick = () => app.random();
  $('#btn-compass').onclick = () => globe.resetNorth();
  $('#btn-zoom-in').onclick = () => globe.zoom(0.55);
  $('#btn-zoom-out').onclick = () => globe.zoom(1.8);
  $('#btn-locate').onclick = () => {
    if (!navigator.geolocation) return toast(t('geoDenied'));
    const b = $('#btn-locate');
    b.classList.add('busy');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        b.classList.remove('busy');
        const { latitude: lat, longitude: lon } = pos.coords;
        let best = null, bd = Infinity;
        for (const p of state.places) {
          const d = haversineKm(lat, lon, p.lat, p.lon);
          if (d < bd) (bd = d), (best = p);
        }
        if (!best || bd > 500) {
          globe.flyTo(lat, lon, 0.6, 1500);
          return toast(t('noPlaceNearby'));
        }
        app.tuneToPlace(best, { fly: true, autoplay: true, showPanel: true });
      },
      () => {
        b.classList.remove('busy');
        toast(t('geoDenied'));
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 }
    );
  };

  // Ereignisse
  on('player-state', ({ state: s, reason }) => {
    state.playerState = s;
    renderPlayState();
    panel.markActive();
    if (s === 'error') {
      stopWatching();
      showError(reason === 'timeout' ? t('offline') : t('streamError'));
    } else if (s === 'playing') hideError();
    if (s !== 'playing') renderNowPlaying();
  });
  on('volume', ({ volume }) => {
    vol.value = String(volume);
    setMuteIcon();
  });
  on('sleep', (m) => {
    const b = $('#sleep-badge');
    b.hidden = !m;
    b.textContent = m;
  });
  on('sleep-ended', () => {
    stopWatching();
    toast(t('sleepEnded'), 4000);
  });
  on('request-next', () => app.next(1));
  on('request-prev', () => app.next(-1));
  on('np', (ev) => {
    if (!state.station || ev.stationId !== state.station.id) return;
    if (ev.type === 'status') {
      state.npStatus = ev.status;
      if (!state.track) renderNowPlaying();
    } else if (ev.type === 'track') {
      state.trackSeen = true;
      state.track = ev.track;
      state.trackSource = ev.source;
      player.setTrack(ev.track);
      renderNowPlaying();
      if (ev.track) {
        songs.add({
          time: ev.ts || Date.now(), artist: ev.track.artist, title: ev.track.title, station: state.station.name, stationId: state.station.id,
          source: ev.source, cover: ev.track.cover || '', spotifyId: ev.track.spotify?.id || '', spotifyUrl: ev.track.spotify?.url || '',
        });
      }
    }
  });
  on('station', () => {
    state.track = null;
    state.npStatus = null;
    state.trackSeen = false;
  });
  on('favorites', renderStation);
  on('settings', (patch) => {
    if ('theme' in patch) applyTheme();
    if ('quality' in patch) {
      globe.setQuality(effectiveQuality());
      document.body.classList.toggle('no-blur', effectiveQuality() === 'low');
    }
    if ('lang' in patch) {
      renderPlayState();
      renderNowPlaying();
    }
    if ('recognition' in patch || 'recognitionInterval' in patch) {
      if (['playing', 'loading'].includes(player.state)) refreshWatch();
    }
    if ('source' in patch) {
      api.clearCache();
      state.place = null;
      state.placeData = null;
      globe.highlight(null);
      loadPlaces().then(() => panel.show('explore')).catch(() => {});
    }
  });
  window.addEventListener('resize', () => updateMarquee());
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.installPrompt = e;
  });
  // Seite im Hintergrund: Globus-Rendering pausieren (spart Akku), Radio läuft weiter
  document.addEventListener('visibilitychange', () => (document.hidden ? globe.pauseAnimation() : globe.resumeAnimation()));

  // Konfiguration & Daten
  api.config().then((c) => {
    state.config = c;
    if (c.spotify?.oauth) spotifyMe().then((u) => ((state.spotifyUser = u), renderNowPlaying()));
  }).catch(() => {});

  try {
    await loadPlaces();
  } catch {
    /* Fehleranzeige im Globus */
  }

  // Deep-Link oder letzten Sender wiederherstellen
  const routed = await route(true);
  if (!routed) {
    const last = session.lastStation;
    if (last) {
      await app.playStation(last, { fly: true, push: false, autoplay: false });
      setNpText(t('tapToPlay'), true);
    }
  }

  // Service Worker (PWA)
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}

init();
emit('ready');
