import {
  groupStops, toDeparture, feedUrls, stationFeatures, vehicleFeatures,
  decodePolyline, distance, walkMinutes, searchHits, lineDirections, monitorDepartures, dropFinished, remember, applyTrip, brokenTransfer,
  activeRoadworks, nearestFirst, collectAlerts,
  berlinParts, berlinToMs, stepFive, planAttempts, dueReminders, toIcs,
} from './lib.js';

const API = 'https://api.transitous.org/api/';
const NETWORK_MAP = 'https://www.l.de/digitaler-liniennetzplan';
const PROVIDERS = {
  nextbike: { url: 'https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_le/gbfs.json', color: '#0d9488', label: 'nextbike', what: 'Leihrad' },
  dott: { url: 'https://gbfs.api.ridedott.com/public/v2/leipzig/gbfs.json', color: '#ea580c', label: 'Dott', what: 'E-Scooter' },
};
const REPO = 'github.com/wi-wissen/lindenlinie';
const LVB_NEWS = 'https://www.l.de/baustellen';
const CENTER = { lat: 51.3397, lon: 12.3805 };
const $ = (id) => document.getElementById(id);
const collection = (features) => ({ type: 'FeatureCollection', features });

// ---------- Speicher (bleibt nur auf diesem Gerät) ----------
const load = (key) => { try { return JSON.parse(localStorage.getItem(key)) ?? []; } catch { return []; } };
const save = (key, value) => localStorage.setItem(key, JSON.stringify(value));
const placeKey = (p) => p.stopId ?? `${p.name}|${p.lat.toFixed(4)}`;
const isFavorite = (p) => load('favorites').some((f) => f.name === p.name);
const toggleFavorite = (p) => save('favorites', isFavorite(p) ? load('favorites').filter((f) => f.name !== p.name) : [...load('favorites'), p]);
// "Mein Standort" wird ohne Koordinaten gespeichert und beim Öffnen neu bestimmt.
const plainPlace = (p) => (p.kind === 'HERE' ? { name: p.name, kind: 'HERE' } : p);
const plainRoute = ({ from, to }) => ({ from: plainPlace(from), to: plainPlace(to) });
const routeKey = (r) => [r.from, r.to].map((p) => (p.kind === 'HERE' ? 'HERE' : placeKey(p))).join('>');
const isFavoriteRoute = (r) => load('favoriteRoutes').some((f) => routeKey(f) === routeKey(r));
const toggleFavoriteRoute = (r) => save('favoriteRoutes', isFavoriteRoute(r)
  ? load('favoriteRoutes').filter((f) => routeKey(f) !== routeKey(r)) : [...load('favoriteRoutes'), plainRoute(r)]);
const loadOne = (key) => { const v = load(key); return Array.isArray(v) ? null : v; };
const ANCHORS = { home: ['Zuhause', 'home'], work: ['Arbeit', 'briefcase'] };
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
history.replaceState({ depth: 0 }, ''); // nach dem Neuladen steht hier sonst noch die alte Tiefe
let timer;
const kept = {}; // offene Ansichten je Tab, damit man dort weitermachen kann
const current = () => stack.at(-1);

function draw() {
  const view = current();
  clearInterval(timer);
  $('sheet').hidden = !view;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === (stack[0]?.tab ?? 'nearby'))); // ohne Blatt sieht man die Karte
  // Die letzte Route bleibt im Tab "Route" liegen, egal von wo sie geöffnet wurde.
  const k = stack.findLastIndex((v) => v.plan && v.to);
  if (k >= 0) kept.route = stack.slice(k);
  if (!view) return showRoute();
  $('title').textContent = view.title;
  $('sheet').classList.toggle('full', !!view.full);
  $('grow').hidden = !!view.full; // hier gibt es auf der Karte nichts zu sehen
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
  const { place, route, action } = current() ?? {};
  $('action').hidden = !action;
  if (action) {
    const [symbol, label, run] = action;
    $('action').replaceChildren(icon(symbol)); $('action').ariaLabel = label; $('action').title = label; $('action').onclick = run;
  }
  $('fav').hidden = !place && !route;
  if (!place && !route) return;
  const saved = place ? isFavorite(place) : isFavoriteRoute(route);
  $('fav').replaceChildren(icon(saved ? 'filled-star' : 'star'));
  $('fav').ariaLabel = saved ? 'Favorit entfernen' : 'Als Favorit speichern';
  $('fav').onclick = () => { if (place) toggleFavorite(place); else toggleFavoriteRoute(route); paintStar(); };
}
function redraw(view) {
  if (!view || current() !== view) return;
  if (view.update) return view.update();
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
// Herunterziehen aktualisiert. Als installierte App gibt es dafür nichts vom Browser.
{
  const sheet = $('sheet');
  const pull = $('pull');
  const READY = 64;
  let start = null;
  let way = 0;
  const reset = () => { start = null; way = 0; pull.style.height = ''; pull.classList.remove('ready'); };
  sheet.addEventListener('touchstart', (e) => {
    const view = current();
    const can = (view?.fetch || (view?.plan && view.to)) && sheet.scrollTop <= 0 && e.touches.length === 1 && !e.target.closest('input, select');
    start = can ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
    way = 0;
  }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (!start) return;
    const y = e.touches[0].clientY - start.y;
    if (e.touches.length > 1 || (way === 0 && (y < 0 || Math.abs(e.touches[0].clientX - start.x) > Math.abs(y)))) return reset();
    if (e.cancelable) e.preventDefault();
    way = Math.max(1, y / 2);
    pull.style.height = `${Math.min(way, READY + 12)}px`;
    pull.style.opacity = Math.min(1, way / READY);
    pull.firstElementChild.style.transform = `rotate(${way * 4}deg)`;
    pull.classList.toggle('ready', way >= READY);
  }, { passive: false });
  sheet.addEventListener('touchcancel', reset);
  sheet.addEventListener('touchend', async () => {
    const go = way >= READY;
    reset();
    if (!go) return;
    const view = current();
    pull.classList.add('busy');
    navigator.vibrate?.(15);
    // Kurz sichtbar lassen, auch wenn die Antwort sofort da ist.
    await Promise.all([view.fetch ? refresh() : view.plan(), new Promise((done) => { setTimeout(done, 500); })]);
    pull.classList.remove('busy');
  });
}

