// Audio-Player: Streams (inkl. HLS), Rausch-Übergang, Fehlerbehandlung, Sleep-Timer, Media Session
import { api } from './api.js';
import { settings, session } from './store.js';
import { emit } from './util.js';

const LOAD_TIMEOUT = 15000;

class Player {
  constructor() {
    this.audio = new Audio();
    this.audio.preload = 'none';
    this.station = null;
    this.state = 'idle'; // idle | loading | playing | paused | error | blocked
    this.hls = null;
    this.triedProxy = false;
    this.loadTimer = null;
    this.sleepTimer = null;
    this.sleepEnd = 0;
    this.track = null;
    this.audio.volume = session.volume;
    this.audio.muted = session.muted;

    const a = this.audio;
    a.addEventListener('playing', () => {
      clearTimeout(this.loadTimer);
      this.stopStatic();
      this.setState('playing');
    });
    a.addEventListener('waiting', () => this.state === 'playing' && this.setState('loading'));
    a.addEventListener('stalled', () => this.state === 'playing' && this.setState('loading'));
    a.addEventListener('pause', () => {
      if (this.state === 'playing') this.setState('paused');
    });
    a.addEventListener('error', () => {
      if (!a.getAttribute('src') && !this.hls) return; // Fehler vom Leeren der Quelle ignorieren
      this.fail();
    });
    a.addEventListener('volumechange', () => {
      session.volume = a.volume;
      session.muted = a.muted;
      emit('volume', { volume: a.volume, muted: a.muted });
    });
    this.setupMediaSession();
  }

  setState(s, extra = {}) {
    this.state = s;
    emit('player-state', { state: s, station: this.station, ...extra });
    if ('mediaSession' in navigator) {
      navigator.mediaSession.playbackState = s === 'playing' || s === 'loading' ? 'playing' : s === 'idle' ? 'none' : 'paused';
    }
  }

  /** Neuen Sender laden; autoplay=false lädt nur (z. B. beim App-Start) */
  async load(station, { autoplay = true } = {}) {
    this.teardown();
    this.station = station;
    this.track = null;
    this.triedProxy = false;
    session.lastStation = station;
    this.updateMediaMeta();
    emit('station', station);
    if (!autoplay) {
      this.setState('paused');
      return;
    }
    return this.start();
  }

  async start(useProxy = false) {
    const st = this.station;
    if (!st) return;
    this.teardownMedia();
    this.setState('loading');
    if (!useProxy) this.playStatic();
    const url = useProxy ? api.streamProxyUrl(st.id) : st.url;
    const isHls = !useProxy && (st.hls || /\.m3u8(\?|$)/i.test(url));
    const a = this.audio;
    if (isHls && !a.canPlayType('application/vnd.apple.mpegurl') && window.Hls?.isSupported()) {
      this.hls = new window.Hls({ lowLatencyMode: false, maxBufferLength: 20 });
      this.hls.on(window.Hls.Events.ERROR, (_, data) => data.fatal && this.fail());
      this.hls.loadSource(url);
      this.hls.attachMedia(a);
    } else {
      a.src = url;
    }
    clearTimeout(this.loadTimer);
    this.loadTimer = setTimeout(() => this.state === 'loading' && this.fail('timeout'), LOAD_TIMEOUT);
    try {
      await a.play();
    } catch (e) {
      if (e?.name === 'NotAllowedError') {
        clearTimeout(this.loadTimer);
        this.stopStatic();
        this.setState('blocked');
      } else if (e?.name !== 'AbortError') {
        this.fail();
      }
    }
  }

  fail(reason) {
    if (!this.station || this.state === 'idle' || this.state === 'paused' || this.state === 'blocked') return;
    clearTimeout(this.loadTimer);
    if (!this.triedProxy) {
      // Zweiter Versuch über den lokalen Proxy (hilft bei Playlists, falschen Content-Types, Redirect-Ketten)
      this.triedProxy = true;
      return this.start(true);
    }
    this.stopStatic();
    this.teardownMedia();
    this.setState('error', { reason });
  }

  toggle() {
    if (!this.station) return false;
    if (this.state === 'playing' || this.state === 'loading') this.pause();
    else if (this.state === 'error') {
      this.triedProxy = false;
      this.start(false);
    } else this.start(this.triedProxy);
    return true;
  }

  pause() {
    // Live-Radio: Verbindung wirklich trennen, damit beim Fortsetzen live weitergespielt wird
    clearTimeout(this.loadTimer);
    this.stopStatic();
    this.teardownMedia();
    this.setState('paused');
  }

  stop() {
    this.pause();
  }

