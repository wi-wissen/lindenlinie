import test from 'node:test';
import assert from 'node:assert/strict';
import {
  groupStops, toDeparture, feedUrls, stationFeatures, vehicleFeatures,
  decodePolyline, distance, walkMinutes, rankPlaces, remember, applyTrip, brokenTransfer,
  slimRoadworks, activeRoadworks, nearestFirst, collectAlerts,
  berlinParts, berlinToMs, stepFive, planAttempts, searchHits, lineDirections, monitorDepartures, dropFinished, dueReminders, toIcs,
} from '../public/lib.js';

test('Steige werden je Haltestelle zusammengefasst', () => {
  const [s, ...rest] = groupStops([
    { name: 'A', stopId: 'x::02', lat: 2, lon: 4 }, { name: 'A', stopId: 'x::01', lat: 4, lon: 8 }]);
  assert.equal(rest.length, 0);
  assert.deepEqual(s, { name: 'A', stopId: 'x::01', lat: 3, lon: 6 });
});

test('Verspätung, Ausfall und fehlende Echtzeit', () => {
  const now = Date.parse('2026-01-01T10:00:00Z');
  const d = toDeparture({ routeShortName: '7', realTime: true,
    place: { scheduledDeparture: '2026-01-01T10:05:00Z', departure: '2026-01-01T10:11:00Z' } }, now);
  assert.deepEqual([d.inMin, d.delayMin, d.realTime, d.cancelled], [11, 6, true, false]);
  const p = toDeparture({ tripCancelled: true, place: { scheduledDeparture: '2026-01-01T09:59:00Z' } }, now);
  assert.deepEqual([p.inMin, p.delayMin, p.realTime, p.cancelled], [0, 0, false, true]);
});

test('GBFS 2 und 3', () => {
  const feeds = [{ name: 'a', url: 'u' }];
  assert.deepEqual(feedUrls({ data: { en: { feeds } } }), { a: 'u' });
  assert.deepEqual(feedUrls({ data: { feeds } }), { a: 'u' });
});

test('Stationen ohne Verleih und gesperrte Räder fehlen', () => {
  const info = { data: { stations: [{ station_id: '1', name: 'S', lat: 1, lon: 2 }, { station_id: '2', name: 'T', lat: 1, lon: 2 }] } };
  const status = { data: { stations: [{ station_id: '1', num_bikes_available: 3 }, { station_id: '2', is_renting: false }] } };
  assert.equal(stationFeatures(info, status).length, 1);
  const free = { data: { bikes: [{ lat: 1, lon: 2 }, { lat: 1, lon: 2, station_id: '1' }, { lat: 1, lon: 2, is_reserved: true },
    { lat: 1, lon: 2, is_disabled: true, rental_uris: {} }] } };
  assert.equal(vehicleFeatures(free, { skipDocked: true }).length, 1);
  assert.equal(vehicleFeatures(free).length, 2);
});

test('nur https-Links werden übernommen', () => {
  const [f] = vehicleFeatures({ data: { bikes: [{ lat: 1, lon: 2, rental_uris: { web: 'javascript:alert(1)' } }] } });
  assert.equal(f.properties.link, '');
});

test('Polylinie, Distanz und Gehzeit', () => {
  assert.deepEqual(decodePolyline('_p~iF~ps|U_ulLnnqC', 5), [[-120.2, 38.5], [-120.95, 40.7]]);
  assert.ok(Math.abs(distance({ lat: 51, lon: 12 }, { lat: 51.001, lon: 12 }) - 111) < 1);
  assert.equal(walkMinutes(10), 1);
  assert.equal(walkMinutes(615), 10);
});

test('Suche: Leipzig zuerst, Haltestellen vor Orten', () => {
  const hit = (name, type, city) => ({ name, type, id: name, lat: 0, lon: 0, areas: [{ name: city, default: true }] });
  const names = rankPlaces([hit('a', 'STOP', 'Halle'), hit('b', 'PLACE', 'Leipzig'), hit('c', 'STOP', 'Leipzig')]).map((r) => r.name);
  assert.deepEqual(names, ['c', 'b', 'a']);
});

test('Verlauf ohne Doppelte und begrenzt', () => {
  assert.deepEqual(remember(['a', 'b', 'c'], 'b', (x) => x, 2), ['b', 'a']);
});

