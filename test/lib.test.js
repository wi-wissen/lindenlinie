import test from 'node:test';
import assert from 'node:assert/strict';
import {
  groupStops, toDeparture, feedUrls, stationFeatures, vehicleFeatures,
  decodePolyline, distance, walkMinutes, rankPlaces, remember, applyTrip, brokenTransfer,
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
