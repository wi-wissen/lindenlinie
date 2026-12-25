import {
  groupStops, toDeparture, feedUrls, stationFeatures, vehicleFeatures,
  decodePolyline, distance, walkMinutes, rankPlaces, remember, applyTrip, brokenTransfer,
} from './lib.js';

const API = 'https://api.transitous.org/api/';
const NETWORK_MAP = 'https://www.l.de/digitaler-liniennetzplan';
const PROVIDERS = {
  nextbike: { url: 'https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_le/gbfs.json', color: '#0d9488', label: 'nextbike', what: 'Leihrad' },
  dott: { url: 'https://gbfs.api.ridedott.com/public/v2/leipzig/gbfs.json', color: '#ea580c', label: 'Dott', what: 'E-Scooter' },
};
const CENTER = { lat: 51.3397, lon: 12.3805 };
const $ = (id) => document.getElementById(id);
const collection = (features) => ({ type: 'FeatureCollection', features });

// ---------- Speicher (bleibt nur auf diesem Gerät) ----------
const load = (key) => { try { return JSON.parse(localStorage.getItem(key)) ?? []; } catch { return []; } };
const save = (key, value) => localStorage.setItem(key, JSON.stringify(value));
const placeKey = (p) => p.stopId ?? `${p.name}|${p.lat.toFixed(4)}`;
const isFavorite = (p) => load('favorites').some((f) => f.name === p.name);
const toggleFavorite = (p) => save('favorites', isFavorite(p) ? load('favorites').filter((f) => f.name !== p.name) : [...load('favorites'), p]);
const rememberPlace = (p) => save('history', remember(load('history'), p, placeKey));

// ---------- Netz ----------
async function getJson(url, signal) {
  const limit = AbortSignal.timeout(15000);
  const res = await fetch(url, { signal: signal && AbortSignal.any ? AbortSignal.any([signal, limit]) : signal ?? limit });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
const problems = new Map();
function report(source, message) {
  if (message) problems.set(source, message); else problems.delete(source);
  $('notice').textContent = [...problems.values()].join(' · ');
  $('notice').hidden = problems.size === 0;
}
addEventListener('offline', () => report('net', 'Keine Internetverbindung'));
addEventListener('online', () => { report('net'); refresh(); });

// ---------- DOM. Fremde Texte nur als Textknoten, nie als HTML. ----------
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}
const icon = (name) => {
  const span = el('span', { className: 'ico' });
  span.innerHTML = `<svg class="i" aria-hidden="true"><use href="icons.svg#${name}"/></svg>`; // nur feste Namen aus dem Code
  return span;
};
const button = (text, onclick, className = 'btn') => el('button', { type: 'button', className, onclick }, ...[text].flat());
const row = (lead, main, sub, trail, onclick, className = '') => el('button', { type: 'button', className: `row ${className}`, onclick },
  el('span', {}, lead), el('span', { className: 'main' }, main, el('small', {}, ...[sub].flat())), el('span', { className: 'big' }, ...[trail].flat()));
const badge = (text, color) => {
  const b = el('span', { className: 'badge' }, text);
  if (/^[0-9a-f]{6}$/i.test(color)) {
    const [r, g, bl] = [0, 2, 4].map((i) => parseInt(color.slice(i, i + 2), 16));
    b.style.background = `#${color}`;
    b.style.color = r * 0.3 + g * 0.6 + bl * 0.1 > 150 ? '#000' : '#fff';
  }
  return b;
};
/** Ortsnamen ohne das in Leipzig überflüssige Präfix. */
const short = (name) => name.replace(/^Leipzig, /, '');
const walkText = (meters) => (meters > 5000 ? `${Math.round(meters / 1000)} km` : [`${walkMinutes(meters)} min `, icon('walk')]);
const clock = (t) => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
/** Geplante Zeit, bei Abweichung durchgestrichen neben der aktuellen. */
function times(planned, actual, realTime) {
  if (!realTime) return [`${clock(planned)} laut Plan`];
  if (clock(planned) === clock(actual)) return [`${clock(planned)} pünktlich`];
  return [el('s', {}, clock(planned)), ' ', el('span', { className: new Date(actual) > new Date(planned) ? 'late' : 'live' }, clock(actual))];
}

// ---------- Blatt mit Verlauf, damit die Zurück-Taste funktioniert ----------
// Eine Ansicht ist { title, place?, render(), fetch?(), every?, full? }.
let stack = [];
let timer;
const current = () => stack.at(-1);

