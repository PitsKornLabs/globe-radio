/**
 * Hilfsfunktionen zum Auswerten von Stream-Metadaten (ICY-StreamTitle, ID3, HLS-EXTINF).
 */

// Immer verwerfen: Werbung, URLs, leere/zahlenartige Titel
const HARD = [
  /\b(werbung|advert(isement)?s?|commercials?|anzeige|spot\s?block|ad\s?break|adbreak|sponsored)\b/i,
  /https?:\/\/|www\.|\.(com|de|net|fm|org)\b/i,
  /^\s*[-–—_.:|*]*\s*$/,
  /^[0-9\s:./-]+$/,
];
// Verwerfen, wenn eine Hälfte nur daraus besteht ("Radio X - Live", "Jingle")
const SOFT_EXACT =
  /^(jingles?|station\s?id|ident|promo|trailer|news|nachrichten|news update|verkehr|traffic|wetter|weather|live|on air|live on air|unknown|unbekannt|untitled|n\/a|null|undefined|stream|livestream|now playing|sendepause|moderation|music|musik|radio|-+)$/i;
// Verwerfen, wenn kein Interpret erkennbar ist und eines dieser Wörter vorkommt
const SOFT_ANY = /\b(jingles?|station\s?id|promo|news|nachrichten|verkehr|traffic|wetter|weather|live|on air|unknown|unbekannt|untitled|stream|now playing|moderation|show|podcast)\b/i;

const SEPARATORS = [' - ', ' – ', ' — ', ' ~ ', ' | ', ' / ', ' by '];

