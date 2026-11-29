// Persistenter Zustand im localStorage: Einstellungen, Favoriten, Verlauf, erkannte Songs
import { emit } from './util.js';

const P = 'globeradio:';
const read = (k, d) => {
  try {
    const v = localStorage.getItem(P + k);
    return v ? JSON.parse(v) : d;
  } catch {
    return d;
  }
};
const write = (k, v) => {
  try {
    localStorage.setItem(P + k, JSON.stringify(v));
  } catch { /* Speicher voll / privat */ }
};

const DEFAULTS = {
  theme: 'dark',
  lang: (navigator.language || 'de').toLowerCase().startsWith('de') ? 'de' : 'en',
  quality: 'auto', // auto | low | medium | high
  staticSound: true,
  autoplay: true,
  source: 'radiobrowser',
  recognition: true,
  recognitionInterval: 45,
  spotifyOpen: 'auto', // auto | app | web
};

export const settings = {
  data: { ...DEFAULTS, ...read('settings', {}) },
  get(k) {
    return this.data[k];
  },
  set(patch) {
    Object.assign(this.data, patch);
    write('settings', this.data);
    emit('settings', patch);
  },
};

/** Station auf die Felder reduzieren, die wir speichern wollen */
export const slim = (s) => ({
  id: s.id, name: s.name, url: s.url, hls: !!s.hls, favicon: s.favicon || '', homepage: s.homepage || '',
  tags: s.tags || [], codec: s.codec || '', bitrate: s.bitrate || 0, country: s.country || '', countryCode: s.countryCode || '',
  placeId: s.placeId || null, placeTitle: s.placeTitle || '', lat: s.lat ?? null, lon: s.lon ?? null, source: s.source || '', slug: s.slug || '',
});

export const favorites = {
  list: read('favorites', []),
  save() {
    write('favorites', this.list);
    emit('favorites');
  },
  has(id) {
    return this.list.some((s) => s.id === id);
  },
  toggle(station) {
    if (this.has(station.id)) this.list = this.list.filter((s) => s.id !== station.id);
    else this.list.unshift({ ...slim(station), addedAt: Date.now() });
    this.save();
    return this.has(station.id);
  },
  move(from, to) {
    if (from === to || from < 0 || to < 0 || from >= this.list.length || to >= this.list.length) return;
    const [x] = this.list.splice(from, 1);
    this.list.splice(to, 0, x);
    this.save();
  },
  sort(by) {
    const cmp = {
      name: (a, b) => a.name.localeCompare(b.name),
      country: (a, b) => (a.country || '').localeCompare(b.country || '') || a.name.localeCompare(b.name),
      added: (a, b) => (b.addedAt || 0) - (a.addedAt || 0),
    }[by];
    if (cmp) this.list.sort(cmp), this.save();
  },
  exportJson() {
    return JSON.stringify({ app: 'globe-radio', version: 1, exportedAt: new Date().toISOString(), favorites: this.list }, null, 2);
  },
  importJson(text) {
    const j = JSON.parse(text);
    const arr = Array.isArray(j) ? j : j.favorites;
    if (!Array.isArray(arr)) throw new Error('Kein gültiges Favoriten-Format');
    let added = 0;
    for (const s of arr) {
      if (!s?.id || !s?.name || this.has(s.id)) continue;
      this.list.push({ ...slim(s), addedAt: s.addedAt || Date.now() });
      added++;
    }
    this.save();
    return added;
  },
};

export const history = {
  list: read('history', []),
  add(station) {
    this.list = [{ ...slim(station), playedAt: Date.now() }, ...this.list.filter((s) => s.id !== station.id)].slice(0, 60);
    write('history', this.list);
    emit('history');
  },
  clear() {
    this.list = [];
    write('history', this.list);
    emit('history');
  },
};

export const songs = {
  list: read('songs', []),
  add(entry) {
    const last = this.list[0];
    if (last && last.artist === entry.artist && last.title === entry.title && last.stationId === entry.stationId) return;
    this.list.unshift(entry);
    this.list = this.list.slice(0, 300);
    write('songs', this.list);
    emit('songs');
  },
  clear() {
    this.list = [];
    write('songs', this.list);
    emit('songs');
  },
  csv() {
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const head = ['Zeit', 'Interpret', 'Titel', 'Sender', 'Quelle', 'Spotify'];
    const rows = this.list.map((s) => [new Date(s.time).toLocaleString(), s.artist, s.title, s.station, s.source, s.spotifyUrl || ''].map(q).join(';'));
    return '﻿' + [head.map(q).join(';'), ...rows].join('\r\n');
  },
};

export const session = {
  get volume() {
    return read('volume', 0.8);
  },
  set volume(v) {
    write('volume', v);
  },
  get muted() {
    return read('muted', false);
  },
  set muted(v) {
    write('muted', v);
  },
  get lastStation() {
    return read('lastStation', null);
  },
  set lastStation(s) {
    write('lastStation', s ? slim(s) : null);
  },
  /** zufällige ID für den optionalen Spotify-Login */
  get sid() {
    let s = read('sid', null);
    if (!s) {
      s = crypto.getRandomValues(new Uint32Array(4)).join('-');
      write('sid', s);
    }
    return s;
  },
};
