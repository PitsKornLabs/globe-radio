/**
 * Audio-Fingerprinting über AudD (audd.io) oder ACRCloud.
 * Bekommt einen ca. 10-sekündigen Audio-Ausschnitt (rohe MP3/AAC-Bytes aus dem Stream).
 */
import crypto from 'node:crypto';
import { log } from './util.js';

let lastCall = 0;
let blockedUntil = 0;

export function fingerprintProvider() {
  if (process.env.AUDD_API_TOKEN) return 'audd';
  if (process.env.ACR_HOST && process.env.ACR_ACCESS_KEY && process.env.ACR_ACCESS_SECRET) return 'acrcloud';
  return null;
}

export function fingerprintStatus() {
  return { provider: fingerprintProvider(), blockedUntil: blockedUntil > Date.now() ? blockedUntil : 0 };
}

/**
 * @returns {Promise<null | {artist,title,album,cover,spotifyId,provider} | {error:string}>}
 */
export async function identify(buffer, mime = 'audio/mpeg') {
  const provider = fingerprintProvider();
  if (!provider || !buffer?.length) return null;
  if (Date.now() < blockedUntil) return { error: 'limit' };
  const minGap = Math.max(5, Number(process.env.FINGERPRINT_MIN_GAP_SECONDS || 10)) * 1000;
  if (Date.now() - lastCall < minGap) return null; // globale Drossel für alle Sender zusammen
  lastCall = Date.now();
  try {
    return provider === 'audd' ? await audd(buffer, mime) : await acr(buffer, mime);
  } catch (e) {
    log.warn(`Fingerprint (${provider}) fehlgeschlagen:`, e.message);
    return { error: e.message };
  }
}

async function audd(buffer, mime) {
  const form = new FormData();
  form.append('api_token', process.env.AUDD_API_TOKEN);
  form.append('return', 'spotify,apple_music');
  form.append('file', new Blob([buffer], { type: mime }), 'sample' + extFor(mime));
  const res = await fetch('https://api.audd.io/', { method: 'POST', body: form, signal: AbortSignal.timeout(30000) });
  const json = await res.json();
  if (json.status === 'error') {
    const code = json.error?.error_code;
    // 901/902 = Kontingent erschöpft, 900 = ungültiger Token
    if ([900, 901, 902].includes(code)) {
      blockedUntil = Date.now() + (code === 900 ? 24 : 1) * 3600 * 1000;
      log.warn('AudD:', json.error?.error_message, '→ Fingerprinting pausiert');
      return { error: 'limit' };
    }
    throw new Error(json.error?.error_message || 'AudD-Fehler');
  }
  const r = json.result;
  if (!r) return null;
  return {
    provider: 'audd',
    artist: r.artist || '',
    title: r.title || '',
    album: r.album || '',
    cover: r.spotify?.album?.images?.[0]?.url || r.apple_music?.artwork?.url?.replace('{w}x{h}', '300x300') || '',
    spotifyId: r.spotify?.id || '',
    appleMusicUrl: r.apple_music?.url || '',
  };
}

async function acr(buffer, mime) {
  const host = process.env.ACR_HOST.replace(/^https?:\/\//, '');
  const key = process.env.ACR_ACCESS_KEY;
  const secret = process.env.ACR_ACCESS_SECRET;
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const stringToSign = ['POST', '/v1/identify', key, 'audio', '1', timestamp].join('\n');
  const signature = crypto.createHmac('sha1', secret).update(stringToSign).digest('base64');
  const form = new FormData();
  form.append('access_key', key);
  form.append('data_type', 'audio');
  form.append('signature_version', '1');
  form.append('signature', signature);
  form.append('timestamp', timestamp);
  form.append('sample_bytes', String(buffer.length));
  form.append('sample', new Blob([buffer], { type: mime }), 'sample' + extFor(mime));
  const res = await fetch(`https://${host}/v1/identify`, { method: 'POST', body: form, signal: AbortSignal.timeout(30000) });
  const json = await res.json();
  const code = json.status?.code;
  if (code === 1001) return null; // kein Treffer
  if (code === 3003 || code === 3015 || code === 3001 || code === 3014) {
    blockedUntil = Date.now() + 3600 * 1000;
    log.warn('ACRCloud:', json.status?.msg, '→ Fingerprinting für 1 h pausiert');
    return { error: 'limit' };
  }
  if (code !== 0) throw new Error(json.status?.msg || `ACRCloud-Code ${code}`);
  const m = json.metadata?.music?.[0];
  if (!m) return null;
  return {
    provider: 'acrcloud',
    artist: (m.artists || []).map((a) => a.name).join(', '),
    title: m.title || '',
    album: m.album?.name || '',
    cover: '',
    spotifyId: m.external_metadata?.spotify?.track?.id || '',
  };
}

function extFor(mime) {
  if (/aac|mp4|m4a/i.test(mime)) return '.aac';
  if (/ogg|opus/i.test(mime)) return '.ogg';
  if (/mp2t/i.test(mime)) return '.ts';
  return '.mp3';
}
