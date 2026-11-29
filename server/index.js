/**
 * Globe Radio – lokaler Server
 * Liefert das Frontend aus und dient als Proxy für Radio-APIs, Stream-Metadaten,
 * Songerkennung und Spotify (Browser dürfen das wegen CORS nicht direkt).
 */
import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RadioBrowserSource } from './sources/radiobrowser.js';
import { subscribe, activeWatchers } from './lib/nowplaying.js';
import { fingerprintStatus } from './lib/fingerprint.js';
import { enrichTrack } from './lib/enrich.js';
import * as spotify from './lib/spotify.js';
import { openStream, log } from './lib/util.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 4567);
const HOST = process.env.HOST || 'localhost';
const TTL = Number(process.env.CACHE_TTL_HOURS || 24);

const source = new RadioBrowserSource({ dataDir: DATA_DIR, ttlHours: TTL });

const resolveStream = (id) => source.resolveStream(id);

await spotify.initSpotifySessions(DATA_DIR);

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/* ---------- Konfiguration ---------- */
app.get('/api/config', (req, res) => {
  res.json({
    version: '1.0.0',
    source: 'radiobrowser',
    spotify: spotify.spotifyEnabled(),
    fingerprint: fingerprintStatus(),
    spotifyRedirectUri: spotify.redirectUri(),
  });
});

/* ---------- Senderdaten ---------- */
app.get('/api/places', wrap(async (req, res) => {
  const data = await source.getPlaces();
  res.set('Cache-Control', data.demo ? 'no-cache' : 'public, max-age=3600');
  res.json(data);
}));

app.get('/api/place/:id', wrap(async (req, res) => {
  const data = await source.getPlace(req.params.id);
  if (!data) return res.status(404).json({ error: 'Ort nicht gefunden' });
  res.json(data);
}));

app.get('/api/station/:id', wrap(async (req, res) => {
  const st = await source.getStation(req.params.id);
  if (!st) return res.status(404).json({ error: 'Sender nicht gefunden' });
  res.json(st);
}));

app.get('/api/search', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (q.length < 2) return res.json({ stations: [], places: [], countries: [] });
  res.json(await source.search(q));
}));

app.get('/api/random', wrap(async (req, res) => {
  const st = await source.random();
  if (!st) return res.status(404).json({ error: 'Kein Sender gefunden' });
  res.json(st);
}));

app.post('/api/click/:id', (req, res) => {
  source.click(req.params.id);
  res.json({ ok: true });
});

/* ---------- Stream-Proxy (Fallback, wenn der Browser den Stream nicht direkt abspielt) ---------- */
app.get('/api/stream/:id', wrap(async (req, res) => {
  const info = await resolveStream(req.params.id);
  if (!info?.url) return res.status(404).end();
  let upstream;
  try {
    upstream = await openStream(info.url);
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }
  const { res: up, req: upReq } = upstream;
  const ct = up.headers['content-type'] || 'audio/mpeg';
  res.writeHead(200, {
    'Content-Type': ct.includes('text/') ? 'audio/mpeg' : ct,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  up.pipe(res);
  const close = () => upReq.destroy();
  req.on('close', close);
  up.on('error', () => res.end());
}));

/* ---------- Now Playing (Server-Sent Events) ---------- */
app.get('/api/nowplaying/:id', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 5000\n\n');
  const send = (ev) => res.write(`data: ${JSON.stringify(ev)}\n\n`);
  const opts = {
    fingerprint: req.query.fp !== '0',
    interval: Number(req.query.interval) || 45,
  };
  const unsubscribe = subscribe(req.params.id, resolveStream, opts, send);
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => {
    clearInterval(ping);
    unsubscribe();
  });
});

app.get('/api/debug/watchers', (req, res) => res.json(activeWatchers()));

/* ---------- Song-Infos / Links ---------- */
app.get('/api/track', wrap(async (req, res) => {
  const artist = String(req.query.artist || '').slice(0, 200);
  const title = String(req.query.title || '').slice(0, 200);
  if (!title) return res.status(400).json({ error: 'title fehlt' });
  res.json(await enrichTrack({ artist, title }));
}));

/* ---------- Spotify-Login (optional, PKCE) ---------- */
const sidOf = (req) => String(req.get('X-Session') || req.query.sid || '').slice(0, 100);

