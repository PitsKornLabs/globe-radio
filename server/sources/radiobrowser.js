/**
 * Datenquelle: Radio-Browser (https://www.radio-browser.info) – offene Community-Datenbank.
 * Lädt alle Sender mit Geo-Koordinaten, fasst sie zu "Orten" zusammen und cached das Ergebnis.
 */
import path from 'node:path';
import {
  fetchJSON, hashId, haversineKm, normalize, readJsonFile, writeJsonFile, seededShuffle, slugify, log, UA,
} from '../lib/util.js';

const MIRRORS = [
  'https://de1.api.radio-browser.info',
  'https://de2.api.radio-browser.info',
  'https://fi1.api.radio-browser.info',
  'https://nl1.api.radio-browser.info',
  'https://at1.api.radio-browser.info',
  'https://all.api.radio-browser.info',
];

const CLUSTER_KM = 18; // Sender innerhalb dieses Radius bilden einen Ort

export class RadioBrowserSource {
  constructor({ dataDir, ttlHours = 24 }) {
    this.name = 'radiobrowser';
    this.cacheFile = path.join(dataDir, 'cache', 'radiobrowser.json');
    this.demoFile = path.join(dataDir, 'demo-stations.json');
    this.ttl = ttlHours * 3600 * 1000;
    this.stations = [];
    this.byId = new Map();
    this.places = [];
    this.placeById = new Map();
    this.updated = 0;
    this.isDemo = false;
    this.loading = null;
  }

  async rbFetch(p, timeout = 60000) {
    let lastErr;
    for (const m of MIRRORS) {
      try {
        return await fetchJSON(m + p, { timeout, headers: { 'User-Agent': UA } });
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr;
  }

  async ensure() {
    if (this.stations.length && Date.now() - this.updated < this.ttl) return;
    if (this.loading) return this.loading;
    this.loading = this.load().finally(() => (this.loading = null));
    return this.loading;
  }

  async load() {
    const cached = await readJsonFile(this.cacheFile);
    if (cached?.stations?.length && Date.now() - cached.updated < this.ttl) {
      this.ingest(cached.stations, cached.updated);
      log.info(`Radio-Browser: ${cached.stations.length} Sender aus Cache geladen`);
      return;
    }
    try {
      log.info('Radio-Browser: lade Senderliste (einmal pro Tag, kann ~20 s dauern) …');
      const raw = await this.rbFetch(
        '/json/stations/search?has_geo_info=true&hidebroken=true&limit=200000&order=votes&reverse=true',
        120000
      );
      const stations = raw.map(compactStation).filter(Boolean);
      if (!stations.length) throw new Error('leere Antwort');
      const now = Date.now();
      await writeJsonFile(this.cacheFile, { updated: now, stations });
      this.ingest(stations, now);
      log.info(`Radio-Browser: ${stations.length} Sender, ${this.places.length} Orte`);
    } catch (e) {
      if (cached?.stations?.length) {
        log.warn('Radio-Browser nicht erreichbar, nutze veralteten Cache:', e.message);
        this.ingest(cached.stations, cached.updated);
        this.updated = Date.now() - this.ttl + 30 * 60 * 1000; // in 30 min erneut versuchen
      } else {
        log.warn('Radio-Browser nicht erreichbar, nutze Demo-Daten:', e.message);
        const demo = (await readJsonFile(this.demoFile)) || [];
        this.ingest(demo.map(compactStation).filter(Boolean), Date.now() - this.ttl + 5 * 60 * 1000);
        this.isDemo = true;
      }
    }
  }

  ingest(stations, updated) {
    this.stations = stations;
    this.updated = updated;
    this.byId = new Map(stations.map((s) => [s.id, s]));
    this.buildPlaces();
  }

  buildPlaces() {
    // Gitter-Index für schnelles Clustering
    const grid = new Map();
    const places = [];
    const key = (lat, lon) => `${Math.floor(lat / 0.5)}:${Math.floor(lon / 0.5)}`;
    const sorted = this.stations.slice().sort((a, b) => b.votes - a.votes || (a.id < b.id ? -1 : 1));
    for (const s of sorted) {
      let found = null;
      const gy = Math.floor(s.lat / 0.5), gx = Math.floor(s.lon / 0.5);
      outer: for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const cell = grid.get(`${gy + dy}:${gx + dx}`);
          if (!cell) continue;
          for (const p of cell) {
            if (p.countryCode === s.countryCode && haversineKm(p.lat, p.lon, s.lat, s.lon) < CLUSTER_KM) {
              found = p;
              break outer;
            }
          }
        }
      }
      if (!found) {
        found = {
          id: hashId(`${s.countryCode}|${s.lat.toFixed(1)}|${s.lon.toFixed(1)}`),
          lat: s.lat,
          lon: s.lon,
          countryCode: s.countryCode,
          country: s.country,
          stationIds: [],
          states: new Map(),
        };
        places.push(found);
        const k = key(s.lat, s.lon);
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(found);
      }
      found.stationIds.push(s.id);
      if (s.state) found.states.set(s.state, (found.states.get(s.state) || 0) + 1);
    }
    // eindeutige IDs + Titel
    const seen = new Set();
    for (const p of places) {
      while (seen.has(p.id)) p.id = hashId(p.id + 'x');
      seen.add(p.id);
      let best = '', n = 0;
      for (const [st, c] of p.states) if (c > n) (best = st), (n = c);
      p.title = best || p.country || 'Unbekannt';
      p.count = p.stationIds.length;
      delete p.states;
      for (const id of p.stationIds) this.byId.get(id).placeId = p.id;
    }
    this.places = places;
    this.placeById = new Map(places.map((p) => [p.id, p]));
  }

