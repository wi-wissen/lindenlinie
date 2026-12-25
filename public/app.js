import { groupStops, toDeparture, feedUrls, stationFeatures, vehicleFeatures } from './lib.js';

const API = 'https://api.transitous.org/api/';
const PROVIDERS = {
  nextbike: { url: 'https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_le/gbfs.json', color: '#2563eb', label: 'nextbike' },
  dott: { url: 'https://gbfs.api.ridedott.com/public/v2/leipzig/gbfs.json', color: '#ea580c', label: 'Dott' },
};
const $ = (id) => document.getElementById(id);
const empty = { type: 'FeatureCollection', features: [] };
const collection = (features) => ({ type: 'FeatureCollection', features });

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const problems = new Map();
function report(source, message) {
  if (message) problems.set(source, message); else problems.delete(source);
  $('notice').textContent = [...problems.values()].join(' · ');
  $('notice').hidden = problems.size === 0;
}

// Favoriten
const favorites = () => JSON.parse(localStorage.getItem('favorites') ?? '[]');
const isFavorite = (s) => favorites().some((f) => f.name === s.name);
function toggleFavorite(stop) {
  const list = isFavorite(stop) ? favorites().filter((f) => f.name !== stop.name) : [...favorites(), stop];
  localStorage.setItem('favorites', JSON.stringify(list));
}

// Unteres Blatt. Fremde Texte nur über textContent, nie als HTML.
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
let openStop = null;
function openSheet(title, ...children) {
  openStop = null;
  $('title').textContent = title;
  $('body').replaceChildren(...children);
  $('fav').hidden = true;
  $('sheet').hidden = false;
}

const clock = (ms) => new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });

async function loadDepartures() {
  const stop = openStop;
  if (!stop) return;
  try {
    const data = await getJson(`${API}v1/stoptimes?stopId=${encodeURIComponent(stop.stopId)}&n=20&radius=150`);
    if (openStop !== stop) return;
    const rows = data.stopTimes.map((t) => {
      const d = toDeparture(t);
      const row = el('div', d.cancelled ? 'dep cancelled' : 'dep');
      const status = d.cancelled ? 'fällt aus'
        : !d.realTime ? `${clock(d.planned)} laut Plan`
        : `${clock(d.planned)} ${d.delayMin === 0 ? 'pünktlich' : `${d.delayMin > 0 ? '+' : ''}${d.delayMin} min`}`;
      const when = el('span', d.cancelled || d.delayMin > 1 ? 'late' : d.realTime ? 'live' : 'plan', `${d.inMin} min`);
      const dest = el('span', '', d.headsign);
      dest.append(el('br'), el('small', 'plan', status));
      row.append(el('span', 'line', d.line), dest, when);
      return row;
    });
    $('body').replaceChildren(...(rows.length ? rows : [el('p', '', 'Keine Abfahrten gefunden.')]));
  } catch (e) {
    if (openStop === stop) $('body').replaceChildren(el('p', 'late', `Abfahrten nicht abrufbar (${e.message}).`));
  }
}

function showStop(stop) {
  openSheet(stop.name, el('p', '', 'Lade Abfahrten …'));
  openStop = stop;
  const star = $('fav');
  const paint = () => { star.textContent = isFavorite(stop) ? '★' : '☆'; star.ariaLabel = 'Favorit'; };
  star.hidden = false; paint();
  star.onclick = () => { toggleFavorite(stop); paint(); };
  loadDepartures();
}

function showRental(provider, props) {
  const parts = [];
  if (props.count !== undefined) parts.push(el('p', '', `${props.count} Räder verfügbar`));
  if (props.battery >= 0) parts.push(el('p', '', `Akku ${Math.round(props.battery * (props.battery <= 1 ? 100 : 1))} %`));
  if (props.range >= 0) parts.push(el('p', '', `Reichweite ca. ${(props.range / 1000).toFixed(1)} km`));
  if (props.link) {
    const a = el('a', 'cta', `Bei ${PROVIDERS[provider].label} öffnen`);
    a.href = props.link; a.target = '_blank'; a.rel = 'noopener';
    parts.push(a);
  }
  openSheet(props.name ?? PROVIDERS[provider].label, ...parts);
}

const map = new maplibregl.Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/liberty',
  center: [12.3805, 51.3397],
  zoom: 15,
  attributionControl: { compact: true, customAttribution: '<a href="https://transitous.org/sources/">Transitous &amp; Quellen</a> · nextbike · Dott' },
});
map.addControl(new maplibregl.NavigationControl({ showCompass: false }));
map.addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true }));

