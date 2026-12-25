// Holt die Verkehrsraumeinschränkungen der Stadt Leipzig nach public/baustellen.json.
// Nötig, weil der Server der Stadt keine Browser-Zugriffe (CORS) erlaubt.
// Fällt er aus, bleibt die zuletzt veröffentlichte Fassung erhalten.
import { writeFileSync } from 'node:fs';
import { slimRoadworks } from '../public/lib.js';

const CITY = 'https://geodienste.leipzig.de/l3/OpenData/wfs?service=WFS&version=2.0.0&request=GetFeature'
  + '&typeName=OpenData%3AVerkehrsraumeinschraenkungen_point&outputFormat=application%2Fjson&srsName=EPSG:4326';
const headers = { 'User-Agent': 'lindenlinie (+https://github.com/wi-wissen/lindenlinie)' };
const get = async (url) => {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} von ${new URL(url).host}`);
  return res.json();
};

let data;
try {
  data = slimRoadworks(await get(CITY));
  if (!data.items.length) throw new Error('Datensatz der Stadt ist leer');
} catch (e) {
  console.warn(`::warning::Baustellen nicht aktualisiert: ${e.message}`);
  if (!process.env.PUBLISHED_URL) throw e;
  data = await get(process.env.PUBLISHED_URL);
}
writeFileSync('public/baustellen.json', JSON.stringify(data));
console.log(`${data.items.length} Einträge, Stand ${data.updated}`);
