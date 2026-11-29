// Selbsttest ohne Internet: prüft Titel-Parser, ICY-Metadaten und HLS/ID3 mit lokalen Fake-Streams.
// Aufruf: npm test
import http from 'node:http';
import assert from 'node:assert/strict';
import { parseStreamTitle, parseIcyBlock, parseIcyFields, titleFromIcyJson, findId3, parseExtinf, parsePlaylist } from '../server/lib/metadata.js';
import { subscribe } from '../server/lib/nowplaying.js';

let ok = 0;
const test = async (name, fn) => {
  try {
    await fn();
    ok++;
    console.log('  ✔', name);
  } catch (e) {
    console.error('  ✖', name, '\n   ', e.message);
    process.exitCode = 1;
  }
};

console.log('Globe Radio – Selbsttest');

await test('Titel zerlegen & filtern', () => {
  assert.deepEqual(parseStreamTitle('Daft Punk - Get Lucky', 'X'), { artist: 'Daft Punk', title: 'Get Lucky', raw: 'Daft Punk - Get Lucky' });
  assert.equal(parseStreamTitle('Werbung', 'X'), null);
  assert.equal(parseStreamTitle('SWR3 - Nachrichten', 'SWR3'), null);
  assert.equal(parseStreamTitle('1LIVE', '1LIVE'), null);
  assert.equal(parseStreamTitle('www.example.fm', ''), null);
  assert.equal(parseStreamTitle('Bobby Helms - Jingle Bell Rock', 'X').title, 'Jingle Bell Rock');
});

await test('ICY-Block lesen', () => {
  assert.equal(parseIcyBlock(Buffer.from("StreamTitle='Guns N' Roses - Don't Cry';StreamUrl='';\0\0")), "Guns N' Roses - Don't Cry");
});

await test('ICY mit Zusatzfeld json= (z. B. SWR3)', () => {
  assert.equal(parseIcyBlock(Buffer.from("StreamTitle='Mercy - Jack Dean';json='{}';\0\0")), 'Mercy - Jack Dean');
  const f = parseIcyFields(Buffer.from(`StreamTitle='';json='{"song":{"title":"Mercy","artist":"Jack Dean"}}';`));
  assert.deepEqual(titleFromIcyJson(f.json), { artist: 'Jack Dean', title: 'Mercy' });
  assert.equal(parseStreamTitle("Mercy - Jack Dean';json='{}", 'SWR3').title, 'Jack Dean');
});

await test('ID3 / EXTINF / Playlists', () => {
  const id3 = makeId3('Artist X', 'Song Y');
  const r = findId3(Buffer.concat([Buffer.alloc(50), id3, Buffer.alloc(100)]));
  assert.equal(r.artist, 'Artist X');
  assert.equal(r.title, 'Song Y');
  assert.deepEqual(parseExtinf('#EXTINF:10,title="T",artist="A"'), { title: 'T', artist: 'A' });
  assert.equal(parsePlaylist('[playlist]\nFile1=http://a.b/stream\n', 'http://x/'), 'http://a.b/stream');
  assert.equal(parsePlaylist('#EXTM3U\n#EXTINF:-1,x\nhttp://c.d/live\n', 'http://x/'), 'http://c.d/live');
});

// Fake-Icecast-Server mit Metadaten alle 1000 Bytes
const METAINT = 1000;
const server = http.createServer((req, res) => {
  if (req.url === '/hls.m3u8') {
    res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
    return res.end('#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nseg1.aac\n');
  }
  if (req.url === '/seg1.aac') {
    res.writeHead(200, { 'Content-Type': 'audio/aac' });
    return res.end(Buffer.concat([makeId3('HLS Artist', 'HLS Song'), Buffer.alloc(2000)]));
  }
  const wantsMeta = req.headers['icy-metadata'] === '1';
  res.writeHead(200, { 'Content-Type': 'audio/mpeg', ...(wantsMeta ? { 'icy-metaint': String(METAINT) } : {}) });
  const title = "StreamTitle='Test Artist - Test Song';";
  const len = Math.ceil(title.length / 16);
  const meta = Buffer.alloc(len * 16 + 1);
  meta[0] = len;
  meta.write(title, 1);
  let n = 0;
  const iv = setInterval(() => {
    res.write(Buffer.alloc(METAINT, 0xff));
    if (wantsMeta) res.write(n++ === 0 ? meta : Buffer.from([0]));
  }, 50);
  req.on('close', () => clearInterval(iv));
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;

async function expectTrack(id, url, hls, artist) {
  const got = await new Promise((resolve, reject) => {
    const to = setTimeout(() => reject(new Error('kein Track-Event')), 15000);
    const unsub = subscribe(id, async () => ({ url, name: 'Testsender', hls }), { fingerprint: false }, (ev) => {
      if (ev.type === 'track' && ev.track) {
        clearTimeout(to);
        unsub();
        resolve(ev);
      }
    });
  });
  assert.equal(got.track.artist, artist);
  return got;
}

process.env.SPOTIFY_CLIENT_ID = '';
await test('ICY-Stream → Now-Playing-Event', async () => {
  const ev = await expectTrack('test-icy', `http://127.0.0.1:${port}/stream`, false, 'Test Artist');
  assert.equal(ev.source, 'icy');
  assert.ok(ev.track.links.spotifySearch.includes('open.spotify.com/search/'));
});
await test('HLS-Stream mit ID3 → Now-Playing-Event', async () => {
  const ev = await expectTrack('test-hls', `http://127.0.0.1:${port}/hls.m3u8`, true, 'HLS Artist');
  assert.equal(ev.source, 'hls');
});

server.close();
console.log(process.exitCode ? '\nFehler aufgetreten.' : `\nAlle ${ok} Tests bestanden.`);
setTimeout(() => process.exit(process.exitCode || 0), 200);

function makeId3(artist, title) {
  const frame = (id, text) => {
    const body = Buffer.concat([Buffer.from([3]), Buffer.from(text, 'utf8')]);
    const h = Buffer.alloc(10);
    h.write(id, 0, 'latin1');
    h.writeUInt32BE(body.length, 4);
    return Buffer.concat([h, body]);
  };
  const frames = Buffer.concat([frame('TPE1', artist), frame('TIT2', title)]);
  const head = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0]);
  const s = frames.length;
  head[6] = (s >> 21) & 0x7f; head[7] = (s >> 14) & 0x7f; head[8] = (s >> 7) & 0x7f; head[9] = s & 0x7f;
  return Buffer.concat([head, frames]);
}
