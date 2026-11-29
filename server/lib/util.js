import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs/promises';
import path from 'node:path';

export const UA = 'GlobeRadio/1.0 (+local app)';
export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

export function slugify(str = '') {
  return String(str)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'x';
}

export function normalize(str = '') {
  return String(str).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

/** Kurze, stabile ID (FNV-1a, base36) */
export function hashId(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36).padStart(7, '0');
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function fetchJSON(url, { timeout = 15000, headers = {}, method = 'GET', body } = {}) {
  const res = await fetch(url, {
    method,
    body,
    headers: { 'User-Agent': UA, Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(timeout),
    redirect: 'follow',
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new HttpError(res.status, `${res.status} ${res.statusText} @ ${url} ${text.slice(0, 200)}`);
  }
  return res.json();
}

export async function fetchText(url, { timeout = 10000, headers = {}, maxBytes = 512 * 1024 } = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, ...headers },
    signal: AbortSignal.timeout(timeout),
    redirect: 'follow',
  });
  if (!res.ok) throw new HttpError(res.status, `${res.status} @ ${url}`);
  const buf = await readLimited(res, maxBytes);
  return { text: buf.toString('utf8'), url: res.url, contentType: res.headers.get('content-type') || '' };
}

export async function fetchBuffer(url, { timeout = 15000, headers = {}, maxBytes = 4 * 1024 * 1024 } = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, ...headers },
    signal: AbortSignal.timeout(timeout),
    redirect: 'follow',
  });
  if (!res.ok) throw new HttpError(res.status, `${res.status} @ ${url}`);
  return readLimited(res, maxBytes);
}

async function readLimited(res, maxBytes) {
  const chunks = [];
  let size = 0;
  const reader = res.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    size += value.length;
    if (size >= maxBytes) {
      reader.cancel().catch(() => {});
      break;
    }
  }
  return Buffer.concat(chunks);
}

/**
 * Öffnet einen (Radio-)Stream mit dem node:http-Client. Folgt Weiterleitungen und
 * akzeptiert auch alte Shoutcast-Antworten ("ICY 200 OK").
 */
export function openStream(url, { headers = {}, maxRedirects = 6, timeout = 12000 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      return reject(new Error('Ungültige Stream-URL'));
    }
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(
      u,
      {
        method: 'GET',
        insecureHTTPParser: true,
        headers: { 'User-Agent': BROWSER_UA, Accept: '*/*', ...headers },
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (maxRedirects <= 0) return reject(new Error('Zu viele Weiterleitungen'));
          const next = new URL(res.headers.location, u).toString();
          return openStream(next, { headers, maxRedirects: maxRedirects - 1, timeout }).then(resolve, reject);
        }
        if (status >= 400) {
          res.resume();
          return reject(new HttpError(status, `Stream antwortet mit ${status}`));
        }
        clearTimeout(timer);
        resolve({ res, req, url: u.toString() });
      }
    );
    const timer = setTimeout(() => {
      req.destroy(new Error('Zeitüberschreitung beim Verbinden'));
    }, timeout);
    req.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    req.end();
  });
}

export async function readJsonFile(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

export async function writeJsonFile(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(data));
  await fs.rename(tmp, file);
}

export function seededShuffle(arr, seed) {
  const a = arr.slice();
  let s = seed >>> 0 || 1;
  const rnd = () => ((s = Math.imul(s ^ (s >>> 15), 2246822519) ^ Math.imul(s ^ (s >>> 13), 3266489917)), (s >>> 0) / 4294967296);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export const log = {
  info: (...a) => console.log('[globe-radio]', ...a),
  warn: (...a) => console.warn('[globe-radio] ⚠', ...a),
  error: (...a) => console.error('[globe-radio] ✖', ...a),
};
