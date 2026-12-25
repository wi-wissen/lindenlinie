import test from 'node:test';
import assert from 'node:assert/strict';
import { groupStops, toDeparture, feedUrls, stationFeatures, vehicleFeatures } from '../public/lib.js';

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