let stopRequest = 0;
async function loadStops() {
  if (map.getZoom() < 13) return map.getSource('stops')?.setData(empty);
  const b = map.getBounds();
  const id = ++stopRequest;
  try {
    const platforms = await getJson(`${API}v1/map/stops?min=${b.getSouth()},${b.getWest()}&max=${b.getNorth()},${b.getEast()}`);
    if (id !== stopRequest) return;
    map.getSource('stops').setData(collection(groupStops(platforms).map((s) => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: [s.lon, s.lat] }, properties: s,
    }))));
    report('stops');
  } catch (e) { report('stops', `Haltestellen nicht abrufbar (${e.message})`); }
}

async function loadProvider(name) {
  try {
    const urls = feedUrls(await getJson(PROVIDERS[name].url));
    let features;
    if (name === 'nextbike') {
      const [info, status, free] = await Promise.all(['station_information', 'station_status', 'free_bike_status'].map((f) => getJson(urls[f])));
      features = [...stationFeatures(info, status), ...vehicleFeatures(free, { skipDocked: true })];
    } else {
      // Dott-"Stationen" sind nur Parkflächen, deshalb zählen die Fahrzeuge selbst.
      features = vehicleFeatures(await getJson(urls.free_bike_status));
    }
    map.getSource(name).setData(collection(features));
    report(name);
  } catch (e) { report(name, `${PROVIDERS[name].label} nicht abrufbar (${e.message})`); }
}

map.on('load', () => {
  for (const [name, { color }] of Object.entries(PROVIDERS)) {
    map.addSource(name, { type: 'geojson', data: empty });
    map.addLayer({ id: name, type: 'circle', source: name, minzoom: 12, paint: {
      'circle-color': color, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5,
      'circle-radius': ['case', ['has', 'count'], 10, 5],
      'circle-opacity': ['case', ['==', ['get', 'count'], 0], 0.35, 1],
    } });
    map.addLayer({ id: `${name}-count`, type: 'symbol', source: name, minzoom: 14, filter: ['has', 'count'],
      layout: { 'text-field': ['to-string', ['get', 'count']], 'text-size': 11, 'text-font': ['Noto Sans Bold'], 'text-allow-overlap': true },
      paint: { 'text-color': '#fff' } });
    map.on('click', name, (e) => showRental(name, e.features[0].properties));
  }
  map.addSource('stops', { type: 'geojson', data: empty });
  map.addLayer({ id: 'stops', type: 'circle', source: 'stops', paint: {
    'circle-color': '#14532d', 'circle-radius': 9, 'circle-stroke-color': '#fde047', 'circle-stroke-width': 3,
  } });
  map.on('click', 'stops', (e) => showStop(e.features[0].properties));

  loadStops();
  Object.keys(PROVIDERS).forEach(loadProvider);
  map.on('moveend', loadStops);
  setInterval(() => {
    if (document.hidden) return;
    Object.keys(PROVIDERS).forEach(loadProvider);
    loadDepartures();
  }, 60000);
});

for (const box of document.querySelectorAll('#layers input')) {
  box.onchange = () => {
    for (const id of [box.value, `${box.value}-count`]) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', box.checked ? 'visible' : 'none');
    }
  };
}
$('close').onclick = () => { $('sheet').hidden = true; openStop = null; };
$('favbtn').onclick = () => {
  const rows = favorites().map((stop) => {
    const button = el('button', 'row', stop.name);
    button.onclick = () => { map.jumpTo({ center: [stop.lon, stop.lat], zoom: 16 }); showStop(stop); };
    return button;
  });
  openSheet('Favoriten', ...(rows.length ? rows : [el('p', '', 'Noch keine. Tippe an einer Haltestelle auf ☆.')]));
};
// Auf GitHub Pages sind die Issues des Repos der Kontakt.
function contact() {
  const owner = location.hostname.endsWith('.github.io') && location.hostname.split('.')[0];
  if (!owner) return el('p', '', 'Kontakt: wird vor der Veröffentlichung ergänzt.');
  const a = el('a', '', 'Kontakt und Fehler melden');
  a.href = `https://github.com/${owner}/${location.pathname.split('/')[1]}/issues`;
  const p = el('p'); p.append(a); return p;
}
$('about').onclick = () => {
  const src = el('a', '', 'Datenquellen');
  src.href = 'https://transitous.org/sources/';
  openSheet('Info',
    el('p', '', 'Inoffizieller Prototyp, nicht von LVB, nextbike oder Dott.'),
    el('p', '', 'Fahrplan und Echtzeit: Transitous. Karte: OpenFreeMap, © OpenMapTiles, Daten von OpenStreetMap.'),
    contact(),
    src);
};

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