test('Live-Zeiten übernehmen und geplatzten Anschluss erkennen', () => {
  const stop = (stopId, time) => ({ stopId, departure: time, arrival: time });
  const leg = { mode: 'TRAM', from: { stopId: 'a' }, to: { stopId: 'b' }, startTime: '2026-01-01T10:00:00Z', endTime: '2026-01-01T10:05:00Z' };
  const late = applyTrip(leg, { legs: [{ realTime: true, from: stop('a', '2026-01-01T10:03:00Z'), to: stop('b', '2026-01-01T10:09:00Z') }] });
  assert.equal(late.endTime, '2026-01-01T10:09:00Z');
  const walk = { mode: 'WALK', startTime: '2026-01-01T10:05:00Z', endTime: '2026-01-01T10:07:00Z' };
  const next = { mode: 'BUS', startTime: '2026-01-01T10:08:00Z', endTime: '2026-01-01T10:20:00Z' };
  assert.equal(brokenTransfer([leg, walk, next]), -1);
  assert.equal(brokenTransfer([late, walk, next]), 2);
});

test('Linie ohne Namen zeigt das Verkehrsmittel', () => {
  assert.equal(toDeparture({ routeShortName: '?', displayName: '?', mode: 'BUS', place: {} }).line, 'Bus');
});

test('Baustellen: Unwichtiges fällt weg, Datum und Umkreis zählen', () => {
  const f = (p, lat = 51) => ({ geometry: { coordinates: [12, lat] }, properties: { meldung: 'keine Meldung', fme_tstamp: '2026-01-02', ...p } });
  const { items, updated } = slimRoadworks({ features: [
    f({ adresse: 'A ', sperrart: 'Vollsperrung', beginn: '2026-01-01', ende: '2026-01-31' }),
    f({ adresse: 'B', sperrart: null, sparte: 'Umzug' }), f({ adresse: 'C', sperrart: 'geringe Einschränkung' }),
    f({ adresse: 'D', sperrart: null, meldung: 'Umleitung', beginn: '2026-03-01' }, 51.01)] });
  assert.equal(updated, '2026-01-02');
  assert.deepEqual(items.map((r) => r.street), ['A', 'D']);
  assert.deepEqual(activeRoadworks(items, '2026-01-31').map((r) => r.street), ['A']);
  assert.deepEqual(activeRoadworks(items, '2026-03-01').map((r) => r.street), ['D']);
  assert.deepEqual(nearestFirst(items, { lat: 51.01, lon: 12 }).map((r) => r.street), ['D', 'A']);
  assert.equal(nearestFirst(items, { lat: 51.01, lon: 12 }, 300).length, 1);
});

test('Störungsmeldungen werden überall gefunden, aber nur einmal gezeigt', () => {
  const alerts = [{ headerText: 'Umleitung', descriptionText: 'Linie 4' }];
  assert.deepEqual(collectAlerts([{ place: { alerts } }, { alerts }]), [{ title: 'Umleitung', text: 'Linie 4' }]);
  assert.deepEqual(collectAlerts(undefined), []);
});

test('Leipziger Zeit im Winter, Sommer und in 5-Minuten-Schritten', () => {
  assert.equal(new Date(berlinToMs('2026-12-25', '08:00')).toISOString(), '2026-12-25T07:00:00.000Z');
  assert.equal(new Date(berlinToMs('2026-07-01', '00:30')).toISOString(), '2026-06-30T22:30:00.000Z');
  assert.equal(new Date(berlinToMs('2026-03-29', '03:30')).toISOString(), '2026-03-29T01:30:00.000Z');
  assert.deepEqual(berlinParts(Date.parse('2026-12-31T23:10:00Z')), { day: '2027-01-01', time: '00:10' });
  const at = (m) => Date.parse(`2026-01-01T10:${m}:00Z`);
  assert.deepEqual([stepFive(at('03'), 1), stepFive(at('03'), -1), stepFive(at('05'), 1)], [at('05'), at('00'), at('10')]);
});

test('Vorlieben werden gelockert, Rollstuhl-Wege nie', () => {
  assert.deepEqual(planAttempts(), [{}]);
  assert.deepEqual(planAttempts({ wheelchair: true }), [{ pedestrianProfile: 'WHEELCHAIR' }]);
  const all = planAttempts({ fewer: true, lessWalk: true, wheelchair: true });
  assert.deepEqual(all.map((a) => a.maxTransfers), ['0', '1', undefined]);
  assert.ok(all.every((a) => a.pedestrianProfile === 'WHEELCHAIR'));
  assert.deepEqual(all.at(-1), { pedestrianProfile: 'WHEELCHAIR' });
});

