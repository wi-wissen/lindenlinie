// Reine Datenfunktionen ohne DOM, damit sie mit `node --test` prüfbar sind.

/** Eine Haltestelle je Name aus den Einzelsteigen von Transitous. */
export function groupStops(platforms) {
  const groups = new Map();
  for (const p of platforms) {
    const g = groups.get(p.name) ?? { name: p.name, stopId: p.stopId, lat: 0, lon: 0, n: 0 };
    g.lat += p.lat; g.lon += p.lon; g.n += 1;
    if (p.stopId < g.stopId) g.stopId = p.stopId;
    groups.set(p.name, g);
  }
  return [...groups.values()].map(({ n, ...g }) => ({ ...g, lat: g.lat / n, lon: g.lon / n }));
}

export function toDeparture(entry, now = Date.now()) {
  const p = entry.place;
  const planned = Date.parse(p.scheduledDeparture);
  const actual = Date.parse(p.departure ?? p.scheduledDeparture);
  return {
    tripId: entry.tripId,
    platform: (p.description ?? '').replace(/^Steig\s*/i, ''),
    color: entry.routeColor || '',
    line: [entry.routeShortName, entry.displayName].find((n) => n && n !== '?') || { TRAM: 'Tram', BUS: 'Bus' }[entry.mode] || 'Zug',
    headsign: (entry.headsign || '').replace(/\s+/g, ' '),
    dir: entry.directionId ?? entry.headsign ?? '',
    planned,
    actual,
    inMin: Math.max(0, Math.round((actual - now) / 60000)),
    delayMin: Math.round((actual - planned) / 60000),
    realTime: entry.realTime === true,
    cancelled: entry.cancelled === true || entry.tripCancelled === true,
  };
}

/** GBFS 2.x (nach Sprache gegliedert) und 3.x (ohne Sprache). */
export function feedUrls(discovery) {
  const d = discovery.data;
  const feeds = d.feeds ?? (d.de ?? d.en ?? Object.values(d)[0]).feeds;
  return Object.fromEntries(feeds.map((f) => [f.name, f.url]));
}

const webLink = (uris) => [uris?.web, uris?.android, uris?.ios].find((u) => u?.startsWith('https://'));

const point = (lon, lat, properties) => ({
  type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties,
});

/** Stationen mit aktuellem Bestand. */
export function stationFeatures(information, status) {
  const byId = new Map(status.data.stations.map((s) => [s.station_id, s]));
  return information.data.stations.flatMap((s) => {
    const st = byId.get(s.station_id);
    if (!st || st.is_renting === false || st.is_installed === false) return [];
    return [point(s.lon, s.lat, { name: s.name, count: st.num_bikes_available, link: webLink(s.rental_uris) ?? '' })];
  });
}

/** Frei stehende, buchbare Fahrzeuge. Räder an Stationen zählt schon die Station. */
export function vehicleFeatures(free, { skipDocked = false } = {}) {
  return (free.data.bikes ?? free.data.vehicles)
    .filter((b) => !b.is_disabled && !b.is_reserved && !(skipDocked && b.station_id))
    .map((b) => point(b.lon, b.lat, {
      range: b.current_range_meters ?? -1,
      battery: b.current_fuel_percent ?? -1,
      link: webLink(b.rental_uris) ?? '',
    }));
}

/** Kodierte Polylinie von MOTIS zu [lon, lat]-Paaren. */
export function decodePolyline(text, precision = 6) {
  const out = []; let i = 0, lat = 0, lon = 0;
  const next = () => {
    let shift = 0, result = 0, byte;
    do { byte = text.charCodeAt(i++) - 63; result |= (byte & 31) << shift; shift += 5; } while (byte >= 32);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < text.length) { lat += next(); lon += next(); out.push([lon / 10 ** precision, lat / 10 ** precision]); }
  return out;
}

/** Luftlinie in Metern. */
export function distance(a, b) {
  const rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * 6371000;
}

/** Geschätzte Gehminuten: 80 m je Minute, 30 % Umweg gegenüber der Luftlinie. */
export const walkMinutes = (meters) => Math.max(1, Math.round((meters * 1.3) / 80));

/** Leipzig zuerst, darin Haltestellen vor Orten und Adressen; sonst Reihenfolge des Dienstes. */
export function rankPlaces(results, leipzigFirst = true) {
  const city = (r) => r.areas?.find((a) => a.default)?.name ?? '';
  const inLeipzig = (r) => city(r) === 'Leipzig' || r.areas?.some((a) => a.name === 'Leipzig');
  const type = { STOP: 0, PLACE: 1, ADDRESS: 2 };
  return results
    .map((r, index) => ({ r, index, key: (!leipzigFirst || inLeipzig(r) ? 0 : 10) + (type[r.type] ?? 3) }))
    .sort((a, b) => a.key - b.key || a.index - b.index)
    .map(({ r }) => ({
      kind: r.type, name: r.name, area: city(r), lat: r.lat, lon: r.lon,
      ...(r.type === 'STOP' ? { stopId: r.id } : {}),
    }));
}

