// 3D-Globus (globe.gl / three.js) mit Fadenkreuz-Tuning

const TIERS = [
  { max: 1, size: 4, color: '#20b04d' },
  { max: 3, size: 5.2, color: '#26d65c' },
  { max: 9, size: 6.6, color: '#2dff6a' },
  { max: 29, size: 8.2, color: '#6cff98' },
  { max: Infinity, size: 10, color: '#b5ffcc' },
];
const LIGHT_TIERS = ['#0f7a33', '#0d8f3a', '#0aa543', '#08bb4b', '#06d153'];
const CROSSHAIR_PX = 36; // Radius des Fangkreises in Pixeln

export function createGlobe(el, { onSettle, onHover, onPick, onReady }) {
  /* global Globe */
  let quality = 'medium';
  let theme = 'dark';
  let places = [];
  let current = null;
  let hovered = null;
  let userMoved = false;
  let programmaticUntil = 0;
  let settleTimer = null;
  let hoverRaf = 0;
  let textures = null;

  const g = Globe({ rendererConfig: { antialias: true, alpha: true, powerPreference: 'high-performance' }, animateIn: true })(el)
    .backgroundColor('rgba(0,0,0,0)')
    .showAtmosphere(true)
    .atmosphereColor('#3fd37a')
    .atmosphereAltitude(0.13)
    .particlesList('points')
    .particleLat('lat')
    .particleLng('lng')
    .particleAltitude(0.004)
    .particlesColor('color')
    .particlesSize('size')
    .particlesSizeAttenuation(() => false)
    .particleLabel(() => '')
    .ringsData([])
    .ringLat('lat')
    .ringLng('lng')
    .ringAltitude(0.004)
    .ringColor(() => (t) => `rgba(45,255,106,${Math.max(0, 1 - t)})`)
    .ringMaxRadius(1.2)
    .ringPropagationSpeed(1.4)
    .ringRepeatPeriod(1100)
    .onGlobeReady(() => {
      makeTextures();
      onReady?.();
    });

  const controls = g.controls();
  controls.enableDamping = true;
  controls.dampingFactor = 0.14;
  controls.zoomSpeed = 0.9;
  controls.minDistance = 101.2;
  controls.maxDistance = 520;
  controls.enablePan = false;

  g.pointOfView({ lat: 30, lng: 10, altitude: 2.4 });

  /* ---------- Punkte ---------- */
  function setPlaces(list) {
    places = list;
    renderPoints();
  }

  function renderPoints() {
    const sets = TIERS.map((t, i) => ({ ...t, idx: i, points: [] }));
    for (const p of places) {
      const i = TIERS.findIndex((t) => p.count <= t.max);
      sets[i].points.push({ lat: p.lat, lng: p.lon });
    }
    const pr = Math.min(window.devicePixelRatio || 1, quality === 'high' ? 2 : 1.5);
    for (const s of sets) {
      s.size = s.size * pr;
      if (theme === 'light') s.color = LIGHT_TIERS[s.idx];
      if (textures) s.texture = textures[theme][s.idx];
    }
    g.particlesData(sets.filter((s) => s.points.length));
  }

  // Runde Punkte: Textur-Konstruktor aus der bereits geladenen Globus-Textur ableiten,
  // damit keine zweite three.js-Kopie nötig ist.
  function makeTextures() {
    const map = g.globeMaterial()?.map;
    if (!map || !map.image) return void setTimeout(makeTextures, 800);
    if (textures) return;
    const Tex = map.constructor;
    const mk = (color) => {
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const ctx = c.getContext('2d');
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(32, 32, 30, 0, Math.PI * 2);
      ctx.fill();
      const t = new Tex(c);
      if ('colorSpace' in t) t.colorSpace = map.colorSpace;
      t.needsUpdate = true;
      return t;
    };
    textures = { dark: TIERS.map((t) => mk(t.color)), light: LIGHT_TIERS.map(mk) };
    g.particlesTexture('texture');
    renderPoints();
  }

  /* ---------- Nächsten Ort unter dem Fadenkreis finden ---------- */
  function kmPerPx() {
    const alt = g.pointOfView().altitude;
    const h = el.clientHeight || window.innerHeight;
    // Kamera-FOV 50°: sichtbare Höhe am Zielpunkt ≈ 2·alt·R·tan(25°)
    return (2 * alt * 6371 * Math.tan((25 * Math.PI) / 180)) / h;
  }

  function nearest(lat, lng, maxKm) {
    let best = null, bestD = Infinity;
    const maxDeg = maxKm / 111 + 0.5;
    const cosLat = Math.cos((lat * Math.PI) / 180);
    for (const p of places) {
      const dLat = p.lat - lat;
      if (dLat > maxDeg || dLat < -maxDeg) continue;
      let dLng = Math.abs(p.lon - lng);
      if (dLng > 180) dLng = 360 - dLng;
      const d2 = dLat * dLat + (dLng * cosLat) ** 2;
      if (d2 < bestD) (bestD = d2), (best = p);
    }
    if (!best) return null;
    const km = Math.sqrt(bestD) * 111;
    return km <= maxKm ? { place: best, km } : null;
  }

  function centerPlace(factor = 1) {
    const pov = g.pointOfView();
    return nearest(pov.lat, pov.lng, Math.max(4, CROSSHAIR_PX * factor * kmPerPx()));
  }

  /* ---------- Steuerung / Tuning ---------- */
  const isProgrammatic = () => performance.now() < programmaticUntil;

  let dragging = false;
  let lastPov = null;
  controls.addEventListener('start', () => {
    dragging = true;
    if (!isProgrammatic()) userMoved = true;
    clearTimeout(settleTimer);
  });
  let maxTimer = null;
  controls.addEventListener('end', () => {
    dragging = false;
    // spätestens kurz nach dem Loslassen einrasten, auch wenn die Trägheit noch ausläuft
    clearTimeout(maxTimer);
    maxTimer = setTimeout(settle, 900);
  });

  controls.addEventListener('change', () => {
    const pov = g.pointOfView();
    const alt = pov.altitude;
    // Geschwindigkeit der Trägheit messen: wenn der Globus fast steht, sofort einrasten
    let speed = Infinity;
    if (lastPov) {
      let dLng = Math.abs(pov.lng - lastPov.lng);
      if (dLng > 180) dLng = 360 - dLng;
      speed = Math.hypot(pov.lat - lastPov.lat, dLng * Math.cos((pov.lat * Math.PI) / 180));
    }
    lastPov = pov;
    controls.rotateSpeed = Math.max(0.02, Math.min(1, alt * 0.16)); // ≈ Oberfläche folgt dem Finger
    controls.zoomSpeed = alt < 0.2 ? 0.6 : 0.9;
    if (!hoverRaf) {
      hoverRaf = requestAnimationFrame(() => {
        hoverRaf = 0;
        const hit = centerPlace(1);
        const p = hit?.place || null;
        if (p !== hovered) {
          hovered = p;
          onHover?.(p);
        }
      });
    }
    if (userMoved && !isProgrammatic()) {
      clearTimeout(settleTimer);
      const slow = !dragging && speed < 0.03 * Math.max(alt, 0.05);
      settleTimer = setTimeout(settle, slow ? 60 : 380);
    }
  });

  function settle() {
    clearTimeout(maxTimer);
    clearTimeout(settleTimer);
    if (!userMoved || isProgrammatic() || dragging) return;
    userMoved = false;
    const hit = centerPlace(2.2); // beim Loslassen etwas großzügiger einrasten
    if (!hit) return;
    if (hit.place !== current) {
      flyTo(hit.place.lat, hit.place.lon, null, 450);
      onSettle?.(hit.place);
    } else if (hit.km > 1) {
      flyTo(hit.place.lat, hit.place.lon, null, 300);
    }
  }

  function flyTo(lat, lng, altitude = null, ms = 1200) {
    const alt = altitude ?? g.pointOfView().altitude;
    programmaticUntil = performance.now() + ms + 120;
    clearTimeout(settleTimer);
    userMoved = false;
    g.pointOfView({ lat, lng, altitude: alt }, ms);
  }

  /** Animierter Flug mit sinnvoller Zoomstufe */
  function flyToPlace(place, ms = 1400) {
    const alt = Math.min(Math.max(g.pointOfView().altitude, 0.35), 1.2);
    flyTo(place.lat, place.lon, alt, ms);
  }

  function highlight(place) {
    current = place;
    g.ringsData(place ? [{ lat: place.lat, lng: place.lon }] : []);
  }

  /* ---------- Klick & Doppelklick ---------- */
  let down = null;
  let clickTimer = null;
  el.addEventListener('pointerdown', (e) => {
    down = { x: e.clientX, y: e.clientY, t: performance.now() };
  });
  el.addEventListener('pointerup', (e) => {
    if (!down) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    const dt = performance.now() - down.t;
    down = null;
    if (moved > 6 || dt > 500) return;
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => {
      const c = g.toGlobeCoords(x, y);
      if (!c) return;
      const hit = nearest(c.lat, c.lng, Math.max(6, 22 * kmPerPx()));
      if (hit) onPick?.(hit.place);
    }, 260);
  });
  el.addEventListener('dblclick', (e) => {
    clearTimeout(clickTimer);
    const rect = el.getBoundingClientRect();
    const c = g.toGlobeCoords(e.clientX - rect.left, e.clientY - rect.top);
    if (!c) return;
    const alt = Math.max(0.02, g.pointOfView().altitude * 0.45);
    flyTo(c.lat, c.lng, alt, 700);
    setTimeout(() => {
      userMoved = true;
      settle();
    }, 760);
  });

  /* ---------- Darstellung ---------- */
  function applyLook() {
    const pr = Math.min(window.devicePixelRatio || 1, quality === 'high' ? 2 : quality === 'medium' ? 1.5 : 1);
    g.renderer().setPixelRatio(pr);
    const tex =
      theme === 'light'
        ? '/textures/earth-day.jpg'
        : quality === 'low'
          ? '/textures/earth-dark.jpg'
          : '/textures/earth-blue-marble.jpg';
    g.globeImageUrl(tex);
    g.bumpImageUrl(quality === 'high' ? '/textures/earth-topology.png' : null);
    g.showAtmosphere(quality !== 'low');
    g.atmosphereColor(theme === 'light' ? '#7fd3a0' : '#3fd37a');
    const mat = g.globeMaterial();
    if (mat?.color) mat.color.set(theme === 'light' ? '#ffffff' : quality === 'low' ? '#ffffff' : '#e6eef0');
    if (mat && 'shininess' in mat) mat.shininess = theme === 'light' ? 8 : 4;
    renderPoints();
  }

  function setQuality(q) {
    quality = q;
    applyLook();
  }
  function setTheme(t) {
    theme = t;
    applyLook();
  }

  function resize() {
    g.width(el.clientWidth).height(el.clientHeight);
  }
  new ResizeObserver(resize).observe(el);

  function zoom(factor) {
    const pov = g.pointOfView();
    flyTo(pov.lat, pov.lng, Math.min(4, Math.max(0.02, pov.altitude * factor)), 450);
    setTimeout(() => {
      userMoved = true;
      settle();
    }, 500);
  }

  function resetNorth() {
    // OrbitControls halten Norden oben; zusätzlich Neigung/Zoom auf Übersicht zurücksetzen
    const pov = g.pointOfView();
    flyTo(pov.lat * 0.4, pov.lng, Math.max(1.6, pov.altitude), 900);
  }

  return {
    g, setPlaces, flyTo, flyToPlace, highlight, setQuality, setTheme, zoom, resetNorth, nearest,
    getView: () => g.pointOfView(),
    pauseAnimation: () => g.pauseAnimation(),
    resumeAnimation: () => g.resumeAnimation(),
  };
}

/** Qualität automatisch nach Geräteleistung */
export function autoQuality() {
  const mem = navigator.deviceMemory || 4;
  const cores = navigator.hardwareConcurrency || 4;
  const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  if (mem <= 2 || cores <= 2) return 'low';
  if (mobile || mem <= 4 || cores <= 4) return 'medium';
  return 'high';
}
