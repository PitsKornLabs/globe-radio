// Zugriff auf den lokalen Backend-Proxy
import { settings } from './store.js';

async function get(path, { params = {}, withSource = true } = {}) {
  const u = new URL(path, location.origin);
  if (withSource) u.searchParams.set('source', settings.get('source'));
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const res = await fetch(u);
  if (!res.ok) {
    let msg = `${res.status}`;
    try {
      msg = (await res.json()).error || msg;
    } catch { /* ignore */ }
    const e = new Error(msg);
    e.status = res.status;
    throw e;
  }
  return res.json();
}

const placeCache = new Map();

export const api = {
  config: () => get('/api/config', { withSource: false }),
  places: () => get('/api/places'),
  async place(id) {
    const key = settings.get('source') + ':' + id;
    if (placeCache.has(key)) return placeCache.get(key);
    const p = get(`/api/place/${encodeURIComponent(id)}`);
    placeCache.set(key, p);
    p.catch(() => placeCache.delete(key));
    return p;
  },
  station: (id) => get(`/api/station/${encodeURIComponent(id)}`, { withSource: false }),
  search: (q) => get('/api/search', { params: { q } }),
  random: () => get('/api/random'),
  track: (artist, title) => get('/api/track', { params: { artist, title }, withSource: false }),
  click: (id) => fetch(`/api/click/${encodeURIComponent(id)}`, { method: 'POST' }).catch(() => {}),
  streamProxyUrl: (id) => `/api/stream/${encodeURIComponent(id)}`,
  clearCache: () => placeCache.clear(),
};
