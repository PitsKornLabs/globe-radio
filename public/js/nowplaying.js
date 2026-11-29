// Client für "Now Playing" (Server-Sent Events vom Backend)
import { settings } from './store.js';
import { emit } from './util.js';

let es = null;
let currentId = null;

export function watchStation(id) {
  stopWatching();
  if (!id) return;
  currentId = id;
  const params = new URLSearchParams({
    fp: settings.get('recognition') ? '1' : '0',
    interval: String(settings.get('recognitionInterval')),
  });
  es = new EventSource(`/api/nowplaying/${encodeURIComponent(id)}?${params}`);
  es.onmessage = (e) => {
    try {
      const ev = JSON.parse(e.data);
      emit('np', { ...ev, stationId: id });
    } catch { /* ignore */ }
  };
  es.onerror = () => {
    // EventSource verbindet sich selbst neu
  };
}

export function stopWatching() {
  if (es) es.close();
  es = null;
  currentId = null;
}

/** Nach Änderung der Erkennungs-Einstellungen neu verbinden */
export function refreshWatch() {
  if (currentId) watchStation(currentId);
}