const plain = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/stra(ss?e?)?(?![a-z])/g, 'str');
const REGION_METERS = 30000;

/**
 * Suchtreffer ohne Doppelte. Standard ist die Region um `center`;
 * deutschlandweit wird es auf Wunsch oder wenn nur dort etwas zum Text passt.
 * `local` sind Treffer einer Suche mit vorangestelltem "Leipzig". Davon zählt nur, was wirklich passt.
 */
export function searchHits(results, text, center, wide = false, local = []) {
  const words = plain(text).split(/[\s,]+/).filter(Boolean);
  const fits = (p) => words.every((w) => plain(`${p.name} ${p.area}`).includes(w));
  const base = (p) => plain(p.name).replace(/^leipzig,? /, '');
  const all = rankPlaces(results, false);
  const near = rankPlaces([...local.filter((r) => fits({ name: r.name, area: '' })), ...results]).filter((p) => distance(center, p) < REGION_METERS);
  const everywhere = wide || !near.length || (!near.some(fits) && all.some(fits));
  const pool = everywhere ? all : near;
  const kept = [];
  for (const p of [...pool.filter(fits), ...pool.filter((q) => !fits(q))]) {
    const twin = kept.some((k) => base(k) === base(p) && (k.kind === p.kind || k.kind === 'STOP') && distance(k, p) < 400);
    if (!twin) kept.push(p);
  }
  return { hits: kept.slice(0, 15), wide: everywhere };
}

/** Beim Weitermachen: Eine Fahrt, die seit über 30 Minuten vorbei ist, fällt samt allem darüber weg. */
export function dropFinished(views, now) {
  const over = views.findIndex((v) => v.legs && !(Date.parse(v.legs.at(-1).endTime) > now - 30 * 60000));
  return over < 0 ? views : views.slice(0, over);
}

/** Alle Linien einer Haltestelle, getrennt nach Richtung. */
export function lineDirections(departures) {
  const found = new Map();
  for (const d of departures) {
    const key = `${d.line}|${d.dir}`;
    const entry = found.get(key) ?? { line: d.line, dir: d.dir, color: d.color, heads: [] };
    if (d.headsign && !entry.heads.includes(d.headsign)) entry.heads.push(d.headsign);
    found.set(key, entry);
  }
  return [...found.values()].sort((a, b) => a.line.localeCompare(b.line, 'de', { numeric: true }) || String(a.dir).localeCompare(String(b.dir)));
}

/** Gemeinsame Tafel aus mehreren Haltestellen. byStop: stopId → Abfahrten. */
export function monitorDepartures(items, byStop) {
  const rows = new Map();
  for (const item of items) {
    for (const d of byStop.get(item.stop.stopId) ?? []) {
      if (d.line !== item.line || d.dir !== item.dir) continue;
      const key = `${item.stop.stopId}|${d.tripId}`;
      if (!rows.has(key)) rows.set(key, { ...d, stop: item.stop });
    }
  }
  return [...rows.values()].sort((a, b) => a.actual - b.actual);
}

/** Neueste zuerst, ohne Doppelte, begrenzt. */
export const remember = (list, item, key, max = 12) =>
  [item, ...list.filter((other) => key(other) !== key(item))].slice(0, max);

/** Zeiten eines Fahrtabschnitts aus einer frisch geladenen Fahrt übernehmen. */
export function applyTrip(leg, trip) {
  const t = trip.legs[0];
  const stops = [t.from, ...(t.intermediateStops ?? []), t.to];
  const from = stops.findIndex((s) => s.stopId === leg.from.stopId);
  const to = stops.findIndex((s, i) => i > from && s.stopId === leg.to.stopId);
  if (from < 0 || to < 0) return leg;
  return {
    ...leg, realTime: t.realTime, cancelled: t.cancelled || stops[from].cancelled || stops[to].cancelled,
    startTime: stops[from].departure, endTime: stops[to].arrival, intermediateStops: stops.slice(from + 1, to),
  };
}

/** Index des ersten Abschnitts, dessen Anschluss nicht mehr klappt, sonst -1. */
export function brokenTransfer(legs) {
  let ready = 0;
  for (const [i, leg] of legs.entries()) {
    if (leg.mode === 'WALK') { if (ready) ready += Date.parse(leg.endTime) - Date.parse(leg.startTime); continue; }
    if (ready > Date.parse(leg.startTime) || leg.cancelled) return i;
    ready = Date.parse(leg.endTime);
  }
  return -1;
}