app.get('/api/spotify/login', (req, res) => {
  if (!process.env.SPOTIFY_CLIENT_ID) return res.status(400).send('SPOTIFY_CLIENT_ID fehlt in der .env');
  const sid = sidOf(req);
  if (!sid) return res.status(400).send('sid fehlt');
  // Spotify erlaubt als Redirect nur die Loopback-IP → Login-Fenster auf 127.0.0.1 umleiten
  const redirectHost = new URL(spotify.redirectUri()).host;
  if (req.get('host') !== redirectHost) {
    return res.redirect(`${new URL(spotify.redirectUri()).origin}/api/spotify/login?sid=${encodeURIComponent(sid)}`);
  }
  res.redirect(spotify.loginUrl(sid));
});

app.get('/api/spotify/callback', wrap(async (req, res) => {
  let ok = true, msg = 'Mit Spotify verbunden. Dieses Fenster kann geschlossen werden.';
  if (req.query.error) (ok = false), (msg = `Spotify-Login abgebrochen: ${req.query.error}`);
  else {
    try {
      await spotify.handleCallback(String(req.query.code), String(req.query.state));
    } catch (e) {
      ok = false;
      msg = e.message;
    }
  }
  const safe = msg.replace(/[<>&"]/g, '');
  res.send(`<!doctype html><meta charset="utf-8"><title>Spotify</title>
<body style="background:#0b0f0d;color:#e8f5ec;font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0">
<div style="text-align:center"><p style="font-size:18px">${safe}</p></div>
<script>try{window.opener&&window.opener.postMessage({type:'spotify-auth',ok:${ok}},'*')}catch(e){}; ${ok ? 'setTimeout(()=>window.close(),1200)' : ''}</script>`);
}));

app.get('/api/spotify/me', wrap(async (req, res) => {
  try {
    const me = await spotify.userApi(sidOf(req), 'GET', '/me');
    res.json({ loggedIn: true, name: me.display_name || me.id, id: me.id });
  } catch (e) {
    res.json({ loggedIn: false, error: e.status === 401 ? undefined : e.message });
  }
}));

app.get('/api/spotify/playlists', wrap(async (req, res) => {
  const me = await spotify.userApi(sidOf(req), 'GET', '/me');
  const j = await spotify.userApi(sidOf(req), 'GET', '/me/playlists?limit=50');
  res.json((j.items || []).filter((p) => p && (p.owner?.id === me.id || p.collaborative)).map((p) => ({ id: p.id, name: p.name })));
}));

app.post('/api/spotify/add', wrap(async (req, res) => {
  const { playlistId, trackId } = req.body || {};
  if (!trackId) return res.status(400).json({ error: 'trackId fehlt' });
  if (playlistId === 'liked') await spotify.saveToLiked(sidOf(req), trackId);
  else await spotify.addToPlaylist(sidOf(req), playlistId, trackId);
  res.json({ ok: true });
}));

app.post('/api/spotify/logout', (req, res) => {
  spotify.logout(sidOf(req));
  res.json({ ok: true });
});

/* ---------- Statische Dateien ---------- */
const nm = (p) => path.join(ROOT, 'node_modules', p);
app.use('/vendor/globe.gl', express.static(nm('globe.gl/dist'), { maxAge: '7d' }));
app.use('/vendor/hls.js', express.static(nm('hls.js/dist'), { maxAge: '7d' }));
app.use('/textures', express.static(nm('three-globe/example/img'), { maxAge: '30d' }));
app.use(express.static(PUBLIC_DIR, { index: false, maxAge: 0 }));

// SPA-Routen (/visit/…, /listen/… usw.) liefern index.html
const indexHtml = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
app.get(/^\/(?!api\/).*/, (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.type('html').send(indexHtml);
});

/* ---------- Fehlerbehandlung ---------- */
app.use('/api', (req, res) => res.status(404).json({ error: 'Unbekannter API-Pfad' }));
app.use((err, req, res, _next) => {
  log.error(req.method, req.path, err.message);
  if (res.headersSent) return res.end();
  res.status(err.status && err.status < 600 ? err.status : 500).json({ error: err.message || 'Serverfehler' });
});

app.listen(PORT, HOST === 'localhost' ? undefined : HOST, () => {
  const fp = fingerprintStatus().provider;
  const sp = spotify.spotifyEnabled();
  log.info(`läuft auf http://localhost:${PORT}`);
  log.info(`Datenquelle: Radio-Browser | Fingerprinting: ${fp || 'aus (kein Schlüssel)'} | Spotify-Suche: ${sp.search ? 'an' : 'aus → Suchlink-Fallback'}`);
  // Senderliste schon beim Start vorladen
  source.ensure().catch((e) => log.warn(e.message));
});