test('Erinnerung zum Losgehen und Aussteigen', () => {
  const t = (m) => `2026-01-01T10:${m}:00Z`;
  const legs = [{ mode: 'WALK', startTime: t('10'), endTime: t('12') },
    { mode: 'TRAM', routeShortName: '7', startTime: t('12'), endTime: t('20'), from: { name: 'A' }, to: { name: 'B' } }];
  const keys = (m) => dueReminders(legs, Date.parse(t(m))).map((r) => r.key);
  assert.deepEqual([keys('06'), keys('07'), keys('15'), keys('18'), keys('21')], [[], ['start'], [], ['out1'], []]);
});

test('Kalendereintrag mit Alarm und maskierten Zeichen', () => {
  const ics = toIcs({ title: 'Los: A, B', description: 'x', start: '2026-01-01T10:00:00Z', end: '2026-01-01T10:20:00Z', uid: 'u' });
  assert.match(ics, /DTSTART:20260101T100000Z\r\n/);
  assert.match(ics, /SUMMARY:Los: A\\, B/);
  assert.match(ics, /TRIGGER:-PT5M/);
});

test('Suche bleibt in der Region, bis es dort nichts gibt', () => {
  const c = { lat: 51.34, lon: 12.38 };
  const hit = (name, type, city, lat) => ({ name, type, id: name + lat, lat, lon: 12.38, areas: [{ name: city, default: true }] });
  const raw = [hit('Augustusplatz', 'PLACE', 'Leipzig', 51.34), hit('Leipzig, Augustusplatz', 'STOP', 'Leipzig', 51.341), hit('Augustusplatz', 'STOP', 'Mainz', 50), hit('Palais', 'PLACE', 'Leipzig', 51.34)];
  const near = searchHits(raw, 'augus', c);
  assert.deepEqual(near.hits.map((h) => h.name), ['Leipzig, Augustusplatz', 'Palais']);
  assert.equal(near.wide, false);
  assert.ok(searchHits(raw, 'augus', c, true).hits.some((h) => h.area === 'Mainz'));
  assert.equal(searchHits([raw[2]], 'augus', c).wide, true);
  // Zusatzsuche mit "Leipzig": Passendes zählt, Füllmaterial nicht.
  const local = [hit('Leipzig, Körnerstr.', 'STOP', 'Leipzig', 51.32), hit('Leipzig Hbf', 'STOP', 'Leipzig', 51.345)];
  const far = hit('Körner, Schule', 'STOP', 'Körner', 51.2); far.lon = 10.6;
  for (const text of ['Körner', 'Körnerstraße']) assert.deepEqual(searchHits([far], text, c, false, local).hits.map((h) => h.name), ['Leipzig, Körnerstr.']);
  // Unpassendes aus der Nähe verdeckt keinen echten Treffer woanders, Tippfehler bleiben in der Nähe.
  assert.equal(searchHits([raw[3], raw[2]], 'augustusplatz', c).wide, true);
  assert.equal(searchHits([raw[3], raw[2]], 'pallais', c).wide, false);
});

test('Monitor zeigt nur gewählte Linien und Richtungen, nach Zeit sortiert', () => {
  const d = (line, dir, actual, headsign, tripId) => ({ line, dir, actual, headsign, tripId });
  const a = [d('10', '1', 5, 'Wahren', 't1'), d('10', '0', 1, 'Lößnig', 't2'), d('9', '0', 9, 'X', 't3'), d('10', '1', 7, 'Zoo', 't4')];
  assert.deepEqual(lineDirections(a).map((l) => [l.line, l.dir, l.heads.length]), [['9', '0', 1], ['10', '0', 1], ['10', '1', 2]]);
  const items = [{ stop: { stopId: 'a' }, line: '10', dir: '1' }, { stop: { stopId: 'b' }, line: '4', dir: '0' }];
  const rows = monitorDepartures(items, new Map([['a', a], ['b', [d('4', '0', 6, 'Y', 't5')]]]));
  assert.deepEqual(rows.map((x) => x.tripId), ['t1', 't5', 't4']);
});

test('Beendete Fahrten werden beim Weitermachen weggelassen', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  const trip = (endTime) => ({ legs: [{ endTime }] });
  const list = { title: 'Route' };
  assert.equal(dropFinished([list, trip('2026-01-01T11:45:00Z')], now).length, 2);
  assert.deepEqual(dropFinished([list, trip('2026-01-01T11:20:00Z')], now), [list]);
});