function draw() {
  const view = current();
  clearInterval(timer);
  $('sheet').hidden = !view;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === stack[0]?.tab));
  if (!view) return showRoute();
  $('title').textContent = view.title;
  $('sheet').classList.toggle('full', !!view.full);
  $('back').hidden = stack.length < 2;
  paintStar();
  showRoute(view.legs ?? (view.leg && [view.leg]));
  $('body').replaceChildren(...view.render().filter(Boolean));
  if (view.fetch) {
    refresh();
    timer = setInterval(() => { if (!document.hidden && Date.now() - view.fetched >= view.every) refresh(); else redraw(view); }, 5000);
  }
}
function paintStar() {
  const place = current()?.place;
  $('fav').hidden = !place;
  if (!place) return;
  $('fav').replaceChildren(icon(isFavorite(place) ? 'filled-star' : 'star'));
  $('fav').ariaLabel = isFavorite(place) ? 'Favorit entfernen' : 'Als Favorit speichern';
  $('fav').onclick = () => { toggleFavorite(place); paintStar(); };
}
function redraw(view) {
  if (current() !== view) return;
  const top = $('sheet').scrollTop;
  $('body').replaceChildren(...view.render().filter(Boolean));
  $('sheet').scrollTop = top;
}
async function refresh() {
  const view = current();
  if (!view?.fetch || view.busy) return;
  view.busy = true;
  try {
    await view.fetch();
    view.error = undefined;
  } catch (e) { view.error = e.message; }
  view.busy = false;
  view.fetched = Date.now();
  redraw(view);
}
function open(view) {
  stack.push(view);
  history.pushState({ depth: stack.length }, '');
  draw();
}
const closeAll = () => { if (stack.length) history.go(-stack.length); };
addEventListener('popstate', (e) => { stack.length = Math.min(stack.length, e.state?.depth ?? 0); draw(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
const status = (view) => view.error
  ? el('p', { className: 'late' }, `Nicht abrufbar (${view.error}). `, button('Erneut', refresh))
  : el('p', { className: 'mute' }, view.fetched ? `Stand vor ${Math.round((Date.now() - view.fetched) / 1000)} s` : 'Lade …');

// ---------- Standort ----------
let position;
let geolocate;
function locate() {
  return new Promise((resolve, reject) => {
    if (position) return resolve(position);
    navigator.geolocation.getCurrentPosition(
      (p) => { position = { lat: p.coords.latitude, lon: p.coords.longitude }; geolocate?.trigger(); resolve(position); },
      () => reject(new Error('Standort nicht freigegeben oder nicht verfügbar')),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
  });
}

// ---------- Abfahrtstafel und Linienverlauf ----------
function stopView(stop) {
  const view = {
    title: short(stop.name), place: { ...stop, kind: 'STOP' }, every: 20000, filter: null,
    async fetch() {
      this.data = (await getJson(`${API}v1/stoptimes?stopId=${encodeURIComponent(stop.stopId)}&n=30&radius=150`)).stopTimes;
    },
    render() {
      const all = (this.data ?? []).map((t) => toDeparture(t));
      const lines = [...new Set(all.map((d) => d.line))].sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
      const chips = el('div', { className: 'chips' },
        button('Route hierhin', () => open(routeView({ to: this.place }))),
        ...lines.map((l) => button(l, () => { this.filter = this.filter === l ? null : l; redraw(this); }, this.filter === l ? 'on' : '')));
      const rows = all.filter((d) => !this.filter || d.line === this.filter).map((d) => {
        const min = Math.round((d.actual - Date.now()) / 60000);
        return row(badge(d.line, d.color), d.headsign,
          [...(d.cancelled ? ['fällt aus'] : times(d.planned, d.actual, d.realTime)), d.platform ? ` · Steig ${d.platform}` : ''],
          el('span', { className: d.cancelled || d.delayMin > 1 ? 'late' : d.realTime ? 'live' : 'mute' },
            d.cancelled ? '–' : min < 1 ? 'jetzt' : `${min} min`),
          () => open(tripView(d)), d.cancelled ? 'cancelled' : '');
      });
      return [chips, status(this), ...rows, this.data && !rows.length && el('p', {}, 'Keine Abfahrten gefunden.')];
    },
  };
  return view;
}

function tripView(departure) {
  return {
    title: `${departure.line} → ${departure.headsign}`, every: 30000,
    async fetch() {
      const leg = (await getJson(`${API}v1/trip?tripId=${encodeURIComponent(departure.tripId)}`)).legs[0];
      const first = !this.leg;
      this.leg = leg;
      if (first && current() === this) {
        showRoute([leg]);
        setTimeout(() => $('body').querySelector('.next')?.scrollIntoView({ block: 'center' }));
      }
    },
    render() {
      if (!this.leg) return [status(this)];
      const stops = [this.leg.from, ...(this.leg.intermediateStops ?? []), this.leg.to];
      let marked = false;
      return [status(this), ...stops.map((s) => {
        const planned = s.scheduledDeparture ?? s.scheduledArrival;
        const actual = s.departure ?? s.arrival;
        const gone = Date.parse(actual) < Date.now() - 30000;
        const stop = { name: s.name, stopId: s.stopId, lat: s.lat, lon: s.lon };
        const r = row(icon(gone ? 'circle-dot' : 'circle'), short(s.name), times(planned, actual, this.leg.realTime), '', () => open(stopView(stop)));
        if (gone) r.style.opacity = 0.5;
        else if (!marked) { marked = true; r.classList.add('next'); }
        return r;
      })];
    },
  };
}

// ---------- Suche mit Verlauf ----------
function searchView(onPick, title = 'Suche') {
  const view = {
    title, full: true, results: null,
    render() {
      if (!this.input) {
        this.input = el('input', { type: 'search', className: 'field', placeholder: 'Haltestelle, Adresse, Ort …', autocomplete: 'off', enterKeyHint: 'search' });
        this.list = el('div');
        this.input.oninput = () => {
          clearTimeout(this.debounce);
          this.debounce = setTimeout(() => this.search(), 300);
        };
        setTimeout(() => this.input.focus());
      }
      this.fill();
      return [this.input, this.list];
    },
    async search() {
      const text = this.input.value.trim();
      this.abort?.abort();
      if (text.length < 2) { this.results = null; return this.fill(); }
      this.abort = new AbortController();
      const near = position ?? CENTER;
      try {
        const q = new URLSearchParams({ text, language: 'de', place: `${near.lat},${near.lon}`, placeBias: '5' });
        this.results = rankPlaces(await getJson(`${API}v1/geocode?${q}`, this.abort.signal));
        this.fill();
      } catch (e) {
        if (e.name !== 'AbortError') this.list.replaceChildren(el('p', { className: 'late' }, `Suche nicht möglich (${e.message}).`));
      }
    },
    fill() {
      const item = (p, lead) => row(icon(lead ?? (p.kind === 'STOP' ? 'bus-stop' : p.kind === 'ADDRESS' ? 'home' : 'map-pin')), p.name,
        [p.kind === 'STOP' ? 'Haltestelle' : p.kind === 'ADDRESS' ? 'Adresse' : p.kind === 'HERE' ? '' : 'Ort', p.area ? ` · ${p.area}` : ''],
        position ? walkText(distance(position, p)) : '', () => { if (p.kind !== 'HERE') rememberPlace(p); onPick(p); });
      if (this.results) return this.list.replaceChildren(...(this.results.length ? this.results.map((p) => item(p)) : [el('p', {}, 'Nichts gefunden.')]));
      const past = load('history');
      this.list.replaceChildren(...[
        title !== 'Suche' && row(icon('current-location'), 'Mein Standort', '', '', async () => {
          try { onPick({ ...(await locate()), name: 'Mein Standort', kind: 'HERE' }); } catch (e) { report('geo', e.message); }
        }),
        past.length > 0 && el('h2', {}, 'Zuletzt gesucht'),
        ...past.map((p) => item(p, 'history')),
        past.length > 0 && button('Verlauf löschen', () => { save('history', []); this.fill(); }),
      ].filter(Boolean));
    },
  };
  return view;
}

function placeView(place) {
  return {
    title: place.name, place,
    render: () => [
      el('p', { className: 'mute' }, place.area ?? ''),
      button('Route hierhin', () => open(routeView({ to: place })), 'btn primary'), ' ',
      button('Route von hier', () => open(routeView({ from: place }))),
    ],
  };
}
function pickPlace(place) {
  map.jumpTo({ center: [place.lon, place.lat], zoom: 16 });
  marker.setLngLat([place.lon, place.lat]).addTo(map);
  open(place.stopId ? stopView(place) : placeView(place));
}

// ---------- Route ----------
function routeView({ from, to } = {}) {
  const view = {
    title: 'Route', full: true, from: from ?? { name: 'Mein Standort', kind: 'HERE' }, to, arriveBy: false, when: '',
    pick(side) {
      open(searchView((p) => { this[side] = p; this.data = undefined; history.back(); }, side === 'from' ? 'Start' : 'Ziel'));
    },
    async plan() {
      if (!this.to) return this.pick('to');
      this.loading = true; this.error = undefined; redraw(this);
      try {
        for (const side of ['from', 'to']) if (this[side].kind === 'HERE') Object.assign(this[side], await locate());
        const at = (p) => p.stopId ?? `${p.lat},${p.lon}`;
        const q = new URLSearchParams({ fromPlace: at(this.from), toPlace: at(this.to), numItineraries: '4', directModes: 'WALK', maxDirectTime: '7200' });
        if (this.when) q.set('time', new Date(this.when).toISOString());
        if (this.arriveBy) q.set('arriveBy', 'true');
        this.data = await getJson(`${API}v5/plan?${q}`);
        save('routes', remember(load('routes'), { from: this.from, to: this.to }, (r) => `${r.from.name}>${r.to.name}`, 6));
      } catch (e) { this.error = e.message; }
      this.loading = false;
      redraw(this);
    },
    render() {
      const field = (side, label) => button(`${label}: ${this[side]?.name ?? 'wählen …'}`, () => this.pick(side), 'field');
      const when = el('input', { type: 'datetime-local', className: 'field', value: this.when, ariaLabel: 'Zeitpunkt, leer bedeutet jetzt' });
      when.onchange = () => { this.when = when.value; };
      const mode = (arrive, text) => button(text, () => { this.arriveBy = arrive; redraw(this); }, this.arriveBy === arrive ? 'on' : '');
      const options = [
        ...(this.data?.direct ?? []).map((i) => ({ ...i, walkOnly: true })),
        ...(this.data?.itineraries ?? []),
      ];
      return [
        field('from', 'Von'), field('to', 'Nach'),
        el('div', { className: 'chips' }, mode(false, 'Abfahrt'), mode(true, 'Ankunft'),
          button([icon('arrows-sort'), ' Tauschen'], () => { [this.from, this.to] = [this.to ?? this.from, this.to ? this.from : undefined]; this.data = undefined; redraw(this); })),
        when,
        button(this.loading ? 'Suche …' : 'Verbindungen suchen', () => this.plan(), 'btn primary'),
        this.error && el('p', { className: 'late' }, `Route nicht möglich (${this.error}).`),
        this.data && !options.length && el('p', {}, 'Keine Verbindung gefunden.'),
        ...options.map((i) => {
          const rides = i.legs.filter((l) => l.mode !== 'WALK');
          const walk = i.legs.filter((l) => l.mode === 'WALK').reduce((sum, l) => sum + l.duration, 0);
          const lead = el('span', {}, ...(i.walkOnly ? [icon('walk')] : rides.map((l) => badge(l.routeShortName ?? l.mode, l.routeColor ?? ''))));
          return row(lead, `${clock(i.startTime)} – ${clock(i.endTime)}`,
            i.walkOnly ? 'Zu Fuß' : `${i.transfers === 0 ? 'direkt' : i.transfers === 1 ? '1 Umstieg' : `${i.transfers} Umstiege`} · ${Math.round(walk / 60)} min Fußweg`,
            `${Math.round(i.duration / 60)} min`, () => open(itineraryView(i)));
        }),
        !this.data && load('routes').length > 0 && el('h2', {}, 'Letzte Routen'),
        ...(this.data ? [] : load('routes').map((r) => row(icon('history'), `${r.from.name} → ${r.to.name}`, '', '', () => {
          this.from = { ...r.from }; this.to = { ...r.to }; this.plan();
        }))),
      ];
    },
  };
  return view;
}

function itineraryView(itinerary) {
  return {
    title: `${clock(itinerary.startTime)} – ${clock(itinerary.endTime)}`, every: 30000, legs: itinerary.legs,
    async fetch() {
      this.legs = await Promise.all(itinerary.legs.map(async (leg) => leg.tripId
        ? applyTrip(leg, await getJson(`${API}v1/trip?tripId=${encodeURIComponent(leg.tripId)}`)) : leg));
    },
    render() {
      const broken = brokenTransfer(this.legs);
      return [
        status(this),
        broken >= 0 && el('p', { className: 'late' }, 'Achtung: Ein Anschluss klappt voraussichtlich nicht. Bitte neu suchen.'),
        ...this.legs.map((l, i) => {
          const name = (n) => (n === 'START' ? 'Start' : n === 'END' ? 'Ziel' : n);
          if (l.mode === 'WALK') return row(icon('walk'), `${Math.round(l.duration / 60)} min zu Fuß`, `nach ${short(name(l.to.name))}`, l.distance ? `${Math.round(l.distance)} m` : '', () => showRoute([l]));
          return row(badge(l.routeShortName ?? l.mode, l.routeColor ?? ''), `${short(l.from.name)} → ${short(l.to.name)}`,
            ['ab ', ...times(l.scheduledStartTime, l.startTime, l.realTime), ' · an ', ...times(l.scheduledEndTime, l.endTime, l.realTime),
              ` · Richtung ${l.headsign}`, l.cancelled ? ' · fällt aus' : ''],
            '', () => showRoute([l]), l.cancelled || i === broken ? 'late' : '');
        }),
      ];
    },
  };
}

// ---------- Tabs ----------
function nearbyView() {
  return {
    title: 'In der Nähe', every: 30000,
    async fetch() {
      const here = await locate();
      map.easeTo({ center: [here.lon, here.lat], zoom: 16 });
      const d = 0.006;
      const platforms = await getJson(`${API}v1/map/stops?min=${here.lat - d},${here.lon - d * 1.6}&max=${here.lat + d},${here.lon + d * 1.6}`);
      this.stops = groupStops(platforms).map((s) => ({ ...s, meters: distance(here, s) })).sort((a, b) => a.meters - b.meters).slice(0, 8);
    },
    render() {
      const rentals = !position ? [] : Object.entries(PROVIDERS).map(([key, p]) => {
        const near = (features[key] ?? []).filter((f) => f.properties.count !== 0)
          .map((f) => ({ f, meters: distance(position, { lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }) }))
          .sort((a, b) => a.meters - b.meters)[0];
        return near && row(icon(key === 'dott' ? 'scooter-electric' : 'bike'), `${p.what} (${p.label})`, near.f.properties.name ?? 'frei stehend',
          `${walkMinutes(near.meters)} min`, () => { map.easeTo({ center: near.f.geometry.coordinates, zoom: 18 }); open(rentalView(key, near.f.properties)); });
      });
      return [status(this),
        ...(this.stops ?? []).map(({ meters, ...s }) => row(icon('bus-stop'), short(s.name), `${Math.round(meters)} m Luftlinie`, `${walkMinutes(meters)} min`, () => pickPlace({ ...s, kind: 'STOP' }))),
        ...rentals];
    },
  };
}
const favoritesView = () => ({
  title: 'Favoriten',
  render() {
    const list = load('favorites');
    return list.length
      ? list.map((p) => row(icon(p.stopId ? 'bus-stop' : 'map-pin'), p.name, p.area ?? '', '', () => pickPlace(p)))
      : [el('p', {}, 'Noch keine. Tippe bei einer Haltestelle oder einem Ort auf den Stern.')];
  },
});
const moreView = () => ({
  title: 'Mehr',
  render() {
    const theme = localStorage.getItem('theme') ?? 'auto';
    const choose = (value, text) => button(text, () => { localStorage.setItem('theme', value); themeChanged(); redraw(current()); }, theme === value ? 'on' : '');
    const link = (href, text) => el('a', { href, target: '_blank', rel: 'noopener', className: 'btn' }, text);
    const owner = location.hostname.endsWith('.github.io') && location.hostname.split('.')[0];
    return [
      el('h2', {}, 'Darstellung'), el('div', { className: 'chips' }, choose('auto', 'Automatisch'), choose('light', 'Hell'), choose('dark', 'Dunkel')),
      el('h2', {}, 'Netzplan'), link(NETWORK_MAP, 'LVB-Liniennetzplan öffnen'),
      el('h2', {}, 'Meine Daten'), el('p', { className: 'mute' }, 'Favoriten und Verlauf bleiben auf diesem Gerät. Suchen und Routen gehen an Transitous.'),
      button('Verlauf löschen', () => { save('history', []); save('routes', []); }),
      el('h2', {}, 'Info'),
      el('p', {}, 'Inoffizieller Prototyp, nicht von LVB, nextbike oder Dott.'),
      el('p', {}, 'Fahrplan und Echtzeit: Transitous. Karte: OpenFreeMap, © OpenMapTiles, Daten von OpenStreetMap.'),
      link('https://transitous.org/sources/', 'Datenquellen'),
      owner ? link(`https://github.com/${owner}/${location.pathname.split('/')[1]}/issues`, 'Kontakt und Fehler melden')
        : el('p', {}, 'Kontakt: wird vor der Veröffentlichung ergänzt.'),
    ];
  },
});
function rentalView(key, props) {
  const p = PROVIDERS[key];
  return {
    title: props.name ?? `${p.what} (${p.label})`,
    render: () => [
      props.count !== undefined && el('p', {}, `${props.count} Räder verfügbar`),
      props.battery >= 0 && el('p', {}, `Akku ${Math.round(props.battery * (props.battery <= 1 ? 100 : 1))} %`),
      props.range >= 0 && el('p', {}, `Reichweite ca. ${(props.range / 1000).toFixed(1)} km`),
      props.link && el('a', { className: 'btn primary', href: props.link, target: '_blank', rel: 'noopener' }, `Bei ${p.label} öffnen`),
    ],
  };
}

// ---------- Karte ----------
const styleUrl = () => `https://tiles.openfreemap.org/styles/${document.documentElement.dataset.theme === 'dark' ? 'dark' : 'liberty'}`;
const features = {};
let stopFeatures = [];
let routeFeatures = [];
const map = new maplibregl.Map({
  container: 'map', style: styleUrl(), center: [CENTER.lon, CENTER.lat], zoom: 15,
  attributionControl: { compact: true, customAttribution: '<a href="https://transitous.org/sources/">Transitous &amp; Quellen</a> · nextbike · Dott' },
});
const marker = new maplibregl.Marker({ color: '#dc2626' });
geolocate = new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true });
geolocate.on('geolocate', (p) => { position = { lat: p.coords.latitude, lon: p.coords.longitude }; report('geo'); });
geolocate.on('error', () => report('geo', 'Standort nicht verfügbar'));
map.addControl(geolocate, 'bottom-right');

/** Quellen und Ebenen. Läuft nach jedem Stilwechsel erneut. */
function addLayers() {
  if (map.getSource('route')) return;
  const source = (id, data) => map.addSource(id, { type: 'geojson', data: collection(data) });
  source('route', routeFeatures);
  map.addLayer({ id: 'route-edge', type: 'line', source: 'route', filter: ['!', ['get', 'walk']],
    layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 10 } });
  map.addLayer({ id: 'route', type: 'line', source: 'route', filter: ['!', ['get', 'walk']],
    layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 6 } });
  map.addLayer({ id: 'route-walk', type: 'line', source: 'route', filter: ['get', 'walk'],
    paint: { 'line-color': '#2563eb', 'line-width': 5, 'line-dasharray': [1, 1.5] } });
  for (const [name, { color }] of Object.entries(PROVIDERS)) {
    source(name, features[name] ?? []);
    map.addLayer({ id: name, type: 'circle', source: name, minzoom: 13.5, paint: {
      'circle-color': color, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5,
      'circle-radius': ['case', ['has', 'count'], 11, 6], 'circle-opacity': ['case', ['==', ['get', 'count'], 0], 0.35, 1],
    } });
    map.addLayer({ id: `${name}-count`, type: 'symbol', source: name, minzoom: 14, filter: ['has', 'count'],
      layout: { 'text-field': ['to-string', ['get', 'count']], 'text-size': 12, 'text-font': ['Noto Sans Regular'], 'text-allow-overlap': true },
      paint: { 'text-color': '#fff' } });
  }
  source('stops', stopFeatures);
  map.addLayer({ id: 'stops', type: 'circle', source: 'stops', paint: {
    'circle-color': '#0b3b8c', 'circle-radius': 9, 'circle-stroke-color': '#ffd21f', 'circle-stroke-width': 3,
  } });
  document.querySelectorAll('#layers input').forEach(applyLayer);
}
function applyLayer(box) {
  for (const id of [box.value, `${box.value}-count`]) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', box.checked && !(routeFeatures.length && box.value !== 'stops') ? 'visible' : 'none');
  }
}
function showRoute(legs) {
  routeFeatures = (legs ?? []).map((l) => ({
    type: 'Feature', properties: { walk: l.mode === 'WALK', color: /^[0-9a-f]{6}$/i.test(l.routeColor) ? `#${l.routeColor}` : '#7c3aed' },
    geometry: { type: 'LineString', coordinates: decodePolyline(l.legGeometry.points, l.legGeometry.precision) },
  }));
  map.getSource('route')?.setData(collection(routeFeatures));
  document.querySelectorAll('#layers input').forEach(applyLayer);
  const points = routeFeatures.flatMap((f) => f.geometry.coordinates);
  if (!points.length) return;
  const bounds = points.reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds(points[0], points[0]));
  $('sheet').classList.remove('full');
  map.fitBounds(bounds, { padding: { top: 130, bottom: innerHeight * 0.52 + 70, left: 40, right: 40 }, maxZoom: 17 });
}
function themeChanged() {
  window.applyTheme();
  map.setStyle(styleUrl(), { diff: false });
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', themeChanged);
map.on('style.load', addLayers);

let stopRequest = 0;
async function loadStops() {
  const id = ++stopRequest;
  const b = map.getBounds();
  try {
    const platforms = map.getZoom() < 13 ? [] : await getJson(`${API}v1/map/stops?min=${b.getSouth()},${b.getWest()}&max=${b.getNorth()},${b.getEast()}`);
    if (id !== stopRequest) return;
    stopFeatures = groupStops(platforms).map((s) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.lon, s.lat] }, properties: s }));
    map.getSource('stops')?.setData(collection(stopFeatures));
    report('stops');
  } catch (e) { report('stops', `Haltestellen nicht abrufbar (${e.message})`); }
}
async function loadProvider(name) {
  try {
    const urls = feedUrls(await getJson(PROVIDERS[name].url));
    if (name === 'nextbike') {
      const [info, state, free] = await Promise.all(['station_information', 'station_status', 'free_bike_status'].map((f) => getJson(urls[f])));
      features[name] = [...stationFeatures(info, state), ...vehicleFeatures(free, { skipDocked: true })];
    } else {
      // Dott-"Stationen" sind nur Parkflächen, deshalb zählen die Fahrzeuge selbst.
      features[name] = vehicleFeatures(await getJson(urls.free_bike_status));
    }
    map.getSource(name)?.setData(collection(features[name]));
    report(name);
  } catch (e) { report(name, `${PROVIDERS[name].label} nicht abrufbar (${e.message})`); }
}
for (const name of [...Object.keys(PROVIDERS), 'stops']) {
  map.on('click', name, (e) => {
    // Haltestellen liegen oben und gewinnen bei Überlappung.
    if (name !== 'stops' && map.queryRenderedFeatures(e.point, { layers: ['stops'] }).length) return;
    const props = e.features[0].properties;
    open(name === 'stops' ? stopView(props) : rentalView(name, props));
  });
}
map.once('load', () => {
  loadStops();
  Object.keys(PROVIDERS).forEach(loadProvider);
  map.on('moveend', loadStops);
  setInterval(() => { if (!document.hidden) Object.keys(PROVIDERS).forEach(loadProvider); }, 60000);
});

