// Spotify: Song öffnen (App/Browser), optionaler Login und "Zu Playlist hinzufügen"
import { settings, session } from './store.js';
import { toast, toastAction } from './util.js';
import { t } from './i18n.js';

const isPhone = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const APP_OK_KEY = 'globeradio:spotifyAppOk';

/**
 * Öffnet den Song in der Spotify-App (Windows/macOS/Linux-Desktop-App) über das
 * spotify:-Protokoll. Ohne Track-ID wird die Suche in der App geöffnet (spotify:search:…).
 * Reagiert keine App, erscheint ein Hinweis mit "Im Browser öffnen" – so öffnet sich
 * nie ungewollt zusätzlich ein Browser-Tab.
 */
export function openInSpotify(track) {
  const q = `${track.artist || ''} ${track.title || ''}`.trim();
  const web = track.spotify?.url || track.links?.spotifySearch || `https://open.spotify.com/search/${encodeURIComponent(q)}`;
  const uri = track.spotify?.uri || `spotify:search:${encodeURIComponent(q)}`;
  const mode = settings.get('spotifyOpen');

  // Handy: open.spotify.com-Links öffnen die installierte App automatisch (Universal/App Links)
  if (mode === 'web' || (mode === 'auto' && isPhone())) {
    window.open(web, '_blank', 'noopener');
    return;
  }

  // App erkannt, wenn das Fenster kurz darauf den Fokus verliert (Spotify kommt nach vorne)
  let left = false;
  const onLeave = () => {
    left = true;
    try {
      localStorage.setItem(APP_OK_KEY, '1');
    } catch { /* egal */ }
  };
  window.addEventListener('blur', onLeave, { once: true });
  document.addEventListener('visibilitychange', onLeave, { once: true });

  // Chrome/Edge reichen spotify:-Links nur bei Navigation des Hauptfensters an Windows weiter;
  // die Seite bleibt dabei offen und das Radio läuft weiter. Firefox würde ohne installierte App
  // eine Fehlerseite zeigen – dort deshalb ein unsichtbares iframe.
  if (/firefox/i.test(navigator.userAgent)) {
    const f = document.createElement('iframe');
    f.style.display = 'none';
    f.src = uri;
    document.body.appendChild(f);
    setTimeout(() => f.remove(), 4000);
  } else {
    window.location.href = uri;
  }

  if (mode === 'app') return;
  const appKnown = (() => {
    try {
      return localStorage.getItem(APP_OK_KEY) === '1';
    } catch {
      return false;
    }
  })();
  setTimeout(() => {
    window.removeEventListener('blur', onLeave);
    document.removeEventListener('visibilitychange', onLeave);
    if (left || appKnown) return;
    // Evtl. wartet noch die Browser-Abfrage "Spotify öffnen?" – daher nichts automatisch öffnen
    toastAction(t('spotifyAppMissing'), t('openInBrowser'), () => window.open(web, '_blank', 'noopener'));
  }, 2500);
}

/* ---------- Login (PKCE über das Backend) ---------- */
const headers = () => ({ 'X-Session': session.sid, 'Content-Type': 'application/json' });

export async function spotifyMe() {
  try {
    const r = await fetch('/api/spotify/me', { headers: headers() });
    return await r.json();
  } catch {
    return { loggedIn: false };
  }
}

export function spotifyLogin() {
  return new Promise((resolve) => {
    const w = window.open(`/api/spotify/login?sid=${encodeURIComponent(session.sid)}`, 'spotify-login', 'width=480,height=720');
    const onMsg = (e) => {
      if (e.data?.type !== 'spotify-auth') return;
      window.removeEventListener('message', onMsg);
      clearInterval(poll);
      resolve(!!e.data.ok);
    };
    window.addEventListener('message', onMsg);
    const poll = setInterval(async () => {
      if (w && !w.closed) return;
      clearInterval(poll);
      window.removeEventListener('message', onMsg);
      resolve((await spotifyMe()).loggedIn);
    }, 1000);
  });
}

export async function spotifyLogout() {
  await fetch('/api/spotify/logout', { method: 'POST', headers: headers() });
}

export async function spotifyPlaylists() {
  const r = await fetch('/api/spotify/playlists', { headers: headers() });
  if (!r.ok) throw new Error((await r.json()).error || r.status);
  return r.json();
}

export async function addTrack(playlistId, trackId, name) {
  const r = await fetch('/api/spotify/add', { method: 'POST', headers: headers(), body: JSON.stringify({ playlistId, trackId }) });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    toast(j.error || 'Spotify-Fehler');
    return false;
  }
  toast(t('addedTo', { name }));
  return true;
}
