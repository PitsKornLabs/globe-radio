/**
 * Reichert einen erkannten Song mit Cover, Spotify-Track und Links zu anderen Diensten an.
 */
import { searchTrack } from './spotify.js';
import { fetchJSON } from './util.js';

const cache = new Map();

async function itunes(artist, title) {
  try {
    const term = encodeURIComponent(`${artist} ${title}`.trim());
    const j = await fetchJSON(`https://itunes.apple.com/search?term=${term}&entity=song&limit=1`, { timeout: 6000 });
    const r = j.results?.[0];
    if (!r) return null;
    return { cover: (r.artworkUrl100 || '').replace('100x100', '300x300'), url: r.trackViewUrl || '', artist: r.artistName || '', name: r.trackName || '' };
  } catch {
    return null;
  }
}

export async function enrichTrack({ artist = '', title = '', cover = '', spotifyId = '', appleMusicUrl = '' }) {
  const key = `${artist}|${title}`.toLowerCase();
  if (cache.has(key)) return cache.get(key);
  const q = `${artist} ${title}`.trim();
  const enc = encodeURIComponent(q);
  const [sp, it] = await Promise.all([
    spotifyId ? null : searchTrack(artist, title),
    cover && appleMusicUrl ? null : itunes(artist, title),
  ]);
  const id = spotifyId || sp?.id || '';

  // Reihenfolge prüfen: Manche Sender senden "Titel - Interpret" statt "Interpret - Titel".
  // Passt der Treffer genau vertauscht, wird korrigiert.
  let swapped = false;
  const ref = sp ? { artist: sp.artist, name: sp.name } : it?.artist ? it : null;
  if (artist && ref && !similar(ref.artist, artist) && similar(ref.artist, title) && similar(ref.name, artist)) swapped = true;

  const out = {
    ...(swapped ? { artist: title, title: artist, swapped: true } : {}),
    cover: cover || sp?.cover || it?.cover || '',
    spotify: id ? { id, uri: `spotify:track:${id}`, url: `https://open.spotify.com/track/${id}` } : null,
    links: {
      spotifySearch: `https://open.spotify.com/search/${enc}`,
      youtubeMusic: `https://music.youtube.com/search?q=${enc}`,
      appleMusic: appleMusicUrl || it?.url || `https://music.apple.com/search?term=${enc}`,
      lyrics: `https://genius.com/search?q=${enc}`,
    },
  };
  cache.set(key, out);
  if (cache.size > 1000) cache.delete(cache.keys().next().value);
  return out;
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\([^)]*\)|\[[^\]]*\]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
function similar(a, b) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x);
}
