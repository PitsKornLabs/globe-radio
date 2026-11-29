/**
 * Spotify Web API
 *  - Client-Credentials-Flow für die Track-Suche (nur Client-ID + Secret nötig)
 *  - Optional: Benutzer-Login (Authorization Code mit PKCE) für "Zu Playlist hinzufügen"
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { readJsonFile, writeJsonFile, log } from './util.js';

const ACCOUNTS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';
const SCOPES = 'playlist-read-private playlist-read-collaborative playlist-modify-private playlist-modify-public user-library-modify';

const hasCreds = () => !!(process.env.SPOTIFY_CLIENT_ID && process.env.SPOTIFY_CLIENT_SECRET);
export const spotifyEnabled = () => ({ search: hasCreds(), oauth: !!process.env.SPOTIFY_CLIENT_ID });

/* ---------- Client-Credentials ---------- */
let appToken = null;
let appTokenExp = 0;
let blockedUntil = 0;

async function getAppToken() {
  if (appToken && Date.now() < appTokenExp - 60000) return appToken;
  const auth = Buffer.from(`${process.env.SPOTIFY_CLIENT_ID}:${process.env.SPOTIFY_CLIENT_SECRET}`).toString('base64');
  const res = await fetch(`${ACCOUNTS}/api/token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Spotify-Token: ${res.status} ${await res.text()}`);
  const j = await res.json();
  appToken = j.access_token;
  appTokenExp = Date.now() + j.expires_in * 1000;
  return appToken;
}

const searchCache = new Map();

/** Sucht einen Track; liefert {id, uri, url, name, artist, cover} oder null */
export async function searchTrack(artist, title) {
  if (!hasCreds() || !title) return null;
  if (Date.now() < blockedUntil) return null;
  const key = `${artist}|${title}`.toLowerCase();
  if (searchCache.has(key)) return searchCache.get(key);
  const cleanTitle = title.replace(/\s*[([](feat|ft|with|radio|edit|remaster|live)[^)\]]*[)\]]/gi, '').trim();
  const queries = [
    artist ? `track:${cleanTitle} artist:${artist}` : `track:${cleanTitle}`,
    `${artist} ${cleanTitle}`.trim(),
  ];
  let result = null;
  try {
    const token = await getAppToken();
    for (const q of queries) {
      const res = await fetch(`${API}/search?type=track&limit=1&q=${encodeURIComponent(q)}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10000),
      });
      if (res.status === 429) {
        const wait = Number(res.headers.get('retry-after') || 30);
        blockedUntil = Date.now() + wait * 1000;
        log.warn(`Spotify-Rate-Limit, pausiere ${wait}s`);
        return null;
      }
      if (!res.ok) throw new Error(`Spotify-Suche: ${res.status}`);
      const j = await res.json();
      const t = j.tracks?.items?.[0];
      if (t) {
        result = trackInfo(t);
        break;
      }
    }
  } catch (e) {
    log.warn(e.message);
    return null; // nicht cachen → später erneut versuchen
  }
  searchCache.set(key, result);
  if (searchCache.size > 2000) searchCache.delete(searchCache.keys().next().value);
  return result;
}

const trackInfo = (t) => ({
  id: t.id,
  uri: `spotify:track:${t.id}`,
  url: `https://open.spotify.com/track/${t.id}`,
  name: t.name,
  artist: (t.artists || []).map((a) => a.name).join(', '),
  album: t.album?.name || '',
  cover: t.album?.images?.[1]?.url || t.album?.images?.[0]?.url || '',
});

/* ---------- Benutzer-Login (PKCE) ---------- */
let sessionsFile = null;
let sessions = {}; // sid -> {access_token, refresh_token, expires_at}
const pending = new Map(); // state -> {sid, verifier, t}

export async function initSpotifySessions(dataDir) {
  sessionsFile = path.join(dataDir, 'cache', 'spotify-sessions.json');
  sessions = (await readJsonFile(sessionsFile)) || {};
}
const saveSessions = () => sessionsFile && writeJsonFile(sessionsFile, sessions).catch(() => {});

export function redirectUri() {
  return process.env.SPOTIFY_REDIRECT_URI || `http://127.0.0.1:${process.env.PORT || 4567}/api/spotify/callback`;
}

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export function loginUrl(sid) {
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const state = b64url(crypto.randomBytes(16));
  pending.set(state, { sid, verifier, t: Date.now() });
  for (const [k, v] of pending) if (Date.now() - v.t > 15 * 60000) pending.delete(k);
  const p = new URLSearchParams({
    client_id: process.env.SPOTIFY_CLIENT_ID,
    response_type: 'code',
    redirect_uri: redirectUri(),
    code_challenge_method: 'S256',
    code_challenge: challenge,
    scope: SCOPES,
    state,
  });
  return `${ACCOUNTS}/authorize?${p}`;
}

export async function handleCallback(code, state) {
  const p = pending.get(state);
  if (!p) throw new Error('Ungültiger oder abgelaufener Login-Vorgang');
  pending.delete(state);
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri(),
    client_id: process.env.SPOTIFY_CLIENT_ID,
    code_verifier: p.verifier,
  });
  const res = await fetch(`${ACCOUNTS}/api/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) throw new Error(`Token-Tausch fehlgeschlagen: ${res.status} ${await res.text()}`);
  const j = await res.json();
  sessions[p.sid] = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + j.expires_in * 1000 };
  saveSessions();
}

async function userToken(sid) {
  const s = sessions[sid];
  if (!s) return null;
  if (Date.now() < s.expires_at - 60000) return s.access_token;
  const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: s.refresh_token, client_id: process.env.SPOTIFY_CLIENT_ID });
  const res = await fetch(`${ACCOUNTS}/api/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  if (!res.ok) {
    delete sessions[sid];
    saveSessions();
    return null;
  }
  const j = await res.json();
  s.access_token = j.access_token;
  if (j.refresh_token) s.refresh_token = j.refresh_token;
  s.expires_at = Date.now() + j.expires_in * 1000;
  saveSessions();
  return s.access_token;
}

export function logout(sid) {
  delete sessions[sid];
  saveSessions();
}

export async function userApi(sid, method, p, body) {
  const token = await userToken(sid);
  if (!token) {
    const e = new Error('Nicht bei Spotify angemeldet');
    e.status = 401;
    throw e;
  }
  const res = await fetch(API + p, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 204) return {};
  const text = await res.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch { /* ignore */ }
  if (!res.ok) {
    const e = new Error(json.error?.message || `Spotify ${res.status}`);
    e.status = res.status;
    throw e;
  }
  return json;
}

export async function addToPlaylist(sid, playlistId, trackId) {
  const uris = [`spotify:track:${trackId}`];
  try {
    return await userApi(sid, 'POST', `/playlists/${playlistId}/items`, { uris });
  } catch (e) {
    if (e.status !== 404) throw e;
    return userApi(sid, 'POST', `/playlists/${playlistId}/tracks`, { uris }); // ältere API-Variante
  }
}

export async function saveToLiked(sid, trackId) {
  try {
    return await userApi(sid, 'PUT', `/me/tracks?ids=${trackId}`);
  } catch (e) {
    if (e.status !== 404 && e.status !== 410) throw e;
    return userApi(sid, 'PUT', `/me/library?uris=${encodeURIComponent('spotify:track:' + trackId)}`);
  }
}