/** Nur was Wege wirklich stört: ohne Umzüge, Halteverbote und geringe Einschränkungen. */
export function slimRoadworks(geojson) {
  const items = geojson.features.flatMap(({ geometry, properties: p }) => {
    const note = p.meldung && p.meldung !== 'keine Meldung' ? p.meldung.trim() : '';
    if (!geometry || (!note && (!p.sperrart || p.sperrart === 'geringe Einschränkung'))) return [];
    const [lon, lat] = geometry.coordinates;
    return [{ lon, lat, street: (p.adresse ?? '').trim(), kind: p.sperrart ?? 'Hinweis', reason: p.sparte ?? '', note, from: p.beginn, to: p.ende }];
  });
  return { updated: geojson.features[0]?.properties.fme_tstamp ?? null, items };
}

/** Heute gültige Einträge; `today` als JJJJ-MM-TT. */
export const activeRoadworks = (items, today) => items.filter((r) => (!r.from || r.from <= today) && (!r.to || r.to >= today));

/** Nach Entfernung sortiert, optional nur im Umkreis (Meter). */
export const nearestFirst = (items, here, radius = Infinity) => items
  .map((r) => ({ ...r, meters: distance(here, r) }))
  .filter((r) => r.meters <= radius)
  .sort((a, b) => a.meters - b.meters);

/** Störungsmeldungen, egal ob sie an Halt, Fahrt oder Abschnitt hängen. Ohne Doppelte. */
export function collectAlerts(node, found = new Map()) {
  if (Array.isArray(node)) node.forEach((n) => collectAlerts(n, found));
  else if (node && typeof node === 'object') {
    for (const a of node.alerts ?? []) {
      const title = a.headerText || a.descriptionText;
      if (title) found.set(title, { title, text: a.headerText ? a.descriptionText ?? '' : '' });
    }
    for (const [key, value] of Object.entries(node)) if (key !== 'alerts') collectAlerts(value, found);
  }
  return [...found.values()];
}

/** Datum (JJJJ-MM-TT) und Uhrzeit (HH:MM) in Leipzig, unabhängig von der Zeitzone des Geräts. */
export function berlinParts(ms) {
  const [day, time] = new Date(ms).toLocaleString('sv-SE', { timeZone: 'Europe/Berlin' }).split(' ');
  return { day, time: time.slice(0, 5) };
}
export function berlinToMs(day, time) {
  const wall = Date.parse(`${day}T${time}:00Z`);
  const offsetAt = (ms) => { const p = berlinParts(ms); return Date.parse(`${p.day}T${p.time}:00Z`) - ms; };
  const guess = wall - offsetAt(wall);
  return wall - offsetAt(guess);
}

/** Zum nächsten 5-Minuten-Schritt vor oder zurück. */
export const stepFive = (ms, direction) => {
  const five = 300000;
  return direction > 0 ? (Math.floor(ms / five) + 1) * five : (Math.ceil(ms / five) - 1) * five;
};

/**
 * Suchvorgaben der Reihe nach: erst streng, am Ende ohne Vorlieben.
 * Rollstuhl-Wege sind keine Vorliebe und bleiben immer erhalten.
 */
export function planAttempts({ fewer, lessWalk, wheelchair } = {}) {
  const base = wheelchair ? { pedestrianProfile: 'WHEELCHAIR' } : {};
  const walk = lessWalk ? { maxPreTransitTime: '300', maxPostTransitTime: '300' } : {};
  const attempts = (fewer ? ['0', '1'] : [null]).map((n) => ({ ...base, ...walk, ...(n === null ? {} : { maxTransfers: n }) }));
  return fewer || lessWalk ? [...attempts, base] : attempts;
}

const isRide = (leg) => leg.mode !== 'WALK' && leg.mode !== 'BIKE';

/** Fällige Hinweise: 3 Minuten vor dem Losgehen, 2 Minuten vor jedem Ausstieg. */
export function dueReminders(legs, now) {
  const due = [];
  const start = Date.parse(legs[0].startTime);
  const first = legs.find(isRide);
  if (now >= start - 180000 && now < start + 60000) {
    due.push({ key: 'start', title: 'Gleich losgehen', text: first ? `${first.routeShortName ?? first.mode} ab ${first.from.name.replace(/^Leipzig, /, '')}` : 'Dein Weg beginnt' });
  }
  legs.forEach((leg, i) => {
    const end = Date.parse(leg.endTime);
    if (isRide(leg) && now >= end - 120000 && now < end + 30000) due.push({ key: `out${i}`, title: 'Gleich aussteigen', text: leg.to.name });
  });
  return due;
}

/** Kalendereintrag mit Alarm. Er funktioniert auch, wenn die App geschlossen ist. */
export function toIcs({ title, description, start, end, uid }) {
  const stamp = (t) => new Date(t).toISOString().replace(/[-:]|\.\d+/g, '');
  const text = (s) => s.replace(/([\\;,])/g, '\\$1').replace(/\n/g, '\\n');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Lindenlinie//DE', 'BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${stamp(Date.now())}`,
    `DTSTART:${stamp(start)}`, `DTEND:${stamp(end)}`, `SUMMARY:${text(title)}`, `DESCRIPTION:${text(description)}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT5M', `DESCRIPTION:${text(title)}`, 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
}
