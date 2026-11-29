# 🌍 Globe Radio

Live-Radio aus aller Welt auf einem drehbaren 3D-Globus – plus **Songerkennung** („Now Playing“) mit **Spotify-Weiterleitung**.

Globus drehen → der Ort unter dem Kreis wird eingestellt → Radio läuft → der aktuelle Song erscheint in der Player-Leiste → ein Klick öffnet ihn in Spotify.

> Hobbyprojekt zum Selbsthosten auf dem eigenen Rechner. Die Idee ist von [Radio Garden](https://radio.garden) inspiriert; dies ist ein unabhängiges Projekt ohne Verbindung zu Radio Garden und nutzt weder deren Code, Daten noch Design-Assets.

---

## Schnellstart

Voraussetzung: **Node.js 18.17 oder neuer** (empfohlen: aktuelle LTS, `node -v` prüfen).

```bash
git clone https://github.com/pitskornlabs/globe-radio.git
cd globe-radio
npm install && npm start
```

Dann im Browser öffnen: **http://localhost:4567**

Beim ersten Start lädt der Server die Senderliste von Radio-Browser (einmalig ca. 10–30 s, danach 24 h aus dem Cache in `data/cache/`). Ist Radio-Browser nicht erreichbar, zeigt die App eine kleine Demo-Senderliste.

Die App läuft **ohne jeden API-Schlüssel**. Mit Schlüsseln werden zusätzliche Funktionen aktiv:

| Schlüssel in `.env` | Ohne | Mit |
|---|---|---|
| keine | Songtitel aus Stream-Metadaten (ICY/HLS), Spotify-Button öffnet die Spotify-Suche | – |
| `SPOTIFY_CLIENT_ID` + `SPOTIFY_CLIENT_SECRET` | – | Spotify-Button öffnet direkt den richtigen Track (App oder Web) |
| zusätzlich Redirect-URI im Spotify-Dashboard | – | Login + „Zu Playlist hinzufügen“ / „Lieblingssongs“ |
| `AUDD_API_TOKEN` **oder** ACRCloud-Schlüssel | – | Audio-Fingerprinting für Sender ohne Titeldaten |

```bash
cp .env.example .env      # Windows: copy .env.example .env
# .env bearbeiten, dann Server neu starten
```

Selbsttest (ohne Internet, prüft ICY-/HLS-Erkennung mit Fake-Streams): `npm test`

---

## API-Schlüssel besorgen

### Spotify (Track-Suche und optionaler Login)
1. Auf https://developer.spotify.com/dashboard mit deinem Spotify-Konto anmelden.
2. **Create app** → Name/Beschreibung beliebig.
3. Bei **Redirect URIs** genau eintragen: `http://127.0.0.1:4567/api/spotify/callback`
   (Spotify erlaubt für lokale Apps nur die Loopback-IP `127.0.0.1`, nicht `localhost` – die App leitet das Login-Fenster automatisch passend um.)
4. Bei den APIs **Web API** auswählen und speichern.
5. In den App-Einstellungen **Client ID** und **Client Secret** kopieren → in `.env` als `SPOTIFY_CLIENT_ID` und `SPOTIFY_CLIENT_SECRET`.
6. Für den Login (optional): Neue Spotify-Apps laufen im *Development Mode* – dort dürfen sich nur Konten anmelden, die du im Dashboard unter **User Management** einträgst. Spotify hat die Bedingungen für diesen Modus zuletzt mehrfach geändert; wenn Login oder Suche mit einer Fehlermeldung abgewiesen werden, prüfe die aktuellen Hinweise in deinem Dashboard. Der Suchlink-Fallback funktioniert immer.

Login in der App: **Einstellungen → Spotify-Konto → Mit Spotify verbinden**. Danach erscheint neben dem Spotify-Button ein Playlist-Symbol.

### AudD (Audio-Fingerprinting, Variante A)
1. Auf https://dashboard.audd.io registrieren.
2. API-Token kopieren → `.env`: `AUDD_API_TOKEN=…`
3. AudD bietet ein begrenztes kostenloses Kontingent; danach kostenpflichtig. Bei erschöpftem Kontingent pausiert die App das Fingerprinting automatisch und zeigt „Erkennungs-Kontingent erschöpft“.

### ACRCloud (Audio-Fingerprinting, Variante B)
1. Auf https://console.acrcloud.com registrieren.
2. Ein Projekt für **Audio & Video Recognition** (Music/„Recorded audio“) anlegen.
3. **Host**, **Access Key** und **Access Secret** in `.env` eintragen (`ACR_HOST`, `ACR_ACCESS_KEY`, `ACR_ACCESS_SECRET`).
   AudD hat Vorrang, wenn beide konfiguriert sind.

**Kontingent sparen:** In der App unter *Einstellungen → Songs* die Erkennung abschalten oder das Intervall erhöhen (20–300 s). Fingerprinting läuft nur, solange du einen Sender hörst, der **keine** brauchbaren Titeldaten sendet, und global höchstens alle `FINGERPRINT_MIN_GAP_SECONDS` Sekunden.

---

## Funktionen

**Globus**
- Vollbild-3D-Erde (globe.gl/three.js, NASA-Blue-Marble-Textur), leuchtend grüne Punkte – je mehr Sender, desto größer/heller.
- Fester Zielkreis in der Mitte: Drehen „tuned“ automatisch den Ort unter dem Kreis (Einrasten auf den nächsten Punkt), der erste Sender startet kurz danach.
- Ziehen mit Trägheit, Mausrad/Pinch-Zoom, Doppelklick zoomt hinein, Klick auf einen Punkt fliegt dorthin.
- Rausch-Effekt beim Senderwechsel (abschaltbar), Buttons für *Mein Standort*, *Zufall*, *Norden/Übersicht*, Zoom.
- Grafikqualität niedrig/mittel/hoch, „Auto“ wählt nach Geräteleistung; im Hintergrund pausiert das Rendering.

**Seitenleiste** (Desktop links, Mobil als hochziehbares Bottom-Sheet)
- *Entdecken*: Ort, Land, alle Sender dort, „Beliebt in [Land]“, „Ausgewählte Sender“, „Orte in der Nähe“, Orte im Land.
- *Suche*: Live-Suche (Debounce) nach Sendern, Orten, Ländern – gruppiert, Enter spielt den ersten Treffer.
- *Favoriten*: Herz an jedem Sender, Drag & Drop oder Pfeiltasten zum Sortieren, Sortierung nach Name/Land/Datum, Export/Import als JSON, offline verfügbar.
- *Verlauf*, *Songs* (zuletzt erkannt, mit Uhrzeit & Sender, CSV-Export), *Einstellungen*, *Info*.
- Senderdetails mit Logo, Tags, Codec/Bitrate, Website und Teilen-Button (Deep-Link).
- URLs `/visit/{ort}/{id}` und `/listen/{sender}/{id}` sind direkt aufrufbar; Browser-Zurück funktioniert.

**Player-Leiste**
- Play/Pause, Lautstärke, Stumm, vorheriger/nächster Sender am selben Ort, Favorit, Sleep-Timer (15/30/60/90 min, mit Ausblenden).
- Pufferanzeige; ist ein Stream offline, versucht die App ihn über den lokalen Proxy erneut und bietet sonst den nächsten Sender an.
- Media Session: Sender/Song im Sperrbildschirm und in den Mediensteuerungen des Systems, Hardware-Medientasten.
- Lautstärke und letzter Sender werden gespeichert.
- **Now Playing:** `♪ Titel – Interpret` mit Cover, Lauftext bei langen Titeln, sanfte Animation beim Wechsel, Kopieren-Button, grüner **Spotify-Button**, Menü mit Spotify-Suche, YouTube Music, Apple Music und Songtext-Suche.

**Tastatur:** `Leertaste` Play/Pause · `↑/↓` Lautstärke · `M` Stumm · `F` Favorit · `S` Suche · `R` Zufall · `Esc` Menü/Detail schließen · Pfeiltasten in der Tab-Leiste

**PWA:** Im Browser über „Installieren“ (Adressleiste) oder *Info → Als App installieren*. App-Oberfläche und Favoriten funktionieren offline (Radio natürlich nicht).

---

## So funktioniert die Songerkennung

Für den Sender, den du hörst, öffnet der Backend-Server eine **eigene** Verbindung zum Stream und schickt Ergebnisse per Server-Sent Events (`/api/nowplaying/:id`) an den Browser:

1. **ICY/Shoutcast/Icecast** – Anfrage mit `Icy-MetaData: 1`, auslesen von `StreamTitle` (Aufteilung an „ - “). Werbung, Jingles, Nachrichten und der Sendername werden herausgefiltert.
2. **HLS** – `#EXTINF`-Titel bzw. ID3-Tags (`TIT2`/`TPE1`/`TXXX`) im neuesten Segment.
3. **Fingerprinting** – liefert der Sender nichts Brauchbares, wird alle *n* Sekunden ein ca. 10-s-Ausschnitt an AudD bzw. ACRCloud geschickt.

Danach sucht der Server den Track per Spotify Web API (`/v1/search?type=track&q=track:… artist:…`, Client-Credentials-Flow), holt bei Bedarf ein Cover (iTunes-Suche, ohne Schlüssel) und baut die Links. Ohne Treffer öffnet der Button `https://open.spotify.com/search/{Interpret Titel}`.

Der Spotify-Button versucht auf dem Desktop zuerst `spotify:track:{id}` (Desktop-App) und öffnet nach kurzer Zeit `open.spotify.com` im Browser, falls die App nicht reagiert. Auf dem Handy wird direkt der Web-Link geöffnet, den iOS/Android an die installierte Spotify-App weiterreichen. Unter *Einstellungen → Spotify-Links öffnen in* lässt sich das fest auf App oder Browser stellen.

---

## Datenquelle

Alle Senderdaten stammen aus **[Radio-Browser](https://www.radio-browser.info)**, einer offenen Community-Datenbank mit frei nutzbarer API (`https://api.radio-browser.info`). Es werden nur Sender mit Koordinaten auf den Globus gesetzt; Sender im Umkreis von ~18 km werden zu einem Ort zusammengefasst. Beim Abspielen meldet die App – wie von Radio-Browser erbeten – einen Klick an die API.

Fehlt dir ein Sender oder steht er am falschen Ort, kannst du ihn direkt auf radio-browser.info eintragen bzw. korrigieren – davon profitieren alle Apps, die die Datenbank nutzen.

---

## Projektstruktur

```
globe-radio/
├── server/
│   ├── index.js              Express-Server, alle API-Routen, statische Dateien
│   ├── sources/
│   │   └── radiobrowser.js   Radio-Browser: Laden, Cache, Orte bilden, Suche
│   └── lib/
│       ├── nowplaying.js     Stream-Watcher: ICY → HLS → Fingerprint, SSE-Hub
│       ├── metadata.js       StreamTitle-/ID3-/Playlist-Parser, Werbefilter
│       ├── fingerprint.js    AudD / ACRCloud
│       ├── spotify.js        Client-Credentials-Suche, PKCE-Login, Playlists
│       ├── enrich.js         Cover & Links zu Spotify/YouTube/Apple/Genius
│       └── util.js
├── public/
│   ├── index.html            Oberfläche + Icon-Sprite
│   ├── css/app.css
│   ├── js/                   main, globe, panel, player, nowplaying, spotify, store, i18n, api, util
│   ├── sw.js                 Service Worker (PWA)
│   ├── manifest.webmanifest
│   └── icons/
├── data/
│   ├── demo-stations.json    Fallback, wenn Radio-Browser nicht erreichbar ist
│   └── cache/                (wird angelegt) Sender-Cache, Spotify-Sitzungen
├── scripts/selftest.js       npm test
├── .env.example
├── LICENSE
└── package.json
```

Wichtige API-Routen des lokalen Servers: `/api/places`, `/api/place/:id`, `/api/station/:id`, `/api/search?q=`, `/api/random`, `/api/nowplaying/:id` (SSE), `/api/stream/:id` (Stream-Proxy), `/api/track?artist=&title=`, `/api/spotify/*`, `/api/config`.

---

## Problemlösung

- **Port 4567 belegt:** in `.env` z. B. `PORT=4568` setzen (dann auch die Spotify-Redirect-URI anpassen).
- **Ein Sender spielt nicht:** viele Streams sind zeitweise offline oder geografisch gesperrt. Die App versucht es automatisch über den lokalen Proxy und bietet dann den nächsten Sender an.
- **Kein Songtitel:** Nicht jeder Sender sendet Metadaten. Mit AudD/ACRCloud-Schlüssel springt das Fingerprinting ein (Status „Erkenne Song …“).
- **Spotify-Login-Fenster meldet „INVALID_CLIENT: Invalid redirect URI“:** Die Redirect-URI im Dashboard muss exakt `http://127.0.0.1:4567/api/spotify/callback` lauten (bzw. dein Port).
- **Globus ruckelt:** *Einstellungen → Grafikqualität → Niedrig*.
- **Alte Senderdaten:** `data/cache/` löschen und Server neu starten.
- In der Browser-Konsole steht `window.globeRadio` zum Debuggen bereit.

## Mitmachen

Issues und Pull Requests sind willkommen. Vor einem PR bitte `npm test` ausführen.

## Lizenz & Credits

Der Code steht unter der **MIT-Lizenz** – siehe [LICENSE](LICENSE).

- Senderdaten: [Radio-Browser](https://www.radio-browser.info) (Community-Datenbank – Lizenzhinweise dort)
- Globus: [globe.gl](https://globe.gl) / [three.js](https://threejs.org) (MIT)
- Erdtexturen: NASA Blue Marble / Visible Earth, ausgeliefert über das npm-Paket [three-globe](https://github.com/vasturiano/three-globe)
- HLS-Wiedergabe: [hls.js](https://github.com/video-dev/hls.js) (Apache-2.0)
- Idee inspiriert von [Radio Garden](https://radio.garden) – kein offizielles Produkt, keine Verbindung.

Radiostreams sowie die Marken Spotify, AudD, ACRCloud, YouTube Music, Apple Music und Genius gehören ihren jeweiligen Inhabern. Die App spielt Streams nur ab und speichert keine Audiodaten dauerhaft; die kurzen Ausschnitte für die Songerkennung werden nur an den von dir konfigurierten Erkennungsdienst gesendet.