// ---------- Bedienung ----------
const boxes = [...document.querySelectorAll('#layers input')];
const markLayers = () => $('layerbtn').classList.toggle('some', boxes.some((b) => !b.checked));
const hidden = load('hiddenLayers');
boxes.forEach((box) => {
  box.checked = !hidden.includes(box.value);
  box.onchange = () => { applyLayer(box); markLayers(); save('hiddenLayers', boxes.filter((b) => !b.checked).map((b) => b.value)); };
});
markLayers();
const showLayers = (on) => { $('layers').hidden = !on; $('layerbtn').ariaExpanded = String(on); };
$('layerbtn').onclick = () => showLayers($('layers').hidden);
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#layers, #layerbtn')) showLayers(false); });
$('searchbtn').onclick = () => open(searchView(pickPlace));
$('back').onclick = () => history.back();
$('close').onclick = () => { marker.remove(); closeAll(); };
$('grow').onclick = () => $('sheet').classList.toggle('full');
const TABS = { nearby: nearbyView, route: routeView, favorites: favoritesView, more: moreView };
document.querySelectorAll('#tabs button').forEach((b) => {
  b.onclick = () => {
    const show = () => open(Object.assign(TABS[b.dataset.tab](), { tab: b.dataset.tab }));
    if (!stack.length) return show();
    addEventListener('popstate', show, { once: true });
    closeAll();
  };
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