function clean(s = '') {
  return String(s)
    .replace(/\s+/g, ' ')
    .replace(/^["'\s]+|["'\s]+$/g, '')
    .trim();
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9äöüß]+/g, ' ').trim();

/** Zerlegt "Interpret - Titel" und filtert Werbung/Jingles/Sendernamen. */
export function parseStreamTitle(raw, stationName = '') {
  if (!raw) return null;
  const text = clean(String(raw).replace(/\0/g, '').replace(/';\s*[A-Za-z_][\w-]*=[\s\S]*$/, ''));
  if (text.length < 3) return null;
  if (HARD.some((re) => re.test(text))) return null;
  const ns = norm(stationName);
  const isStation = (part) => {
    const np = norm(part);
    return !!ns && !!np && (np === ns || (np.length > 3 && (ns.includes(np) || np.includes(ns))));
  };
  if (isStation(text)) return null;

  for (const sep of SEPARATORS) {
    const i = text.indexOf(sep);
    if (i <= 0) continue;
    let artist = clean(text.slice(0, i));
    let title = clean(text.slice(i + sep.length));
    if (sep === ' by ') [artist, title] = [title, artist];
    if (!artist || !title) continue;
    if (SOFT_EXACT.test(artist) || SOFT_EXACT.test(title)) return null;
    if (isStation(artist) || isStation(title)) return null;
    return { artist, title, raw: text };
  }
  // Ohne Trennzeichen: nur als Titel verwenden, wenn es plausibel ist
  if (SOFT_EXACT.test(text) || SOFT_ANY.test(text)) return null;
  if (text.split(' ').length >= 2 && text.length <= 80) return { artist: '', title: text, raw: text };
  return null;
}

/**
 * Zerlegt einen ICY-Metadatenblock in alle Felder, z. B.
 *   StreamTitle='Artist - Title';StreamUrl='';json='{"title":"…"}';
 * Ein Wert endet erst bei  ';  gefolgt vom nächsten  key=  oder dem Blockende,
 * damit Apostrophe im Titel ("Don't Cry") und Zusatzfelder (json=…) nicht stören.
 */
export function parseIcyFields(buf) {
  let str = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
  if (Buffer.isBuffer(buf) && str.includes('\uFFFD')) str = buf.toString('latin1');
  str = str.replace(/\0+/g, '').trim();
  const out = {};
  const re = /([A-Za-z_][\w-]*)='([\s\S]*?)';(?=\s*(?:[A-Za-z_][\w-]*=|$))/g;
  let m;
  while ((m = re.exec(str))) out[m[1]] = m[2];
  if (!('StreamTitle' in out)) {
    // sehr kaputte Blöcke: wenigstens bis zum ersten  ';  lesen
    const f = str.match(/StreamTitle='([\s\S]*?)'(?:;|$)/);
    if (f) out.StreamTitle = f[1];
  }
  return out;
}

/** Liest den StreamTitle aus einem ICY-Metadatenblock. */
export function parseIcyBlock(buf) {
  const f = parseIcyFields(buf);
  return 'StreamTitle' in f ? f.StreamTitle : null;
}

/** Manche Sender (z. B. SWR) liefern zusätzlich JSON mit getrennten Feldern. */
export function titleFromIcyJson(json) {
  if (!json) return null;
  let j;
  try {
    j = JSON.parse(json);
  } catch {
    return null;
  }
  const pick = (o, keys) => {
    for (const k of Object.keys(o || {})) if (keys.includes(k.toLowerCase()) && typeof o[k] === 'string' && o[k].trim()) return o[k].trim();
    return '';
  };
  const cands = [j, j?.song, j?.track, j?.now, j?.current, j?.data].filter((x) => x && typeof x === 'object');
  for (const c of cands) {
    const title = pick(c, ['title', 'titel', 'song', 'songtitle', 'track', 'name', 't']);
    const artist = pick(c, ['artist', 'interpret', 'interpreter', 'artistname', 'performer', 'a']);
    if (title) return { artist, title };
  }
  return null;
}

function decodeText(buf, enc) {
  if (!buf.length) return '';
  let s;
  if (enc === 0) s = buf.toString('latin1');
  else if (enc === 3) s = buf.toString('utf8');
  else if (enc === 1) {
    if (buf[0] === 0xfe && buf[1] === 0xff) s = swap16(buf.subarray(2)).toString('utf16le');
    else s = buf.subarray(buf[0] === 0xff ? 2 : 0).toString('utf16le');
  } else if (enc === 2) s = swap16(buf).toString('utf16le');
  else s = buf.toString('utf8');
  return s.replace(/\0+/g, ' ').trim();
}

function swap16(b) {
  const c = Buffer.from(b.subarray(0, b.length - (b.length % 2)));
  c.swap16();
  return c;
}

const syncsafe = (b, o) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];

/** Sucht ID3v2-Tags in einem Puffer (z. B. HLS-Segment) und liefert {artist,title,streamTitle}. */
export function findId3(buf, maxScan = 256 * 1024) {
  const out = {};
  const limit = Math.min(buf.length - 10, maxScan);
  for (let pos = 0; pos < limit; pos++) {
    if (buf[pos] !== 0x49 || buf[pos + 1] !== 0x44 || buf[pos + 2] !== 0x33) continue;
    const ver = buf[pos + 3];
    if (ver < 2 || ver > 4) continue;
    const size = syncsafe(buf, pos + 6);
    if (size <= 0 || size > 1024 * 1024) continue;
    let off = pos + 10;
    const end = Math.min(buf.length, off + size);
    while (off + 10 <= end) {
      const id = buf.toString('latin1', off, off + 4);
      if (!/^[A-Z0-9]{4}$/.test(id)) break;
      const fsize = ver === 4 ? syncsafe(buf, off + 4) : buf.readUInt32BE(off + 4);
      if (fsize <= 0 || off + 10 + fsize > end) break;
      const body = buf.subarray(off + 10, off + 10 + fsize);
      if (id === 'TIT2') out.title = decodeText(body.subarray(1), body[0]);
      else if (id === 'TPE1') out.artist = decodeText(body.subarray(1), body[0]);
      else if (id === 'TXXX') {
        const enc = body[0];
        const rest = body.subarray(1);
        const sepLen = enc === 1 || enc === 2 ? 2 : 1;
        let i = 0;
        while (i < rest.length && !(rest[i] === 0 && (sepLen === 1 || rest[i + 1] === 0))) i += sepLen;
        const desc = decodeText(rest.subarray(0, i), enc);
        const val = decodeText(rest.subarray(i + sepLen), enc);
        if (/streamtitle|title/i.test(desc) && val) out.streamTitle = val;
      }
      off += 10 + fsize;
    }
    if (out.title || out.streamTitle) break;
    pos += 9;
  }
  return out.title || out.artist || out.streamTitle ? out : null;
}

/** Liest Titel aus HLS-#EXTINF-Zeilen, z. B. #EXTINF:10,title="X",artist="Y" */
export function parseExtinf(line) {
  const t = line.match(/title="([^"]*)"/i);
  const a = line.match(/artist="([^"]*)"/i);
  if (t || a) return { title: t?.[1] || '', artist: a?.[1] || '' };
  const plain = line.split(',').slice(1).join(',').trim();
  return plain ? { streamTitle: plain } : null;
}

/** Erste Stream-URL aus einer .pls/.m3u-Playlist */
export function parsePlaylist(text, baseUrl) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const l of lines) {
    const m = l.match(/^File\d+=(.+)$/i);
    if (m) return new URL(m[1].trim(), baseUrl).toString();
  }
  for (const l of lines) {
    if (!l.startsWith('#') && /^(https?:\/\/|[\w./-]+)/i.test(l)) {
      try {
        return new URL(l, baseUrl).toString();
      } catch { /* weiter */ }
    }
  }
  return null;
}