  publicStation(s) {
    if (!s) return null;
    const p = this.placeById.get(s.placeId);
    return {
      id: s.id,
      source: 'radiobrowser',
      name: s.name,
      url: s.url,
      hls: s.hls,
      favicon: s.favicon,
      homepage: s.homepage,
      tags: s.tags,
      codec: s.codec,
      bitrate: s.bitrate,
      country: s.country,
      countryCode: s.countryCode,
      placeId: s.placeId,
      placeTitle: p?.title || s.state || s.country,
      lat: p?.lat ?? s.lat,
      lon: p?.lon ?? s.lon,
      slug: slugify(s.name),
    };
  }

  publicPlace(p, extra = {}) {
    return { id: p.id, title: p.title, country: p.country, countryCode: p.countryCode, lat: p.lat, lon: p.lon, count: p.count, slug: slugify(p.title), ...extra };
  }

  async getPlaces() {
    await this.ensure();
    return {
      source: this.name,
      demo: this.isDemo,
      updated: this.updated,
      places: this.places.map((p) => [p.id, +p.lat.toFixed(4), +p.lon.toFixed(4), p.count, p.title, p.country, p.countryCode]),
    };
  }

  async getPlace(id) {
    await this.ensure();
    const p = this.placeById.get(id);
    if (!p) return null;
    const stations = p.stationIds.map((sid) => this.publicStation(this.byId.get(sid)));
    const score = (s) => s.votes + s.clicks / 10;
    const popular = this.stations
      .filter((s) => s.countryCode === p.countryCode)
      .sort((a, b) => score(b) - score(a))
      .slice(0, 12)
      .map((s) => this.publicStation(s));
    const day = Math.floor(Date.now() / 86400000);
    const top = this.stations.slice().sort((a, b) => b.votes - a.votes).slice(0, 400);
    const featured = seededShuffle(top, day).slice(0, 8).map((s) => this.publicStation(s));
    const nearby = this.places
      .filter((o) => o !== p)
      .map((o) => ({ o, d: haversineKm(p.lat, p.lon, o.lat, o.lon) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, 10)
      .map(({ o, d }) => this.publicPlace(o, { distanceKm: Math.round(d) }));
    const cities = this.places
      .filter((o) => o.countryCode === p.countryCode)
      .sort((a, b) => b.count - a.count)
      .slice(0, 40)
      .map((o) => this.publicPlace(o));
    return { place: this.publicPlace(p), stations, popular, featured, nearby, cities };
  }

  async getStation(id) {
    await this.ensure();
    const s = this.byId.get(id);
    if (s) return this.publicStation(s);
    // nicht im Geo-Cache → direkt bei Radio-Browser nachfragen
    try {
      const [raw] = await this.rbFetch(`/json/stations/byuuid/${encodeURIComponent(id)}`, 10000);
      const c = raw && compactStation(raw, true);
      return c ? { ...this.publicStation({ ...c, placeId: null }), placeId: null } : null;
    } catch {
      return null;
    }
  }

  async search(q) {
    await this.ensure();
    const nq = normalize(q);
    if (!nq) return { stations: [], places: [], countries: [] };
    const rank = (text, extra = 0) => {
      const t = normalize(text);
      if (t === nq) return 1000 + extra;
      if (t.startsWith(nq)) return 500 + extra;
      if (t.includes(' ' + nq)) return 200 + extra;
      if (t.includes(nq)) return 100 + extra;
      return -1;
    };
    const stations = [];
    for (const s of this.stations) {
      let r = rank(s.name, Math.min(99, s.votes / 50));
      if (r < 0 && s.tags.some((t) => normalize(t) === nq)) r = 50 + Math.min(49, s.votes / 100);
      if (r >= 0) stations.push([r, s]);
    }
    stations.sort((a, b) => b[0] - a[0]);
    const places = [];
    for (const p of this.places) {
      const r = rank(p.title, Math.min(99, p.count));
      if (r >= 0) places.push([r, p]);
    }
    places.sort((a, b) => b[0] - a[0]);
    const countryMap = new Map();
    for (const p of this.places) {
      if (rank(p.country) < 0 && normalize(p.countryCode) !== nq) continue;
      const c = countryMap.get(p.countryCode);
      if (!c) countryMap.set(p.countryCode, { code: p.countryCode, title: p.country, count: p.count, top: p });
      else {
        c.count += p.count;
        if (p.count > c.top.count) c.top = p;
      }
    }
    return {
      stations: stations.slice(0, 15).map(([, s]) => this.publicStation(s)),
      places: places.slice(0, 10).map(([, p]) => this.publicPlace(p)),
      countries: [...countryMap.values()].slice(0, 6).map((c) => ({
        code: c.code, title: c.title, count: c.count, place: this.publicPlace(c.top),
      })),
    };
  }

  async random() {
    await this.ensure();
    const s = this.stations[Math.floor(Math.random() * this.stations.length)];
    return this.publicStation(s);
  }

  async resolveStream(id) {
    const st = await this.getStation(id);
    return st ? { url: st.url, name: st.name, hls: st.hls } : null;
  }

  /** Klickzähler bei Radio-Browser erhöhen (Etikette der API) */
  async click(id) {
    try {
      await this.rbFetch(`/json/url/${encodeURIComponent(id)}`, 5000);
    } catch { /* egal */ }
  }
}

function compactStation(r, allowNoGeo = false) {
  const lat = Number(r.geo_lat), lon = Number(r.geo_long);
  const hasGeo = Number.isFinite(lat) && Number.isFinite(lon) && !(lat === 0 && lon === 0) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  if (!hasGeo && !allowNoGeo) return null;
  const url = r.url_resolved || r.url;
  if (!url || !r.stationuuid) return null;
  return {
    id: r.stationuuid,
    name: (r.name || '').trim().replace(/\s+/g, ' ') || 'Unbenannt',
    url,
    hls: r.hls === 1 || r.hls === true || /\.m3u8(\?|$)/i.test(url),
    favicon: r.favicon || '',
    homepage: r.homepage || '',
    tags: String(r.tags || '').split(',').map((t) => t.trim()).filter(Boolean).slice(0, 8),
    codec: r.codec || '',
    bitrate: Number(r.bitrate) || 0,
    country: r.country || r.countrycode || '',
    countryCode: (r.countrycode || '').toUpperCase(),
    state: (r.state || '').trim(),
    lat: hasGeo ? lat : 0,
    lon: hasGeo ? lon : 0,
    votes: Number(r.votes) || 0,
    clicks: Number(r.clickcount) || 0,
  };
}