function open(view) {
  stack.push(view);
  history.pushState({ depth: stack.length }, '');
  draw();
}
/** Mehrere Ansichten auf einmal wieder öffnen, mit passender Zurück-Taste. */
function enter(views) {
  for (const view of dropFinished(views, Date.now())) {
    stack.push(view);
    history.pushState({ depth: stack.length }, '');
    view.resume?.();
  }
  const place = current()?.place;
  if (place?.lat && place.lon) { marker.setLngLat([place.lon, place.lat]).addTo(map); focusMap([place.lon, place.lat], 16); } else marker.remove();
  draw();
}
const closeAll = () => { if (stack.length) history.go(-stack.length); };
addEventListener('popstate', (e) => { stack.length = Math.min(stack.length, e.state?.depth ?? 0); draw(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
const status = (view) => view.error
  ? el('p', { className: 'late' }, `Nicht abrufbar (${view.error}). `, button('Erneut', refresh))
  : el('p', { className: 'mute' }, view.fetched ? `Stand vor ${Math.round((Date.now() - view.fetched) / 1000)} s` : 'Lade …');

const alertBoxes = (data) => collectAlerts(data).map((a) => el('div', { className: 'alert' }, icon('alert-triangle'),
  el('div', {}, el('strong', {}, a.title), a.text && el('p', {}, a.text))));

// ---------- Baustellen der Stadt (einmal täglich neu) ----------
let roadworks = { updated: null, items: [] };
const germanDate = (iso) => (iso ? iso.split('-').reverse().join('.') : 'offen');
async function loadRoadworks() {
  try {
    const data = await getJson('baustellen.json');
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
    roadworks = { updated: data.updated, items: activeRoadworks(data.items, today) };
    map.getSource('roadworks')?.setData(collection(roadworkFeatures()));
    redraw(current());
    report('roadworks');
  } catch (e) { report('roadworks', `Baustellen nicht abrufbar (${e.message})`); }
}
const roadworkFeatures = () => roadworks.items.map((r, index) => ({
  type: 'Feature', geometry: { type: 'Point', coordinates: [r.lon, r.lat] }, properties: { index, full: r.kind === 'Vollsperrung' },
}));
const roadworkSource = () => el('p', { className: 'mute' }, `Quelle: Stadt Leipzig, Stand ${germanDate(roadworks.updated)}. Ob Bahn oder Bus betroffen sind, steht dort nicht.`);
const roadworkRow = (r) => row(icon('barrier-block'), r.street || 'Ohne Adresse', `${r.kind} · bis ${germanDate(r.to)}`,
  r.meters === undefined ? '' : r.meters < 1000 ? `${Math.round(r.meters)} m` : `${(r.meters / 1000).toFixed(1).replace('.', ',')} km`,
  () => { focusMap([r.lon, r.lat], 17); open(roadworkView(r)); });
const roadworkView = (r) => ({
  title: r.street || 'Baustelle',
  render: () => [
    el('p', {}, el('strong', {}, r.kind), r.reason ? ` · ${r.reason}` : ''),
    r.note && el('p', {}, r.note),
    el('p', {}, `${germanDate(r.from)} bis ${germanDate(r.to)}`), roadworkSource(),
  ],
});
function roadworksView(here, title = 'Baustellen', radius) {
  return {
    title, onlyFull: false,
    render() {
      const all = nearestFirst(roadworks.items, here, radius);
      const list = all.filter((r) => !this.onlyFull || r.kind === 'Vollsperrung');
      return [
        el('div', { className: 'chips' },
          button('Alle', () => { this.onlyFull = false; redraw(this); }, this.onlyFull ? '' : 'on'),
          button('Nur Vollsperrungen', () => { this.onlyFull = true; redraw(this); }, this.onlyFull ? 'on' : '')),
        roadworkSource(),
        el('a', { className: 'btn', href: LVB_NEWS, target: '_blank', rel: 'noopener' }, 'Umleitungen bei der LVB'),
        ...list.slice(0, 60).map(roadworkRow),
        !list.length && el('p', {}, 'Keine Einträge.'),
        list.length > 60 && el('p', { className: 'mute' }, `Die nächsten 60 von ${list.length}. Alle sind auf der Karte.`),
      ];
    },
  };
}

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
function departureRow(d, where = '') {
  const min = Math.round((d.actual - Date.now()) / 60000);
  return row(badge(d.line, d.color), d.headsign,
    [...(d.cancelled ? ['fällt aus'] : times(d.planned, d.actual, d.realTime)), where && ` · ${where}`, d.platform ? ` · Steig ${d.platform}` : ''],
    el('span', { className: d.cancelled || d.delayMin > 1 ? 'late' : d.realTime ? 'live' : 'mute' },
      d.cancelled ? '–' : min < 1 ? 'jetzt' : `${min} min`),
    () => open(tripView(d)), d.cancelled ? 'cancelled' : '');
}
const noLive = (data) => data?.length > 0 && !data.some((t) => t.realTime)
  && el('p', { className: 'alert' }, icon('alert-triangle'), 'Zurzeit kommen hier keine Live-Zeiten an. Du siehst den Fahrplan, Verspätungen fehlen.');
const stopTimes = async (stopId, n) => (await getJson(`${API}v1/stoptimes?stopId=${encodeURIComponent(stopId)}&n=${n}&radius=150`)).stopTimes;

function stopView(stop) {
  const view = {
    title: short(stop.name), place: { ...stop, kind: 'STOP' }, snapshot: () => ({ type: 'stop', stop }), every: 20000, filter: null,
    async fetch() {
      this.data = await stopTimes(stop.stopId, 30);
    },
    render() {
      const all = (this.data ?? []).map((t) => toDeparture(t));
      const lines = [...new Map(lineDirections(all).map((l) => [l.line, l])).values()];
      const actions = el('div', { className: 'grid' },
        button('Route hierhin', () => open(routeView({ to: this.place }))),
        button('Route von hier', () => open(routeView({ from: this.place }))),
        button('In den Monitor', () => open(linesView(this.place))));
      const filters = el('div', { className: 'lines' }, ...lines.map((l) => {
        const b = button(badge(l.line, l.color), () => { this.filter = this.filter === l.line ? null : l.line; redraw(this); },
          this.filter === l.line ? 'on' : this.filter ? 'off' : '');
        b.ariaLabel = `Nur Linie ${l.line}`; b.ariaPressed = String(this.filter === l.line);
        return b;
      }));
      const rows = all.filter((d) => !this.filter || d.line === this.filter).map((d) => departureRow(d));
      const works = nearestFirst(roadworks.items, stop, 300);
      return [actions, filters, ...alertBoxes(this.data), noLive(this.data), status(this),
        works.length > 0 && row(icon('barrier-block'), works.length === 1 ? '1 Baustelle im Umkreis' : `${works.length} Baustellen im Umkreis`, 'bis 300 m um die Haltestelle', '',
          () => open(roadworksView(stop, `Rund um ${short(stop.name)}`, 300))),
        ...rows, this.data && !rows.length && el('p', {}, 'Keine Abfahrten gefunden.')];
    },
  };
  return view;
}

// ---------- Abfahrtsmonitore: eigene Auswahl aus Haltestelle, Linie und Richtung ----------
// Gespeichert als [{ id, name, items: [{ stop, line, dir, color, heads }] }].
const monitors = () => load('monitors');
const itemKey = (i) => `${i.stop.stopId}|${i.line}|${i.dir}`;
function changeMonitor(id, change) {
  save('monitors', monitors().map((m) => (m.id === id ? change(m) : m)));
}
function newMonitor() {
  const taken = monitors().map((m) => m.name);
  let n = 1;
  while (taken.includes(`Monitor ${n}`)) n += 1;
  const monitor = { id: crypto.randomUUID(), name: `Monitor ${n}`, items: [] };
  save('monitors', [...monitors(), monitor]);
  save('monitor', { id: monitor.id });
  return monitor;
}
const chosenMonitor = () => monitors().find((m) => m.id === loadOne('monitor')?.id) ?? monitors()[0];

const addStop = () => open(searchView((p) => open(linesView(p)), 'Haltestelle'));

function monitorView() {
  return {
    title: 'Monitor', full: true, every: 30000,
    get action() { return chosenMonitor() && ['adjustments-horizontal', 'Monitore verwalten', () => open(monitorEditView())]; },
    async fetch() {
      const m = chosenMonitor();
      const ids = [...new Set((m?.items ?? []).map((i) => i.stop.stopId))];
      const lists = await Promise.all(ids.map((id) => stopTimes(id, 80)));
      this.data = lists.flat();
      this.byStop = new Map(ids.map((id, k) => [id, lists[k].map((t) => toDeparture(t))]));
      // Während des Ladens wurde ein anderer Monitor gewählt.
      if (chosenMonitor()?.id !== m?.id) setTimeout(refresh);
    },
    render() {
      const m = chosenMonitor();
      if (!m) {
        return [el('p', {}, 'Stell dir deine eigene Abfahrtstafel zusammen: Wähle eine Haltestelle und tippe die Linien an, die dich interessieren, jeweils mit Richtung.'),
          el('p', { className: 'mute' }, 'Danach öffnet die App immer mit deinem Monitor. Du kannst mehrere anlegen, zum Beispiel für Arbeit und Heimweg.'),
          button([icon('plus'), 'Haltestelle wählen'], addStop, 'wide primary')];
      }
      const choice = el('div', { className: 'chips' }, ...monitors().map((other) => button(other.name, () => {
        save('monitor', { id: other.id }); this.fetched = 0; redraw(this); refresh();
      }, other.id === m.id ? 'on' : '')));
      const ready = m.items.every((i) => this.byStop?.has(i.stop.stopId));
      const rows = ready ? monitorDepartures(m.items, this.byStop).filter((d) => d.actual > Date.now() - 60000) : [];
      const quiet = ready ? m.items.filter((i) => !rows.some((d) => itemKey(d) === itemKey(i))) : [];
      return [monitors().length > 1 && choice,
        m.items.length > 0 && status(this), ...(ready ? alertBoxes(this.data) : []), ready && noLive(this.data),
        !m.items.length && el('p', {}, 'Dieser Monitor ist noch leer.'),
        ...rows.slice(0, 30).map((d) => departureRow(d, short(d.stop.name))),
        ...quiet.map((i) => row(badge(i.line, i.color), i.heads.join(' / '), `${short(i.stop.name)} · keine Abfahrt in nächster Zeit`, '', () => open(stopView(i.stop)))),
        button([icon('plus'), 'Haltestelle oder Linie hinzufügen'], addStop, 'wide')];
    },
  };
}

function monitorEditView() {
  return {
    title: 'Monitore verwalten', full: true,
    render() {
      const m = chosenMonitor();
      if (!m) return [];
      const { id } = m;
      const name = el('input', { className: 'field', value: m.name, ariaLabel: 'Name', maxLength: 30, enterKeyHint: 'done' });
      name.onchange = () => changeMonitor(id, (x) => ({ ...x, name: name.value.trim() || x.name }));
      return [el('div', { className: 'chips' },
        ...monitors().map((x) => button(x.name, () => { save('monitor', { id: x.id }); redraw(this); }, x.id === id ? 'on' : '')),
        button('+ Neu', () => { newMonitor(); redraw(this); })),
      el('h2', {}, 'Name'), name, el('h2', {}, 'Linien'),
        !m.items.length && el('p', {}, 'Noch keine.'),
        ...m.items.map((i) => {
          const remove = button(icon('x'), () => { changeMonitor(id, (x) => ({ ...x, items: x.items.filter((o) => itemKey(o) !== itemKey(i)) })); redraw(this); }, '');
          remove.ariaLabel = `Linie ${i.line} entfernen`;
          return el('div', { className: 'pair' }, row(badge(i.line, i.color), i.heads.join(' / '), short(i.stop.name), '', () => open(linesView(i.stop))), remove);
        }),
        button([icon('plus'), 'Haltestelle oder Linie hinzufügen'], addStop, 'wide'),
        button(`„${m.name}“ löschen`, () => {
          if (!confirm(`"${m.name}" löschen?`)) return;
          save('monitors', monitors().filter((x) => x.id !== id));
          if (monitors().length) redraw(this); else history.back();
        }, 'wide late')];
    },
  };
}

/** Linien und Richtungen einer Haltestelle an- und abwählen. */
function linesView(stop) {
  const { name, stopId, lat, lon } = stop;
  return {
    title: short(name), full: true, every: 3600000,
    async fetch() { this.lines = lineDirections((await stopTimes(stopId, 150)).map((t) => toDeparture(t))); },
    render() {
      const target = chosenMonitor();
      const toggle = (l) => {
        const item = { ...l, stop: { name, stopId, lat, lon } };
        const m = chosenMonitor() ?? newMonitor();
        const has = m.items.some((i) => itemKey(i) === itemKey(item));
        changeMonitor(m.id, (x) => ({ ...x, items: has ? x.items.filter((i) => itemKey(i) !== itemKey(item)) : [...x.items, item] }));
        redraw(this);
      };
      const done = button('Fertig', () => goTab('monitor'), 'wide primary');
      return [
        el('p', {}, 'Welche Linien interessieren dich hier? Tippe die passenden Richtungen an.'),
        monitors().length > 0 && el('div', { className: 'chips' },
          ...monitors().map((m) => button(m.name, () => { save('monitor', { id: m.id }); redraw(this); }, m.id === target.id ? 'on' : '')),
          button('+ Neu', () => { newMonitor(); redraw(this); })),
        !this.lines && status(this),
        ...(this.lines ?? []).map((l) => {
          const on = !!target?.items.some((i) => itemKey(i) === `${stopId}|${l.line}|${l.dir}`);
          const r = row(badge(l.line, l.color), l.heads.join(' / '), '', on ? icon('check') : icon('plus'), () => toggle(l), on ? 'live' : '');
          r.ariaPressed = String(on);
          return r;
        }),
        this.lines && el('p', { className: 'mute' }, 'Hier stehen nur Linien, die demnächst fahren. Nachtbusse findest du abends.'),
        this.lines && done,
      ];
    },
  };
}

function tripView(departure) {
  return {
    title: `${departure.line} → ${departure.headsign}`, every: 30000, snapshot: () => ({ type: 'trip', departure }),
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
      return [...alertBoxes(this.leg), status(this), ...stops.map((s) => {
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
  const stopsOnly = title === 'Haltestelle';
  const view = {
    title, full: true, results: null, wide: false,
    render() {
      if (!this.input) {
        this.input = el('input', { type: 'search', className: 'field', placeholder: 'Haltestelle, Adresse, Ort …', autocomplete: 'off', enterKeyHint: 'search' });
        this.list = el('div'); this.area = el('div', { className: 'seg' });
        this.input.oninput = () => {
          clearTimeout(this.debounce);
          this.debounce = setTimeout(() => this.search(), 300);
        };
        setTimeout(() => this.input.focus());
      }
      this.fill();
      return [this.input, this.area, this.list];
    },
    async search() {
      const text = this.input.value.trim();
      this.abort?.abort();
      if (text.length < 2) { this.results = null; return this.fill(); }
      this.abort = new AbortController();
      // Wer gerade nicht in der Region ist, sucht trotzdem in Leipzig.
      const near = position && (this.wide || distance(position, CENTER) < 30000) ? position : CENTER;
      try {
        const q = new URLSearchParams({ text, language: 'de', place: `${near.lat},${near.lon}`, placeBias: this.wide ? '1' : '20', numResults: '20' });
        // Haltestellen extra abfragen: Sonst verdrängen gleichnamige Orte sie ganz.
        const { signal } = this.abort;
        const ask = (extra) => getJson(`${API}v1/geocode?${new URLSearchParams({ ...Object.fromEntries(q), ...extra })}`, signal);
        // "Körner" findet sonst nur den Ort in Thüringen, nicht die Leipziger Körnerstr.
        const [local, ...lists] = await Promise.all([
          this.wide ? [] : ask({ text: `Leipzig ${text}`, type: 'STOP', placeBias: '1' }), ask({ type: 'STOP' }), stopsOnly ? [] : ask({})]);
        const found = searchHits(lists.flat(), text, CENTER, this.wide, local);
        this.results = found.hits; this.widened = found.wide && !this.wide;
        this.fill();
      } catch (e) {
        if (e.name !== 'AbortError') this.list.replaceChildren(el('p', { className: 'late' }, `Suche nicht möglich (${e.message}).`));
      }
    },
    fill() {
      const range = (wide, text) => button(text, () => { this.wide = wide; this.fill(); this.search(); }, this.wide === wide ? 'on' : '');
      this.area.replaceChildren(range(false, 'Region Leipzig'), range(true, 'Deutschlandweit'));
      const item = (p, lead) => row(icon(lead ?? (p.kind === 'STOP' ? 'bus-stop' : p.kind === 'ADDRESS' ? 'home' : 'map-pin')), p.area === 'Leipzig' ? short(p.name) : p.name,
        [p.kind === 'STOP' ? 'Haltestelle' : p.kind === 'ADDRESS' ? 'Adresse' : p.kind === 'HERE' ? '' : 'Ort', p.area ? ` · ${p.area}` : ''],
        position ? walkText(distance(position, p)) : '', () => { if (p.kind !== 'HERE') rememberPlace(p); onPick(p); });
      if (this.results) return this.list.replaceChildren(...[
        this.widened && this.results.length > 0 && el('p', { className: 'mute' }, 'In der Region gibt es nichts Passendes. Treffer aus ganz Deutschland:'),
        ...this.results.map((p) => item(p)), !this.results.length && el('p', {}, 'Nichts gefunden.')].filter(Boolean));
      const past = load('history').filter((p) => !stopsOnly || p.stopId);
      this.list.replaceChildren(...[
        ['Start', 'Ziel'].includes(title) && row(icon('current-location'), 'Mein Standort', '', '', async () => {
          try { onPick({ ...(await locate()), name: 'Mein Standort', kind: 'HERE' }); } catch (e) { report('geo', e.message); }
        }),
        ...Object.entries(ANCHORS).map(([key, [label, symbol]]) => {
          const p = loadOne(key);
          return ['Start', 'Ziel'].includes(title) && p && row(icon(symbol), label, short(p.name), '', () => onPick(p));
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
    title: place.name, place, snapshot: () => ({ type: 'place', place }),
    render: () => [
      el('p', { className: 'mute' }, place.area ?? ''),
      button('Route hierhin', () => open(routeView({ to: place })), 'btn primary'), ' ',
      button('Route von hier', () => open(routeView({ from: place }))),
    ],
  };
}
function pickPlace(place) {
  focusMap([place.lon, place.lat], 16);
  marker.setLngLat([place.lon, place.lat]).addTo(map);
  open(place.stopId ? stopView(place) : placeView(place));
}

// ---------- Route ----------
function routeView({ from, to } = {}) {
  const QUICK = [[0, 'Jetzt'], [10, 'in 10 min'], [20, 'in 20 min'], [60, 'in 1 Std']];
  const view = {
    title: 'Route', full: true, from: from ?? { name: 'Mein Standort', kind: 'HERE' }, to,
    options: loadOne('options') ?? {},
    arriveBy: false, quick: 0, when: null, // when: Zeitpunkt in ms, null bedeutet jetzt
    run: 0,
    get route() { return this.to ? { from: this.from, to: this.to } : null; },
    get action() { return this.to && ['plus', 'Neue Route', () => this.clear()]; },
    clear() {
      this.run += 1; // eine laufende Suche verwerfen
      Object.assign(this, { from: { name: 'Mein Standort', kind: 'HERE' }, to: undefined, data: undefined, error: undefined, loading: false, arriveBy: false, when: null, quick: 0 });
      delete kept.route;
      this.update();
    },
    snapshot() {
      const { arriveBy, quick, when, data, plannedAt, relaxed } = this;
      return { type: 'route', ...plainRoute({ from: this.from, to: this.to ?? { kind: 'HERE' } }), ...(this.to ? {} : { to: undefined }),
        state: { arriveBy, quick, when, data, plannedAt, relaxed, query: this.query?.toString() } };
    },
    /** Zurück auf dieser Ansicht: Ergebnisse stehen noch da, zu alte werden erneuert. */
    resume() {
      if (this.when && this.when < Date.now() - 30 * 60000) Object.assign(this, { when: null, quick: 0, arriveBy: false, plannedAt: 0 });
      if (this.to && this.data && !this.when && Date.now() - this.plannedAt > 5 * 60000) setTimeout(() => this.plan());
    },

    pick(side) {
      open(searchView((p) => { this[side] = p; this.data = undefined; history.back(); this.plan(); }, side === 'from' ? 'Start' : 'Ziel'));
    },
    setTime(when, quick = null) {
      this.when = when; this.quick = quick;
      this.update();
      clearTimeout(this.debounce);
      this.debounce = setTimeout(() => this.plan(), quick === null ? 500 : 0);
    },
    async plan() {
      if (!this.to) return;
      const run = ++this.run;
      this.loading = true; this.error = undefined; this.update();
      try {
        for (const side of ['from', 'to']) if (this[side].kind === 'HERE') Object.assign(this[side], await locate());
        const at = (p) => p.stopId ?? `${p.lat},${p.lon}`;
        const q = new URLSearchParams({ fromPlace: at(this.from), toPlace: at(this.to), numItineraries: '4', directModes: 'WALK,BIKE', maxDirectTime: '7200' });
        if (this.when) q.set('time', new Date(this.when).toISOString());
        if (this.arriveBy) q.set('arriveBy', 'true');
        let data;
        const attempts = planAttempts(this.options);
        for (const [i, extra] of attempts.entries()) {
          this.query = new URLSearchParams([...q, ...Object.entries(extra)]);
          data = await getJson(`${API}v5/plan?${this.query}`);
          if (run !== this.run) return; // inzwischen wurde neu gesucht
          this.relaxed = i > 0 && i === attempts.length - 1;
          if (data.itineraries.length) break;
        }
        this.data = data; this.plannedAt = Date.now();
        save('routes', remember(load('routes'), plainRoute(this), routeKey, 6));
      } catch (e) {
        if (run !== this.run) return;
        this.error = e.message; this.data = undefined;
      }
      this.loading = false;
      this.update();
    },
    /** Weitere Verbindungen vor oder nach den gezeigten. */
    async more(earlier) {
      const run = this.run;
      const q = new URLSearchParams(this.query);
      q.set('pageCursor', earlier ? this.data.previousPageCursor : this.data.nextPageCursor);
      q.set('maxItineraries', '5');
      this.loadingMore = true; this.update();
      try {
        const page = await getJson(`${API}v5/plan?${q}`);
        if (run !== this.run) return;
        const key = (i) => i.startTime + i.legs.map((l) => l.tripId ?? '').join();
        const known = new Set(this.data.itineraries.map(key));
        const fresh = page.itineraries.filter((i) => !known.has(key(i)));
        this.data.itineraries = earlier ? [...fresh, ...this.data.itineraries] : [...this.data.itineraries, ...fresh];
        if (earlier) this.data.previousPageCursor = page.previousPageCursor; else this.data.nextPageCursor = page.nextPageCursor;
      } catch (e) { if (run === this.run) this.error = e.message; }
      this.loadingMore = false;
      this.update();
    },

    render() {
      if (!this.results) {
        this.optionRow = el('div', { className: 'grid' });
        this.places = el('div'); this.quickRow = el('div', { className: 'grid' }); this.modeRow = el('div', { className: 'seg' }); this.results = el('div');
        this.day = el('select', { ariaLabel: 'Tag' });
        // Eigene Auswahl statt <input type=time>: Das zeigt je nach Gerätesprache AM/PM.
        this.hour = el('select', { ariaLabel: 'Stunde' }); this.minute = el('select', { ariaLabel: 'Minute' });
        const fromFields = () => this.setTime(berlinToMs(this.day.value, `${this.hour.value}:${this.minute.value}`));
        for (const s of [this.day, this.hour, this.minute]) s.onchange = fromFields;
        const step = (direction, label) => {
          const b = button(direction < 0 ? '−5' : '+5', () => this.setTime(stepFive(this.when ?? Date.now(), direction)), '');
          b.ariaLabel = label; return b;
        };
        this.timeRow = el('div', { className: 'time' }, this.day, step(-1, '5 Minuten früher'), el('span', { className: 'clock' }, this.hour, ':', this.minute), step(1, '5 Minuten später'));
        if (this.to && !this.data) setTimeout(() => this.plan());
      }
      this.update();
      return [this.places, this.modeRow, this.quickRow, this.timeRow, this.optionRow, this.results];
    },

    /** Aktualisiert die Teile einzeln, damit die Zeitauswahl den Fokus behält. */
    update() {
      if (current() === this) paintStar();
      const field = (side, label) => button([el('small', {}, label), this[side] ? short(this[side].name) : 'Ziel wählen …'], () => this.pick(side), `field${this[side] ? '' : ' empty'}`);
      const swap = button(icon('arrows-sort'), () => {
        if (!this.to) return;
        [this.from, this.to] = [this.to, this.from]; this.data = undefined; this.plan();
      }, 'swap');
      swap.ariaLabel = 'Start und Ziel tauschen';
      this.places.replaceChildren(el('div', { className: 'places' }, el('div', {}, field('from', 'Von'), field('to', 'Nach')), swap));

      const mode = (arrive, text) => button(text, () => {
        this.arriveBy = arrive;
        // "Ankunft jetzt" ergibt keinen Sinn, deshalb eine sinnvolle Vorgabe.
        if (arrive && !this.when) this.setTime(stepFive(Date.now() + 30 * 60000, 1)); else { this.update(); this.plan(); }
      }, this.arriveBy === arrive ? 'on' : '');
      this.modeRow.replaceChildren(mode(false, 'Abfahrt'), mode(true, 'Ankunft'));
      this.quickRow.replaceChildren(...QUICK.filter(([m]) => m || !this.arriveBy).map(([minutes, text]) =>
        button(text, () => this.setTime(minutes ? Date.now() + minutes * 60000 : null, minutes), this.quick === minutes ? 'on' : '')));

      const shown = berlinParts(this.when ?? Date.now());
      const days = Array.from({ length: 14 }, (_, i) => berlinParts(Date.now() + i * 86400000).day);
      if (!days.includes(shown.day)) days.unshift(shown.day);
      const names = { [berlinParts(Date.now()).day]: 'Heute', [berlinParts(Date.now() + 86400000).day]: 'Morgen' };
      const fill = (select, values, value, text = (v) => v) => {
        select.replaceChildren(...values.map((v) => el('option', { value: v }, text(v))));
        select.value = value;
      };
      const [hour, minute] = shown.time.split(':');
      const two = (n) => String(n).padStart(2, '0');
      const minutes = Array.from({ length: 12 }, (_, i) => two(i * 5));
      fill(this.day, days, shown.day, (d) => names[d]
        ?? new Date(`${d}T12:00:00Z`).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric', timeZone: 'UTC' }));
      fill(this.hour, Array.from({ length: 24 }, (_, i) => two(i)), hour);
      fill(this.minute, minutes.includes(minute) ? minutes : [...minutes, minute].sort(), minute);

      const option = (key, text) => {
        const b = button(text, () => {
          this.options = { ...this.options, [key]: !this.options[key] };
          save('options', this.options); this.update(); this.plan();
        }, this.options[key] ? 'on' : '');
        b.ariaPressed = String(!!this.options[key]);
        return b;
      };
      this.optionRow.replaceChildren(option('fewer', 'Weniger umsteigen'), option('lessWalk', 'Weniger laufen'), option('wheelchair', 'Rollstuhl-Wege'));

      const today = berlinParts(Date.now()).day;
      const dayOf = (t) => { const d = berlinParts(Date.parse(t)).day; return d === today ? '' : `${germanDate(d).slice(0, 6)} · `; };
      const page = (earlier, text) => this.data?.itineraries.length > 0 && (earlier ? this.data.previousPageCursor : this.data.nextPageCursor)
        && button([icon(earlier ? 'chevron-up' : 'chevron-down'), this.loadingMore ? 'Lade …' : text], () => { if (!this.loadingMore) this.more(earlier); }, 'wide');
      const options = [...(this.data?.direct ?? []).map((i) => ({ ...i, only: i.legs.some((l) => l.mode === 'BIKE') ? 'bike' : 'walk' })), ...(this.data?.itineraries ?? [])];
      const inMinutes = (seconds) => Math.round(seconds / 60);
      const show = (i) => () => open(itineraryView(i, this.to));
      const alone = (i) => button([icon(i.only), el('span', {}, el('strong', {}, `${inMinutes(i.duration)} min`),
        el('small', {}, { walk: 'Zu Fuß', bike: 'Mit dem Rad' }[i.only]))], show(i), '');
      const line = (i) => {
        const first = i.legs.find((l) => l.tripId);
        const walk = i.legs.filter((l) => l.mode === 'WALK').reduce((sum, l) => sum + l.duration, 0);
        const chain = i.legs.filter((l) => l.tripId || l.duration >= 60).flatMap((l, k) => [k > 0 && '›',
          ...(l.tripId ? [badge(l.routeShortName ?? l.mode, l.routeColor ?? '')] : [icon('walk'), `${inMinutes(l.duration)} min`])]);
        const wait = Math.round((Date.parse(i.startTime) - Date.now()) / 60000);
        return button([
          el('span', { className: 'head' }, el('span', {}, `${clock(i.startTime)} – ${clock(i.endTime)}`), el('span', {}, `${inMinutes(i.duration)} min`)),
          el('span', { className: 'chain' }, ...chain),
          el('small', {}, dayOf(i.startTime), wait >= 0 && wait < 60 ? `${wait < 1 ? 'jetzt los' : `los in ${wait} min`} · ` : '',
            first ? `ab ${short(first.from.name)} · ` : '',
            `${i.transfers === 0 ? 'direkt' : i.transfers === 1 ? '1 Umstieg' : `${i.transfers} Umstiege`} · ${inMinutes(walk)} min Fußweg`),
        ], show(i), 'trip');
      };
      const solo = options.filter((i) => i.only && !(this.options.wheelchair && i.only === 'bike'));
      this.results.replaceChildren(...[
        this.loading && el('p', { className: 'mute' }, 'Suche Verbindungen …'),
        this.error && el('p', { className: 'late' }, `Route nicht möglich (${this.error}). `, button('Erneut', () => this.plan())),
        this.data && !this.data.itineraries.length && el('p', {}, 'Keine Verbindung mit Bahn oder Bus gefunden.'),
        this.data && this.relaxed && el('p', { className: 'mute' }, 'Mit deinen Vorgaben gibt es nichts, deshalb siehst du alle Verbindungen.'),
        this.data && this.options.wheelchair && el('p', { className: 'mute' }, 'Nur die Fußwege sind für Rollstühle berechnet. Ob Fahrzeug und Haltestelle barrierefrei sind, steht nicht verlässlich in den Daten.'),
        solo.length > 0 && el('h2', {}, 'Ohne Bahn und Bus'),
        solo.length > 0 && el('div', { className: 'alone' }, ...solo.map(alone)),
        this.data?.itineraries.length > 0 && el('h2', {}, 'Mit Bahn und Bus'),
        page(true, 'Früher'),
        ...options.filter((i) => !i.only).map((i) => line(i)),
        page(false, 'Später'),
      ].filter(Boolean));
      const recent = [
        !this.to && el('div', { className: 'chips' }, ...Object.entries(ANCHORS).map(([key, [label, symbol]]) => {
          const p = loadOne(key);
          return p && button([icon(symbol), ` ${label}`], () => { this.to = { ...p }; this.plan(); });
        }).filter(Boolean)),
        !this.data && !this.loading && load('routes').length > 0 && el('h2', {}, 'Letzte Routen'),
        ...(this.data || this.loading ? [] : load('routes').map((r) => row(icon('history'), `${short(r.from.name)} → ${short(r.to.name)}`, '', '', () => {
          this.from = { ...r.from }; this.to = { ...r.to }; this.plan();
        }))),
      ];
      this.results.append(...recent.filter(Boolean));
      this.results.classList.toggle('busy', !!this.loading);
    },
  };
  return view;
}

function itineraryView(itinerary, target) {
  const goal = short(target?.name ?? itinerary.legs.at(-1).to.name);
  const summary = (legs) => {
    const rides = legs.filter((l) => l.tripId).map((l) => `${l.routeShortName ?? l.mode} ab ${short(l.from.name)} ${clock(l.startTime)}`);
    return `Ich bin um ${clock(legs.at(-1).endTime)} da: ${goal}.${rides.length ? ` ${rides.join(', ')}.` : ''}`;
  };
  return {
    title: `${clock(itinerary.startTime)} – ${clock(itinerary.endTime)}`, every: 30000, legs: itinerary.legs, unfolded: new Set(),
    snapshot() { return { type: 'itinerary', itinerary: { ...itinerary, legs: this.legs }, target: target && plainPlace(target) }; },
    async fetch() { this.legs = await refreshLegs(this.legs); },
    render() {
      const { legs } = this;
      const broken = brokenTransfer(legs);
      const place = (n, fallback) => (n === 'START' || n === 'END' ? fallback : short(n));
      const track = (s) => { const t = s.track ?? s.description?.replace(/^Steig\s*/i, ''); return t ? `Steig ${t}` : ''; };
      const share = async () => {
        const text = summary(legs);
        try {
          if (navigator.share) await navigator.share({ text });
          else { await navigator.clipboard.writeText(text); report('share', 'Text kopiert'); setTimeout(() => report('share'), 3000); }
        } catch (e) { if (e.name !== 'AbortError') report('share', 'Teilen nicht möglich'); }
      };
      const calendar = () => {
        const ics = toIcs({ title: `Losgehen: ${goal}`, description: summary(legs), start: legs[0].startTime, end: legs.at(-1).endTime, uid: `${crypto.randomUUID()}@lindenlinie` });
        const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
        el('a', { href: url, download: 'verbindung.ics' }).click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      };
      return [
        el('div', { className: 'grid' },
          button([icon('bell'), tracked?.view === this ? ' Aus' : ' Erinnern'], () => { if (tracked?.view === this) stopTracking(); else startTracking(this, goal); redraw(this); }),
          button([icon('share'), ' Teilen'], share), button([icon('calendar-plus'), ' Kalender'], calendar)),
        ...alertBoxes(legs), status(this),
        broken >= 0 && el('p', { className: 'late' }, 'Achtung: Ein Anschluss klappt voraussichtlich nicht. Bitte neu suchen.'),
        ...legs.flatMap((l, i) => {
          if (!l.tripId) {
            return [row(icon(l.mode === 'BIKE' ? 'bike' : 'walk'), `${Math.round(l.duration / 60)} min ${l.mode === 'BIKE' ? 'mit dem Rad' : 'zu Fuß'}`,
              `nach ${place(l.to.name, goal)}`, l.distance ? `${Math.round(l.distance)} m` : '', () => showRoute([l]))];
          }
          const between = l.intermediateStops ?? [];
          const fold = el('details', { open: this.unfolded.has(i) },
            el('summary', {}, between.length === 1 ? '1 Zwischenhalt' : `${between.length} Zwischenhalte`),
            ...between.map((s) => el('p', {}, el('span', {}, short(s.name)), el('span', {}, clock(s.departure ?? s.arrival)))));
          fold.ontoggle = () => { if (fold.open) this.unfolded.add(i); else this.unfolded.delete(i); };
          const join = (...parts) => parts.filter(Boolean).join(' · ');
          return [row(badge(l.routeShortName ?? l.mode, l.routeColor ?? ''), `Richtung ${l.headsign}`,
            [el('span', { className: 'stopline' }, 'ab ', ...times(l.scheduledStartTime, l.startTime, l.realTime), ` · ${join(short(l.from.name), track(l.from))}`), el('br'),
              el('span', { className: 'stopline' }, 'an ', ...times(l.scheduledEndTime, l.endTime, l.realTime), ` · ${join(short(l.to.name), track(l.to))}`),
              l.cancelled ? el('strong', { className: 'late' }, ' fällt aus') : null].filter(Boolean),
            '', () => showRoute([l]), l.cancelled || i === broken ? 'late' : ''), between.length > 0 && fold];
        }),
      ];
    },
  };
}
const refreshLegs = (legs) => Promise.all(legs.map(async (leg) => (leg.tripId
  ? applyTrip(leg, await getJson(`${API}v1/trip?tripId=${encodeURIComponent(leg.tripId)}`)) : leg)));

// ---------- Erinnerung, solange die App offen ist ----------
let tracked = null;
async function startTracking(view, goal) {
  stopTracking();
  tracked = { view, goal, legs: view.legs, sent: new Set(), checked: Date.now() };
  tracked.timer = setInterval(checkTracking, 10000);
  checkTracking();
  try { if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission(); } catch { /* geht auch ohne */ }
  keepAwake();
}
async function keepAwake() {
  try { if (tracked && !tracked.lock && navigator.wakeLock) {
    const mine = tracked;
    mine.lock = await navigator.wakeLock.request('screen');
    mine.lock.onrelease = () => { mine.lock = null; };
    if (tracked !== mine) mine.lock.release();
  } } catch { /* z. B. Energiesparmodus */ }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { keepAwake(); checkTracking(); } });
function stopTracking() {
  clearInterval(tracked?.timer);
  tracked?.lock?.release();
  tracked = null;
  $('tracking').hidden = true;
}
async function checkTracking() {
  const mine = tracked;
  if (!mine) return;
  if (Date.now() - mine.checked > 45000) {
    mine.checked = Date.now();
    try { mine.legs = await refreshLegs(mine.legs); } catch { /* mit den letzten Zeiten weiter */ }
    if (tracked !== mine) return;
  }
  if (Date.now() > Date.parse(mine.legs.at(-1).endTime) + 120000) return stopTracking();
  for (const r of dueReminders(mine.legs, Date.now())) {
    if (mine.sent.has(r.key)) continue;
    mine.sent.add(r.key); mine.last = r;
    navigator.vibrate?.([300, 150, 300]);
    if ('Notification' in window && Notification.permission === 'granted') {
      navigator.serviceWorker?.getRegistration().then((reg) => reg?.showNotification(r.title, { body: short(r.text), icon: 'icon-192.png', tag: r.key }));
    }
  }
  const start = Date.parse(mine.legs[0].startTime);
  const stop = button('Aus', () => { stopTracking(); redraw(current()); }, '');
  $('tracking').replaceChildren(icon('bell'), el('div', {}, mine.last ? el('strong', {}, `${mine.last.title}: ${short(mine.last.text)}`)
    : start > Date.now() ? `Losgehen um ${clock(start)} nach ${mine.goal}. App bitte offen lassen.` : `Unterwegs nach ${mine.goal}, an ${clock(mine.legs.at(-1).endTime)}`), stop);
  $('tracking').hidden = false;
}

// ---------- Tabs ----------
function nearbyView() {
  return {
    title: 'In der Nähe', every: 30000,
    async fetch() {
      const here = await locate();
      if (!this.focused) focusMap([here.lon, here.lat], 16); // nur beim Öffnen, sonst springt die Karte
      this.focused = true;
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
          `${walkMinutes(near.meters)} min`, () => { focusMap(near.f.geometry.coordinates, 18); open(rentalView(key, near.f.properties)); });
      });
      return [status(this),
        ...(this.stops ?? []).map(({ meters, ...s }) => row(icon('bus-stop'), short(s.name), `${Math.round(meters)} m Luftlinie`, `${walkMinutes(meters)} min`, () => pickPlace({ ...s, kind: 'STOP' }))),
        ...rentals];
    },
  };
}
const favoritesView = () => ({
  title: 'Favoriten', full: true,
  render() {
    const list = load('favorites');
    const routes = load('favoriteRoutes');
    const anchors = Object.entries(ANCHORS).map(([key, [label, symbol]]) => {
      const p = loadOne(key);
      const choose = () => open(searchView((picked) => { save(key, plainPlace(picked)); history.back(); }, `${label} festlegen`));
      if (!p) return row(icon(symbol), label, 'Adresse festlegen', '', choose);
      const edit = button(icon('pencil'), choose, '');
      edit.ariaLabel = `${label} ändern`;
      return el('div', { className: 'pair' }, row(icon(symbol), label, `Route nach ${short(p.name)}`, '', () => open(routeView({ to: { ...p } }))), edit);
    });
    return list.length || routes.length
      ? [...anchors, routes.length > 0 && el('h2', {}, 'Routen'),
        ...routes.map((r) => row(icon('route'), `${short(r.from.name)} → ${short(r.to.name)}`, 'Verbindungen ab jetzt', '',
          () => open(routeView({ from: { ...r.from }, to: { ...r.to } })))),
        list.length > 0 && el('h2', {}, 'Orte und Haltestellen'),
        ...list.map((p) => row(icon(p.stopId ? 'bus-stop' : 'map-pin'), p.name, p.area ?? '', '', () => pickPlace(p)))]
      : [...anchors, el('p', {}, 'Noch keine weiteren. Tippe bei einer Haltestelle, einem Ort oder einer Route auf den Stern.')];
  },
});
const moreView = () => ({
  title: 'Mehr', full: true,
  render() {
    const theme = localStorage.getItem('theme') ?? 'auto';
    const mapTheme = localStorage.getItem('mapTheme') ?? 'auto';
    const chooser = (key, now) => (value, text) => button(text, () => { localStorage.setItem(key, value); themeChanged(); redraw(current()); }, now === value ? 'on' : '');
    const choose = chooser('theme', theme);
    const chooseMap = chooser('mapTheme', mapTheme);
    const link = (href, text) => el('a', { href, target: '_blank', rel: 'noopener', className: 'btn' }, text);
    return [
      el('h2', {}, 'Oberfläche'), el('div', { className: 'grid' }, choose('auto', 'Wie das Gerät'), choose('light', 'Hell'), choose('dark', 'Dunkel')),
      el('h2', {}, 'Karte'), el('div', { className: 'grid' }, chooseMap('auto', 'Wie Oberfläche'), chooseMap('light', 'Immer hell'), chooseMap('dark', 'Immer dunkel')),
      el('h2', {}, 'Verkehrslage'), row(icon('barrier-block'), 'Baustellen und Sperrungen', `${roadworks.items.length} aktuell in Leipzig`, '', () => open(roadworksView(position ?? CENTER))),
      el('h2', {}, 'Netzplan'), link(NETWORK_MAP, 'LVB-Liniennetzplan öffnen'),
      el('h2', {}, 'Meine Daten'), el('p', { className: 'mute' }, 'Favoriten und Verlauf bleiben auf diesem Gerät. Suchen und Routen gehen an Transitous.'),
      button('Verlauf löschen', () => { save('history', []); save('routes', []); localStorage.removeItem('session'); delete kept.route; }),
      el('p', { className: 'mute' }, 'Tipp: Drücke lange auf die Karte, um eine Route zu einem beliebigen Punkt zu suchen.'),
      el('h2', {}, 'Info'),
      el('p', {}, 'Inoffizieller Prototyp, nicht von LVB, nextbike oder Dott.'),
      el('p', {}, 'Fahrplan und Echtzeit: Transitous. Karte: OpenFreeMap, © OpenMapTiles, Daten von OpenStreetMap.'),
      el('p', {}, 'Baustellen: Stadt Leipzig, Verkehrsraumeinschränkungen, gefiltert, ', el('a', { href: 'https://www.govdata.de/dl-de/by-2-0', target: '_blank', rel: 'noopener' }, 'Datenlizenz Deutschland Namensnennung 2.0'), '.'),
      link('https://opendata.leipzig.de/dataset/verkehrsraumeinschrankungen-punkte-stadt-leipzig', 'Baustellen-Datensatz'),
      link('https://transitous.org/sources/', 'Datenquellen'),
      el('h2', {}, 'Quelltext und Kontakt'),
      el('p', {}, 'Fehler und Wünsche gern dort unter „Issues“: ', el('a', { href: `https://${REPO}`, target: '_blank', rel: 'noopener' }, REPO)),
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
      props.range >= 0 && el('p', {}, `Reichweite ca. ${(props.range / 1000).toFixed(1).replace('.', ',')} km`),
      props.link && el('a', { className: 'btn primary', href: props.link, target: '_blank', rel: 'noopener' }, `Bei ${p.label} öffnen`),
    ],
  };
}

// ---------- Karte ----------
const mapIsDark = () => {
  const choice = localStorage.getItem('mapTheme') ?? 'auto';
  return choice === 'auto' ? document.documentElement.dataset.theme === 'dark' : choice === 'dark';
};
const styleUrl = () => `https://tiles.openfreemap.org/styles/${mapIsDark() ? 'dark' : 'liberty'}`;
let shownStyle = styleUrl();
const features = {};
let stopFeatures = [];
let routeFeatures = [];
const map = new maplibregl.Map({
  container: 'map', style: styleUrl(), center: [CENTER.lon, CENTER.lat], zoom: 15,
  attributionControl: false,
});
map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: '<a href="https://transitous.org/sources/">Transitous &amp; Quellen</a> · nextbike · Dott · Stadt Leipzig' }), 'bottom-left'); // rechts unten gehört dem Ortungsknopf
const marker = new maplibregl.Marker({ color: '#dc2626' });
geolocate = new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true, maximumAge: 30000, timeout: 12000 }, trackUserLocation: true });
geolocate.on('geolocate', (p) => { position = { lat: p.coords.latitude, lon: p.coords.longitude }; report('geo'); });
geolocate.on('error', () => report('geo', 'Standort nicht verfügbar'));
// Der Punkt folgt jeder Messung, der Kartenausschnitt erst ab 100 m. Sonst wackelt die Karte beim Orten.
let cameraAt = null;
geolocate._updateCamera = (p) => { // interne Methode der mitgelieferten MapLibre-Version
  const here = { lat: p.coords.latitude, lon: p.coords.longitude };
  if (cameraAt && distance(cameraAt, here) < 100) return;
  cameraAt = here;
  map.easeTo({ center: [here.lon, here.lat], zoom: Math.max(map.getZoom(), 15), offset: [0, $('sheet').hidden ? 0 : -innerHeight * 0.22] }, { geolocateSource: true });
};
// Karte selbst verschoben: Der nächste Tipp auf den Knopf holt sie wieder zurück.
geolocate.on('trackuserlocationend', () => { cameraAt = null; });
map.addControl(geolocate, 'bottom-right');

/** Zeigt einen Punkt im freien Kartenteil oberhalb des Infoblatts. */
const focusMap = (center, zoom) => map.easeTo({ center, zoom, offset: [0, -innerHeight * 0.22] });

/** Quellen und Ebenen. Läuft nach jedem Stilwechsel erneut. */
function addLayers() {
  if (map.getSource('route')) return;
  // Unsere Haltestellen ersetzen die der Grundkarte, sonst stehen zwei leicht versetzt nebeneinander.
  for (const { id, filter, 'source-layer': layer } of map.getStyle().layers) {
    if (layer === 'poi') map.setFilter(id, ['all', filter ?? true, ['!', ['in', ['get', 'class'], ['literal', ['bus', 'rail', 'railway']]]]]);
  }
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
  source('roadworks', roadworkFeatures());
  map.addLayer({ id: 'roadworks', type: 'circle', source: 'roadworks', minzoom: 12.5, paint: {
    'circle-color': ['case', ['get', 'full'], '#dc2626', '#f59e0b'], 'circle-radius': 9, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } });
  map.addLayer({ id: 'roadworks-count', type: 'symbol', source: 'roadworks', minzoom: 12.5,
    layout: { 'text-field': '!', 'text-size': 14, 'text-font': ['Noto Sans Regular'], 'text-allow-overlap': true },
    paint: { 'text-color': '#fff', 'text-halo-color': '#fff', 'text-halo-width': 0.7 } });
  source('stops', stopFeatures);
  map.addLayer({ id: 'stops', type: 'circle', source: 'stops', paint: {
    'circle-color': '#0b3b8c', 'circle-radius': 9, 'circle-stroke-color': '#ffd21f', 'circle-stroke-width': 3,
  } });
  map.addLayer({ id: 'stops-count', type: 'symbol', source: 'stops', minzoom: 15, layout: {
    'text-field': ['get', 'label'], 'text-size': 12, 'text-font': ['Noto Sans Regular'], 'text-offset': [0, 1.2], 'text-anchor': 'top', 'text-max-width': 9 },
  paint: { 'text-color': mapIsDark() ? '#fff' : '#0b3b8c', 'text-halo-color': mapIsDark() ? '#000' : '#fff', 'text-halo-width': 1.5 } });
  document.querySelectorAll('#layers input').forEach(applyLayer);
}
function applyLayer(box) {
  for (const id of [box.value, `${box.value}-count`]) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', box.checked && !(routeFeatures.length && box.value in PROVIDERS) ? 'visible' : 'none');
  }
}
function showRoute(legs) {
  routeFeatures = (legs ?? []).map((l) => ({
    type: 'Feature', properties: { walk: l.mode === 'WALK', color: /^[0-9a-f]{6}$/i.test(l.routeColor) ? `#${l.routeColor}` : l.mode === 'BIKE' ? '#0d9488' : '#7c3aed' },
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
  if (shownStyle === styleUrl()) return;
  shownStyle = styleUrl();
  map.setStyle(shownStyle, { diff: false });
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
    stopFeatures = groupStops(platforms).map((s) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.lon, s.lat] }, properties: { ...s, label: short(s.name) } }));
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
for (const name of [...Object.keys(PROVIDERS), 'roadworks', 'stops']) {
  map.on('click', name, (e) => {
    // Die oberste Ebene gewinnt bei Überlappung.
    const above = name === 'stops' ? [] : name === 'roadworks' ? ['stops'] : ['stops', 'roadworks'];
    if (above.length && map.queryRenderedFeatures(e.point, { layers: above }).length) return;
    const props = e.features[0].properties;
    open(name === 'stops' ? stopView({ name: props.name, stopId: props.stopId, lat: props.lat, lon: props.lon }) : name === 'roadworks' ? roadworkView(roadworks.items[props.index]) : rentalView(name, props));
  });
}
// Langes Drücken (oder Rechtsklick) wählt einen beliebigen Punkt.
async function pickPoint({ lng: lon, lat }) {
  const place = { name: 'Punkt auf der Karte', kind: 'POINT', lat, lon };
  navigator.vibrate?.(30);
  marker.setLngLat([lon, lat]).addTo(map);
  focusMap([lon, lat], Math.max(map.getZoom(), 15));
  const view = placeView(place);
  open(view);
  try {
    const [hit] = await getJson(`${API}v1/reverse-geocode?place=${lat},${lon}&language=de`);
    if (!hit) return;
    // Bleibt genau der gewählte Punkt, nur mit lesbarem Namen.
    place.name = `Nahe ${hit.name}`;
    view.title = place.name;
    if (current() === view) { $('title').textContent = view.title; redraw(view); }
  } catch { /* Name ist nur ein Zusatz */ }
}
let press;
const endPress = () => clearTimeout(press);
map.on('touchstart', (e) => {
  endPress();
  if (e.originalEvent.touches.length === 1) press = setTimeout(() => {
    // Sonst trifft das Loslassen den Knopf, der gerade unter dem Finger erschienen ist.
    document.addEventListener('touchend', (up) => up.preventDefault(), { once: true, capture: true, passive: false });
    pickPoint(e.lngLat);
  }, 550);
});
for (const type of ['touchend', 'touchcancel', 'touchmove', 'movestart']) map.on(type, endPress);
map.on('contextmenu', (e) => { if (!('ontouchstart' in window)) pickPoint(e.lngLat); });

map.once('load', () => {
  // Quellen anfangs lesbar, dann auf dem Handy eingeklappt hinter dem "i".
  if (innerWidth < 640) setTimeout(() => {
    const box = document.querySelector('.maplibregl-ctrl-attrib');
    box?.classList.remove('maplibregl-compact-show'); box?.removeAttribute('open');
  }, 5000);
  loadStops();
  loadRoadworks();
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
const TABS = { monitor: monitorView, nearby: nearbyView, route: routeView, favorites: favoritesView, more: moreView };
function goTab(tab) {
  const here = stack[0]?.tab;
  // Nochmal auf den offenen Tab getippt: zurück auf dessen erste Seite.
  if (here === tab) { if (stack.length > 1) history.go(1 - stack.length); return; }
  if (stack.length) {
    const k = stack.findIndex((v) => v.plan && v.to); // Routen liegen im Tab "Route"
    kept[here ?? 'nearby'] = here === 'route' ? kept.route : k < 0 ? stack.slice() : stack.slice(0, k);
  }
  const show = () => {
    const views = kept[tab]?.length ? kept[tab] : [TABS[tab]()];
    // Vom Karten-Tab aus geöffnete Orte haben selbst keinen Tab, dort soll es so bleiben.
    if (tab !== 'nearby' || !kept.nearby?.length) views[0].tab = tab;
    enter(views);
  };
  if (!stack.length) return show();
  addEventListener('popstate', show, { once: true });
  closeAll();
}
document.querySelectorAll('#tabs button').forEach((b) => { b.onclick = () => goTab(b.dataset.tab); });

// ---------- Weitermachen nach dem Neustart ----------
const VIEWS = {
  stop: (s) => stopView(s.stop),
  trip: (s) => tripView(s.departure),
  place: (s) => placeView(s.place),
  itinerary: (s) => itineraryView(s.itinerary, s.target),
  route: (s) => Object.assign(routeView(s), s.state, { query: s.state.query && new URLSearchParams(s.state.query) }),
};
/** Ansichten als Daten. Suchfelder und Auswahllisten werden nicht gemerkt, dort endet die Reihe. */
function pack(views = []) {
  const packed = views.map((v) => ({ tab: v.tab, ...(v.snapshot?.() ?? (v.tab ? {} : { type: null })) }));
  const end = packed.findIndex((p) => p.type === null);
  return end < 0 ? packed : packed.slice(0, end);
}
const unpack = (list) => list.map((s) => Object.assign(s.type ? VIEWS[s.type](s) : TABS[s.tab](), s.tab && { tab: s.tab }));
function saveSession() {
  const session = { open: pack(stack), route: pack(kept.route) };
  try { save('session', session); } catch {
    // Speicher voll: lieber ohne die Trefferlisten.
    const slim = (list) => list.map((s) => (s.type === 'route' ? { ...s, state: { ...s.state, data: undefined } } : s));
    try { save('session', { open: slim(session.open), route: slim(session.route) }); } catch { localStorage.removeItem('session'); }
  }
}
addEventListener('pagehide', saveSession);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveSession(); });

try {
  const session = loadOne('session');
  if (session?.route?.length) kept.route = unpack(session.route);
  if (session?.open.length) enter(unpack(session.open));
  // Neu hier? Dann zuerst die Karte. Mit Monitor geht es dort los.
  else if (!session && monitors().some((m) => m.items.length)) goTab('monitor');
} catch (e) {
  // Ein unlesbarer Stand darf den Start nie verhindern.
  console.warn('Letzter Stand nicht lesbar', e);
  localStorage.removeItem('session');
  stack = []; delete kept.route; draw();
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
