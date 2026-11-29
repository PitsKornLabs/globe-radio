/**
 * "Now Playing": beobachtet einen Radiostream im Backend und meldet erkannte Songs.
 *
 * Fallback-Kette:
 *   1. ICY/Shoutcast/Icecast-Metadaten (Header "Icy-MetaData: 1", StreamTitle)
 *   2. HLS: #EXTINF-Titel bzw. ID3-Tags in den Segmenten
 *   3. Audio-Fingerprinting (AudD/ACRCloud) mit einem ~10 s Ausschnitt
 *
 * Pro Sender gibt es höchstens einen Watcher, egal wie viele Browser-Tabs zuhören.
 */
import { EventEmitter } from 'node:events';
import { openStream, fetchText, fetchBuffer, log } from './util.js';
import { parseStreamTitle, parseIcyFields, titleFromIcyJson, findId3, parseExtinf, parsePlaylist } from './metadata.js';
import { identify, fingerprintProvider } from './fingerprint.js';
import { enrichTrack } from './enrich.js';

const SAMPLE_SECONDS = 10;
const RING_SECONDS = 14;

class Watcher extends EventEmitter {
  constructor(id, resolveStream) {
    super();
    this.id = id;
    this.resolveStream = resolveStream;
    this.opts = { fingerprint: true, interval: 45 };
    this.clients = new Set();
    this.lastTrack = null; // zuletzt gesendetes Track-Event
    this.status = 'connecting';
    this.mode = null; // icy | hls | raw
    this.metaOk = false; // aktuelle Metadaten liefern einen Song
    this.ring = []; // [{t, buf}]
    this.mime = 'audio/mpeg';
    this.running = false;
    this.timers = new Set();
    this.lastFp = 0;
    this.fpBusy = false;
    this.name = '';
  }

  emitEvent(ev) {
    if (ev.type === 'track') this.lastTrack = ev;
    if (ev.type === 'status') this.status = ev.status;
    for (const c of this.clients) c(ev);
  }

  setStatus(status, extra = {}) {
    if (this.status === status && !extra.force) return;
    this.emitEvent({ type: 'status', status, mode: this.mode, fingerprint: this.fpActive(), ...extra });
  }

  fpActive() {
    return !!(this.opts.fingerprint && fingerprintProvider());
  }

  setOptions(opts) {
    const before = this.fpActive();
    this.opts = { ...this.opts, ...opts };
    this.opts.interval = Math.min(600, Math.max(20, Number(this.opts.interval) || 45));
    if (!before && this.fpActive() && this.mode === 'none') this.restart();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.connect();
    const tick = setInterval(() => this.maybeFingerprint(), 5000);
    this.timers.add(tick);
  }

  stop() {
    this.running = false;
    for (const t of this.timers) clearInterval(t), clearTimeout(t);
    this.timers.clear();
    this.req?.destroy();
    this.req = null;
    this.hlsAbort = true;
  }

