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
    headsign: entry.headsign || '',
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
export function rankPlaces(results) {
  const city = (r) => r.areas?.find((a) => a.default)?.name ?? '';
  const inLeipzig = (r) => city(r) === 'Leipzig' || r.areas?.some((a) => a.name === 'Leipzig');
  const type = { STOP: 0, PLACE: 1, ADDRESS: 2 };
  return results
    .map((r, index) => ({ r, index, key: (inLeipzig(r) ? 0 : 10) + (type[r.type] ?? 3) }))
    .sort((a, b) => a.key - b.key || a.index - b.index)
    .map(({ r }) => ({
      kind: r.type, name: r.name, area: city(r), lat: r.lat, lon: r.lon,
      ...(r.type === 'STOP' ? { stopId: r.id } : {}),
    }));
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
    startTime: stops[from].departure, endTime: stops[to].arrival,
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
