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
    line: entry.routeShortName || entry.displayName || '?',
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