  restart() {
    this.req?.destroy();
    this.req = null;
    this.hlsAbort = true;
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (this.running) this.connect();
    }, 500);
    this.timers.add(t);
  }

  retryLater(sec = 30) {
    if (!this.running) return;
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (this.running) this.connect();
    }, sec * 1000);
    this.timers.add(t);
  }

  pushAudio(buf) {
    const now = Date.now();
    this.ring.push({ t: now, buf });
    while (this.ring.length && now - this.ring[0].t > RING_SECONDS * 1000) this.ring.shift();
  }

  async connect() {
    this.hlsAbort = false;
    this.ring = [];
    try {
      const info = await this.resolveStream(this.id);
      if (!info?.url) throw new Error('Sender unbekannt');
      this.name = info.name || '';
      let url = info.url;

      // .pls/.m3u-Playlists auflösen
      if (/\.(pls|m3u)(\?|$)/i.test(url) && !/\.m3u8/i.test(url)) {
        const { text, url: final } = await fetchText(url, { maxBytes: 64 * 1024 });
        url = parsePlaylist(text, final) || url;
      }
      if (info.hls || /\.m3u8(\?|$)/i.test(url)) return this.runHls(url);

      const { res, req, url: finalUrl } = await openStream(url, { headers: { 'Icy-MetaData': '1' } });
      if (!this.running) return req.destroy();
      this.req = req;
      const ct = String(res.headers['content-type'] || '').toLowerCase();
      if (ct.includes('mpegurl') && !ct.includes('audio/x-mpegurl') || /\.m3u8/i.test(finalUrl)) {
        req.destroy();
        return this.runHls(finalUrl);
      }
      if (ct.includes('audio/x-mpegurl') || ct.includes('scpls') || ct.includes('text/')) {
        // Playlist statt Audio → einlesen und erneut verbinden
        const chunks = [];
        for await (const c of res) {
          chunks.push(c);
          if (Buffer.concat(chunks).length > 64 * 1024) break;
        }
        req.destroy();
        const text = Buffer.concat(chunks).toString('utf8');
        if (text.includes('#EXTM3U') && text.includes('#EXT-X-')) return this.runHls(finalUrl);
        const next = parsePlaylist(text, finalUrl);
        if (!next) throw new Error('Playlist ohne Stream-URL');
        return this.connectDirect(next);
      }
      this.handleAudioResponse(res, req, ct);
    } catch (e) {
      log.warn(`Now Playing [${this.id}]:`, e.message);
      this.mode = 'error';
      this.setStatus('error', { message: e.message });
      this.retryLater(45);
    }
  }

  async connectDirect(url) {
    const { res, req } = await openStream(url, { headers: { 'Icy-MetaData': '1' } });
    if (!this.running) return req.destroy();
    this.req = req;
    this.handleAudioResponse(res, req, String(res.headers['content-type'] || '').toLowerCase());
  }

  handleAudioResponse(res, req, ct) {
    this.mime = ct.split(';')[0] || 'audio/mpeg';
    const metaint = parseInt(res.headers['icy-metaint'], 10);
    res.on('error', () => {});
    res.on('close', () => {
      if (this.running && this.req === req) {
        this.req = null;
        this.retryLater(10);
      }
    });

    if (metaint > 0) {
      this.mode = 'icy';
      this.setStatus('listening');
      this.readIcy(res, metaint);
    } else if (this.fpActive()) {
      this.mode = 'raw';
      this.metaOk = false;
      this.setStatus('fingerprinting');
      res.on('data', (c) => this.pushAudio(c));
    } else {
      // keine Metadaten, kein Fingerprinting → Verbindung schließen, Bandbreite sparen
      this.mode = 'none';
      this.req = null;
      req.destroy();
      this.setStatus('nometa');
      this.emitTrack(null, 'none');
    }
  }

  readIcy(res, metaint) {
    let state = 'audio', remaining = metaint, metaLen = 0, meta = null, got = 0;
    let gotFirstMeta = false;
    const firstMetaTimer = setTimeout(() => {
      if (!gotFirstMeta && this.running) {
        this.metaOk = false;
        this.setStatus(this.fpActive() ? 'fingerprinting' : 'nometa');
      }
    }, 20000);
    this.timers.add(firstMetaTimer);

    res.on('data', (chunk) => {
      let i = 0;
      const audioParts = [];
      while (i < chunk.length) {
        if (state === 'audio') {
          const n = Math.min(remaining, chunk.length - i);
          audioParts.push(chunk.subarray(i, i + n));
          i += n;
          remaining -= n;
          if (remaining === 0) state = 'len';
        } else if (state === 'len') {
          metaLen = chunk[i++] * 16;
          if (metaLen === 0) {
            state = 'audio';
            remaining = metaint;
          } else {
            meta = Buffer.alloc(metaLen);
            got = 0;
            state = 'meta';
          }
        } else {
          const n = Math.min(metaLen - got, chunk.length - i);
          chunk.copy(meta, got, i, i + n);
          got += n;
          i += n;
          if (got === metaLen) {
            gotFirstMeta = true;
            this.onIcyMeta(meta);
            state = 'audio';
            remaining = metaint;
          }
        }
      }
      if (audioParts.length) this.pushAudio(audioParts.length === 1 ? Buffer.from(audioParts[0]) : Buffer.concat(audioParts));
    });
  }

  onIcyMeta(buf) {
    const fields = parseIcyFields(buf);
    const raw = fields.StreamTitle ?? null;
    const fromJson = titleFromIcyJson(fields.json);
    if (raw === null && !fromJson) return;
    // Getrennte JSON-Felder haben Vorrang (eindeutige Reihenfolge Interpret/Titel)
    const parsed = (fromJson && toParsed(fromJson, this.name)) || parseStreamTitle(raw, this.name);
    this.metaOk = !!parsed;
    if (parsed) {
      this.setStatus('listening');
      this.emitTrack(parsed, 'icy');
    } else {
      this.emitTrack(null, 'icy', raw);
      if (this.fpActive()) this.setStatus('fingerprinting');
    }
  }

  async runHls(url) {
    this.mode = 'hls';
    this.mime = 'audio/aac';
    this.setStatus('listening');
    let lastSeg = null;
    let mediaUrl = url;
    let misses = 0;
    while (this.running && !this.hlsAbort) {
      try {
        let { text, url: final } = await fetchText(mediaUrl, { maxBytes: 256 * 1024 });
        if (text.includes('#EXT-X-STREAM-INF')) {
          // Master-Playlist → Variante mit niedrigster Bandbreite
          const lines = text.split(/\r?\n/);
          let best = null;
          for (let i = 0; i < lines.length; i++) {
            const m = lines[i].match(/#EXT-X-STREAM-INF:.*BANDWIDTH=(\d+)/);
            if (m && lines[i + 1] && !lines[i + 1].startsWith('#')) {
              const bw = +m[1];
              if (!best || bw < best.bw) best = { bw, uri: lines[i + 1].trim() };
            }
          }
          if (!best) throw new Error('HLS-Master ohne Varianten');
          mediaUrl = new URL(best.uri, final).toString();
          continue;
        }
        const lines = text.split(/\r?\n/);
        let seg = null, extinf = null;
        for (let i = lines.length - 1; i >= 0; i--) {
          const l = lines[i].trim();
          if (!seg && l && !l.startsWith('#')) seg = new URL(l, final).toString();
          else if (seg && l.startsWith('#EXTINF')) {
            extinf = parseExtinf(l);
            break;
          }
        }
        let found = null;
        if (extinf) found = toParsed(extinf, this.name);
        if (seg && seg !== lastSeg) {
          lastSeg = seg;
          const buf = await fetchBuffer(seg, { maxBytes: 3 * 1024 * 1024 });
          if (/\.ts(\?|$)/i.test(seg)) this.mime = 'video/mp2t';
          this.pushAudio(buf);
          if (!found) {
            const id3 = findId3(buf);
            if (id3) found = toParsed(id3, this.name);
          }
        }
        if (found) {
          misses = 0;
          this.metaOk = true;
          this.emitTrack(found, 'hls');
        } else if (++misses === 3) {
          this.metaOk = false;
          this.setStatus(this.fpActive() ? 'fingerprinting' : 'nometa');
          if (!this.fpActive()) this.emitTrack(null, 'hls');
        }
      } catch (e) {
        log.warn(`HLS [${this.id}]:`, e.message);
      }
      await new Promise((r) => {
        const t = setTimeout(() => (this.timers.delete(t), r()), 8000);
        this.timers.add(t);
      });
    }
  }

  async maybeFingerprint() {
    if (!this.running || !this.fpActive() || this.fpBusy || this.metaOk) return;
    if (!['raw', 'icy', 'hls'].includes(this.mode)) return;
    if (Date.now() - this.lastFp < this.opts.interval * 1000) return;
    const now = Date.now();
    const parts = this.ring.filter((r) => now - r.t <= (SAMPLE_SECONDS + 1) * 1000);
    if (!parts.length || now - this.ring[0].t < (SAMPLE_SECONDS - 1) * 1000) return; // noch nicht genug Audio
    const sample = Buffer.concat(parts.map((p) => p.buf)).subarray(0, 1.5 * 1024 * 1024);
    this.fpBusy = true;
    this.lastFp = now;
    try {
      const r = await identify(sample, this.mime);
      if (!this.running) return;
      if (r?.error === 'limit') this.setStatus('fp-limit', { force: true });
      else if (r?.title) this.emitTrack({ artist: r.artist, title: r.title, album: r.album, raw: `${r.artist} - ${r.title}` }, 'fingerprint', null, r);
      else if (!r?.error) this.emitTrack(null, 'fingerprint');
      if (r?.error && r.error !== 'limit') this.lastFp = now - this.opts.interval * 500; // früher erneut probieren
    } finally {
      this.fpBusy = false;
    }
  }

  async emitTrack(parsed, source, raw = null, extra = {}) {
    if (!parsed) {
      if (this.lastTrack && !this.lastTrack.track) return;
      return this.emitEvent({ type: 'track', track: null, source, raw, station: this.name, ts: Date.now() });
    }
    const key = `${parsed.artist}|${parsed.title}`.toLowerCase();
    if (this.lastTrack?.track && this.lastTrack.key === key) return;
    this.lastTrackKeyPending = key;
    const info = await enrichTrack({ ...parsed, cover: extra.cover, spotifyId: extra.spotifyId, appleMusicUrl: extra.appleMusicUrl }).catch(() => null);
    if (this.lastTrackKeyPending !== key) return; // inzwischen neuer Titel
    this.emitEvent({
      type: 'track',
      key,
      source,
      station: this.name,
      ts: Date.now(),
      track: { artist: parsed.artist, title: parsed.title, album: parsed.album || '', raw: parsed.raw, ...(info || {}) },
    });
  }
}

function toParsed(o, stationName) {
  if (o.title && o.artist) return parseStreamTitle(`${o.artist} - ${o.title}`, stationName);
  return parseStreamTitle(o.streamTitle || o.title || '', stationName);
}

/* ---------- Hub ---------- */
const watchers = new Map();

export function subscribe(id, resolveStream, opts, send) {
  let w = watchers.get(id);
  if (!w) {
    w = new Watcher(id, resolveStream);
    watchers.set(id, w);
  }
  clearTimeout(w.stopTimer);
  w.clients.add(send);
  w.setOptions(opts);
  w.start();
  send({ type: 'status', status: w.status, mode: w.mode, fingerprint: w.fpActive() });
  if (w.lastTrack) send(w.lastTrack);
  return () => {
    w.clients.delete(send);
    if (!w.clients.size) {
      w.stopTimer = setTimeout(() => {
        if (!w.clients.size) {
          w.stop();
          watchers.delete(id);
        }
      }, 8000);
    }
  };
}

export function activeWatchers() {
  return [...watchers.values()].map((w) => ({ id: w.id, name: w.name, mode: w.mode, status: w.status, clients: w.clients.size }));
}