  teardownMedia() {
    if (this.hls) {
      this.hls.destroy();
      this.hls = null;
    }
    const a = this.audio;
    a.pause();
    a.removeAttribute('src');
    a.load();
  }

  teardown() {
    clearTimeout(this.loadTimer);
    this.stopStatic();
    this.teardownMedia();
  }

  setVolume(v) {
    this.audio.volume = Math.max(0, Math.min(1, v));
    if (this.audio.volume > 0) this.audio.muted = false;
  }
  toggleMute() {
    this.audio.muted = !this.audio.muted;
  }

  /* ---------- Rauschen beim Senderwechsel ---------- */
  ensureCtx() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      const len = this.ctx.sampleRate * 2;
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = buf.getChannelData(0);
      let last = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        last = 0.7 * last + 0.3 * white; // leicht gefärbt
        d[i] = last * (0.75 + 0.25 * Math.sin(i / 900)); // „Wabern“ wie beim Kurzwellenradio
      }
      this.noiseBuf = buf;
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  playStatic() {
    if (!settings.get('staticSound') || this.audio.muted) return;
    const ctx = this.ensureCtx();
    if (!ctx) return;
    this.stopStatic(true);
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1800;
    bp.Q.value = 0.6;
    const gain = ctx.createGain();
    const vol = 0.16 * this.audio.volume;
    gain.gain.setValueAtTime(0, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(vol, ctx.currentTime + 0.08);
    gain.gain.setValueAtTime(vol, ctx.currentTime + 2.5);
    gain.gain.linearRampToValueAtTime(vol * 0.35, ctx.currentTime + 4);
    src.connect(bp).connect(gain).connect(ctx.destination);
    src.start();
    src.stop(ctx.currentTime + 6);
    this.noise = { src, gain };
  }

  stopStatic(immediate = false) {
    const n = this.noise;
    if (!n || !this.ctx) return;
    this.noise = null;
    const t = this.ctx.currentTime;
    try {
      n.gain.gain.cancelScheduledValues(t);
      n.gain.gain.setValueAtTime(n.gain.gain.value, t);
      n.gain.gain.linearRampToValueAtTime(0, t + (immediate ? 0.03 : 0.35));
      n.src.stop(t + (immediate ? 0.05 : 0.4));
    } catch { /* bereits gestoppt */ }
  }

  /* ---------- Sleep-Timer ---------- */
  setSleep(minutes) {
    clearTimeout(this.sleepTimer);
    clearInterval(this.sleepTick);
    this.sleepEnd = 0;
    if (minutes > 0) {
      this.sleepEnd = Date.now() + minutes * 60000;
      this.sleepTimer = setTimeout(() => this.fadeOutAndStop(), minutes * 60000);
      this.sleepTick = setInterval(() => emit('sleep', this.sleepRemaining()), 30000);
    }
    emit('sleep', this.sleepRemaining());
  }
  sleepRemaining() {
    return this.sleepEnd ? Math.max(0, Math.ceil((this.sleepEnd - Date.now()) / 60000)) : 0;
  }
  fadeOutAndStop() {
    const a = this.audio;
    const start = a.volume;
    let i = 0;
    const iv = setInterval(() => {
      i++;
      a.volume = Math.max(0, start * (1 - i / 20));
      if (i >= 20) {
        clearInterval(iv);
        this.pause();
        a.volume = start;
        this.sleepEnd = 0;
        clearInterval(this.sleepTick);
        emit('sleep', 0);
        emit('sleep-ended');
      }
    }, 250);
  }

  /* ---------- Media Session ---------- */
  setTrack(track) {
    this.track = track;
    this.updateMediaMeta();
  }

  updateMediaMeta() {
    if (!('mediaSession' in navigator) || !this.station) return;
    const st = this.station;
    const tr = this.track;
    const art = [];
    if (tr?.cover) art.push({ src: tr.cover, sizes: '300x300' });
    if (st.favicon) art.push({ src: st.favicon, sizes: '512x512' });
    art.push({ src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' });
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: tr ? tr.title : st.name,
        artist: tr ? tr.artist || st.name : [st.placeTitle, st.country].filter(Boolean).join(', '),
        album: tr ? st.name : 'Globe Radio',
        artwork: art,
      });
    } catch { /* ältere Browser */ }
  }

  setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const h = (action, fn) => {
      try {
        ms.setActionHandler(action, fn);
      } catch { /* nicht unterstützt */ }
    };
    h('play', () => this.state !== 'playing' && this.toggle());
    h('pause', () => this.pause());
    h('stop', () => this.pause());
    h('nexttrack', () => emit('request-next'));
    h('previoustrack', () => emit('request-prev'));
  }
}

export const player = new Player();
