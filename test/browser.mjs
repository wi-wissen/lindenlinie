// Manueller Live-Test: Server auf :8080 starten, dann `node test/browser.mjs [Ausgabeordner] [light|dark] [1|2|3]`.
// Die drei Teile sind unabhängig und können gleichzeitig laufen. Ohne Angabe laufen alle.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const [out = '.', scheme = 'light', only] = process.argv.slice(2);
const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } : undefined;
const browser = await chromium.launch({ proxy, args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const context = await browser.newContext({
  viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: scheme,
  geolocation: { latitude: 51.3397, longitude: 12.381 }, permissions: ['geolocation'], serviceWorkers: 'block',
});
const page = await context.newPage();
page.setDefaultTimeout(20000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const shot = async (name) => { await page.waitForTimeout(2500); await page.screenshot({ path: `${out}/${scheme}-${name}.png` }); };
let part = '1';
const step = async (name, fn) => {
  if (only && only !== part) return;
  try { await fn(); console.log('ok  ', name); } catch (e) { console.log('FAIL', name, e.message.split('\n')[0]); process.exitCode = 1; }
};
await page.goto('http://localhost:8080', { waitUntil: 'networkidle', timeout: 45000 });

await step('Karte', () => shot('karte'));
await step('Ebenen ausblenden', async () => {
  await page.click('#layerbtn'); await shot('ebenen'); await page.click('#layers input[value=dott]');
  await page.waitForSelector('#layerbtn.some'); await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('#layerbtn.some'); await page.click('#layerbtn'); await page.click('#layers input[value=dott]'); await page.click('#layerbtn');
});
await step('In der Nähe', async () => { await page.click('[data-tab=nearby]'); await page.waitForSelector('#body .row'); await shot('naehe'); });
await step('Abfahrten', async () => { await page.click('#body .row >> nth=0'); await page.waitForSelector('#body .badge'); await shot('tafel'); });
await step('Linienverlauf', async () => { await page.click('#body .row >> nth=0'); await page.waitForSelector('.next'); await shot('linie'); });
await step('Zurück-Taste', async () => { await page.goBack(); await page.waitForSelector('#body .lines .badge'); });
await step('Favorit', async () => {
  await page.click('#fav'); await page.click('#close'); await page.click('[data-tab=favorites]'); await page.waitForSelector('#body .row');
});
await step('Suche, Leipzig zuerst', async () => {
  await page.click('#close'); await page.click('#searchbtn'); await page.fill('input[type=search]', 'Lindenauer');
  await page.waitForSelector('#body .row'); await shot('suche');
  for (const [text, want] of [['Körner', 'Körnerstr.'], ['Karl', 'Karl-'], ['Schön', 'Schön'], ['Linden', 'Linden'], ['Waldp', 'Waldplatz']]) {
    await page.fill('input[type=search]', text); await page.waitForTimeout(1500);
    const first = (await page.locator('#body .row').first().innerText()).replace(/\s+/g, ' ');
    console.log('    ', text, '→', first);
    if (!first.includes(want) || !first.includes('Haltestelle · Leipzig')) throw new Error(`${text} findet ${first}`);
  }
  await page.fill('input[type=search]', 'Lindenauer'); await page.waitForTimeout(1500);
  if ((await page.locator('#body .row').allInnerTexts()).some((t) => / · (Halle|Berlin|Dresden)/.test(t))) throw new Error('Treffer außerhalb');
  await page.click('text=Deutschlandweit'); await page.waitForTimeout(1500); await page.click('text=Region Leipzig'); await page.waitForTimeout(1500);
  console.log('     erster Treffer:', (await page.locator('#body .row').first().innerText()).replace(/\s+/g, ' '));
});
await step('Route', async () => {
  await page.click('#body .row >> nth=0'); await page.click('text=Route hierhin');
  await page.waitForSelector('text=Fußweg'); await shot('route');
  console.log('     zu Fuß angeboten:', await page.locator('text=Zu Fuß').count() > 0);
});
await step('Ort und Route als Favorit', async () => {
  await page.click('#fav'); await page.goBack(); await page.goBack().catch(() => {}); await page.waitForTimeout(300);
  if (await page.locator('#close').isVisible()) await page.click('#close');
  await page.click('[data-tab=favorites]'); await page.waitForSelector('text=Orte und Haltestellen'); await shot('favoriten');
  await page.locator('#body .row', { hasText: '→' }).click(); await page.waitForSelector('text=Fußweg');
  if (await page.getAttribute('#fav', 'aria-label') !== 'Favorit entfernen') throw new Error('Stern nicht gesetzt');
});
await step('Zeit schnell ändern', async () => {
  const planned = () => page.waitForResponse((r) => r.url().includes('v5/plan') && r.ok());
  const timeOf = (r) => new URL(r.url()).searchParams.get('time');
  let [r] = await Promise.all([planned(), page.click('text=in 10 min')]);
  if (Math.abs(Date.parse(timeOf(r)) - Date.now() - 600000) > 5000) throw new Error('falsche Zeit');
  [r] = await Promise.all([planned(), page.click('text=+5')]);
  if (Date.parse(timeOf(r)) % 300000) throw new Error('nicht gerundet');
  [r] = await Promise.all([planned(), page.selectOption('[aria-label=Tag]', { label: 'Morgen' })]);
  if (Date.parse(timeOf(r)) < Date.now() + 80000000) throw new Error('nicht morgen');
  [r] = await Promise.all([planned(), page.selectOption('[aria-label=Stunde]', '18')]);
  const local = new Date(timeOf(r)).toLocaleTimeString('de-DE', { hour: '2-digit', timeZone: 'Europe/Berlin' });
  if (!local.startsWith('18')) throw new Error(`Stunde ist ${local}`);
  await page.waitForSelector('#body .busy', { state: 'detached' });
  if (/\b[AP]M\b/.test(await page.locator('body').innerText())) throw new Error('AM/PM sichtbar');
  await shot('zeit');
  [r] = await Promise.all([planned(), page.click('text=Jetzt')]);
  if (timeOf(r)) throw new Error('nicht jetzt');
  await page.waitForSelector('#body .busy', { state: 'detached' });
});
await step('Früher und Später', async () => {
  const n = () => page.locator('#body .trip').count();
  const before = await n(); await page.click('text=Später'); await page.waitForFunction((c) => document.querySelectorAll('#body .trip').length > c, before);
  const mid = await n(); await page.click('text=Früher'); await page.waitForFunction((c) => document.querySelectorAll('#body .trip').length > c, mid);
  console.log('     Verbindungen:', before, '→', mid, '→', await n(), '| Rad:', await page.locator('text=Mit dem Rad').count());
});
await step('Vorgaben', async () => {
  for (const name of ['Weniger umsteigen', 'Weniger laufen', 'Rollstuhl-Wege']) {
    const [r] = await Promise.all([page.waitForResponse((x) => x.url().includes('v5/plan')), page.click(`text=${name}`)]);
    if (!r.ok()) throw new Error(`${name}: ${r.status()}`);
    await page.waitForSelector('#body .busy', { state: 'detached' });
  }
  await shot('vorgaben');
  for (const name of ['Weniger umsteigen', 'Weniger laufen', 'Rollstuhl-Wege']) { await page.click(`text=${name}`); await page.waitForSelector('#body .busy', { state: 'detached' }); }
  await page.waitForSelector('text=Fußweg');
});
await step('Verbindung mit Linie auf Karte', async () => {
  await page.locator('#body .trip').first().click(); await page.waitForSelector('text=/Stand vor/'); await shot('verbindung');
});
await step('Zwischenhalte, Kalender, Erinnerung', async () => {
  await page.click('#body summary >> nth=0'); await page.waitForTimeout(6000);
  if (!await page.locator('#body details[open]').count()) throw new Error('klappt von selbst zu');
  const [d] = await Promise.all([page.waitForEvent('download'), page.click('text=Kalender')]);
  if (d.suggestedFilename() !== 'verbindung.ics') throw new Error('kein Kalendereintrag');
  await page.click('text=Erinnern'); await page.waitForSelector('#tracking:not([hidden])'); await shot('unterwegs');
  await page.click('#tracking button'); await page.waitForSelector('#tracking', { state: 'hidden' });
});
await step('Zuhause festlegen', async () => {
  await page.click('#close'); await page.click('[data-tab=favorites]'); await page.click('text=Adresse festlegen >> nth=0');
  await page.fill('input[type=search]', 'Connewitzer Kreuz'); await page.locator('#body .row', { hasText: 'Connewitzer' }).first().click();
  await page.waitForSelector('text=Route nach Connewitzer Kreuz'); await shot('favoriten');
  await page.click('text=Route nach Connewitzer Kreuz'); await page.waitForSelector('text=Fußweg');
});

part = '3';
if (only === part) await page.click('[data-tab=more]'); // die Schritte beginnen mit offenem Blatt
await step('Punkt auf der Karte', async () => {
  await page.click('#close'); await page.waitForTimeout(500); await page.mouse.click(120, 420, { button: 'right' });
  await page.waitForSelector('#title:has-text("Nahe")'); await shot('punkt');
});
await step('Monitor anlegen', async () => {
  await page.click('#close'); await page.click('[data-tab=monitor]'); await page.click('text=Haltestelle wählen');
  await page.fill('input[type=search]', 'Augustus'); await page.locator('#body .row', { hasText: 'Augustusplatz' }).first().click();
  await page.waitForSelector('text=Fertig'); await page.click('#body .row >> nth=0'); await page.click('#body .row >> nth=3'); await shot('linienwahl');
  if (await page.locator('#body .row[aria-pressed=true]').count() !== 2) throw new Error('nicht gewählt');
  await page.click('text=Fertig'); await page.waitForSelector('#body .row .big span'); await shot('monitor');
  await page.reload({ waitUntil: 'networkidle' }); await page.waitForSelector('#title:has-text("Monitor")', { timeout: 5000 }); await page.waitForSelector('#body .row .big span');
  await page.click('#action'); await page.fill('[aria-label=Name]', 'Heimweg'); await page.keyboard.press('Tab');
  await page.click('[aria-label$=entfernen] >> nth=0'); if (await page.locator('.pair').count() !== 1) throw new Error('nicht entfernt');
  await page.click('text=+ Neu'); await page.waitForSelector('text=„Monitor 1“ löschen'); await shot('verwalten');
  page.once('dialog', (d) => d.accept()); await page.click('text=„Monitor 1“ löschen'); await page.waitForSelector('text=„Heimweg“ löschen');
  await page.goBack(); await page.waitForSelector('#body .row .big span');
});
await step('Karte bleibt bei kleinen Standortsprüngen ruhig', async () => {
  await page.click('#close'); await page.waitForTimeout(600); 
  if (await page.locator('.maplibregl-ctrl-geolocate-active').count()) await page.click('.maplibregl-ctrl-geolocate'); // erst aus, dann frisch an
  await page.click('.maplibregl-ctrl-geolocate'); await page.waitForTimeout(2500); await shot('ortung');
  const dot = () => page.locator('.maplibregl-user-location-dot').boundingBox();
  const start = await dot();
  await context.setGeolocation({ latitude: 51.3401, longitude: 12.381 }); await page.waitForTimeout(2000); // 45 m
  const small = await dot();
  await context.setGeolocation({ latitude: 51.3430, longitude: 12.381 }); await page.waitForTimeout(2500); // 370 m
  const far = await dot();
  console.log('     Punkt y:', Math.round(start.y), '→', Math.round(small.y), '→', Math.round(far.y));
  if (Math.abs(small.y - start.y) < 5) throw new Error('Karte ist mitgewandert');
  if (Math.abs(far.y - start.y) > 5) throw new Error('Karte folgt nicht');
  await context.setGeolocation({ latitude: 51.3397, longitude: 12.381 });
});
await step('Android-Leisten passen zur Oberfläche', async () => {
  const same = () => page.evaluate(() => {
    const probe = document.createElement('i'); probe.style.color = document.querySelector('meta[name=theme-color]').content; document.body.append(probe);
    const bar = getComputedStyle(probe).color; probe.remove(); return bar === getComputedStyle(document.getElementById('tabs')).backgroundColor;
  });
  if (!await same()) throw new Error('Farbe weicht ab');
  if (await page.locator('#close').isVisible()) await page.click('#close');
  await page.click('[data-tab=more]'); await page.click(`#body .grid >> nth=0 >> text=${scheme === 'dark' ? 'Hell' : 'Dunkel'}`);
  if (!await same()) throw new Error('nach dem Umschalten falsch'); await page.click('text=Wie das Gerät');
});
await step('Dunkle Oberfläche mit heller Karte', async () => {
  if (await page.locator('#close').isVisible()) await page.click('#close');
  await page.click('[data-tab=more]'); await page.click('#body .grid >> nth=0 >> text=Dunkel');
  const [r] = await Promise.all([page.waitForResponse((x) => /styles\/(liberty|dark)/.test(x.url())).catch(() => null), page.click(scheme === 'dark' ? 'text=Immer hell' : 'text=Immer dunkel')]);
  await page.click('text=Immer hell'); await shot('mehr'); await page.click('#close'); await page.waitForTimeout(1500); await shot('gemischt');
  await page.click('[data-tab=more]'); await page.click('text=Wie das Gerät'); await page.click('text=Wie Oberfläche');
});
await step('Nichts ragt seitlich heraus', async () => {
  await page.setViewportSize({ width: 340, height: 700 }); await page.click('#close'); await page.click('[data-tab=route]'); await page.waitForTimeout(500);
  const bad = await page.evaluate(() => [...document.querySelectorAll('#sheet *')].filter((n) => n.scrollWidth > n.clientWidth + 2 && n.clientWidth && !['INPUT', 'SELECT', 'OPTION'].includes(n.tagName) && getComputedStyle(n).display !== 'inline').map((n) => n.className || n.tagName));
  await shot('schmal'); await page.setViewportSize({ width: 390, height: 844 });
  if (bad.length) throw new Error(bad.join(','));
});
await step('Letzter Tab bleibt gemerkt', async () => {
  const title = async () => { await page.reload({ waitUntil: 'networkidle' }); return await page.locator('#sheet').isVisible() ? page.locator('#title').innerText() : 'Karte'; };
  for (const [tab, want] of [['favorites', 'Favoriten'], ['route', 'Route'], ['monitor', 'Monitor']]) {
    if (await page.locator('#close').isVisible()) await page.click('#close');
    await page.click(`[data-tab=${tab}]`); await page.waitForSelector(`#title:text-is("${want}")`);
    const got = await title(); if (got !== want) throw new Error(`${want} erwartet, ${got} offen`);
  }
  await page.click('#close'); await page.waitForTimeout(400); const got = await title(); if (got !== 'Karte') throw new Error(`Karte erwartet, ${got} offen`);
  await page.waitForTimeout(5500);
  const i = await page.locator('.maplibregl-ctrl-attrib').boundingBox(); const l = await page.locator('.maplibregl-ctrl-geolocate').boundingBox();
  if (i.x > 60 || l.x < 300 || l.y + l.height < 844 - 58 - 20) throw new Error(`Lage: i ${i.x}, Ortung ${l.x}/${l.y}`);
  await shot('ecken'); await page.click('[data-tab=more]');
});
await step('Verlauf', async () => {
  await page.click('#close'); await page.click('#searchbtn'); await page.waitForSelector('text=Zuletzt gesucht');
});
await step('Baustellen', async () => {
  await page.click('#close'); await page.click('[data-tab=more]'); await page.click('text=Baustellen und Sperrungen');
  await page.waitForSelector('text=/Stand \\d/'); await page.click('text=Nur Vollsperrungen'); await shot('baustellen');
  console.log('     Vollsperrungen gelistet:', await page.locator('#body .row').count());
  await page.click('#body .row >> nth=0'); await shot('baustelle');
});
await step('Hell/Dunkel umschalten behält Ebenen', async () => {
  await page.click('#close'); await page.click('[data-tab=more]');
  await page.click(`#body .grid >> nth=0 >> text=${scheme === 'dark' ? 'Hell' : 'Dunkel'}`); await page.click('#close'); await shot('umgeschaltet');
});

part = '2';
await step('Route weiterverfolgen', async () => {
  const title = () => page.locator('#title').innerText();
  const tab = (t) => page.click(`[data-tab=${t}]`);
  if (await page.locator('#close').isVisible()) await page.click('#close');
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.routes = JSON.stringify([{ from: { name: 'Augustusplatz', lat: 51.3388, lon: 12.3819 }, to: { name: 'Lindenauer Markt', lat: 51.3369, lon: 12.3337 } }]);
  });
  await page.reload({ waitUntil: 'networkidle' }); await tab('route'); await page.waitForTimeout(400);
  if (await page.locator('#action').isVisible()) { await page.click('#action'); if (await page.locator('#body .trip').count()) throw new Error('Neue Route ist nicht leer'); }
  await page.click('#body .row >> nth=0'); await page.waitForSelector('#body .trip'); const trips = await page.locator('#body .trip').count();
  await page.locator('#body .trip').nth(1).click(); await page.waitForSelector('text=/Stand vor/'); const trip = await title();
  await tab('monitor'); await page.waitForSelector('#title:text-is("Monitor")'); await tab('route'); await page.waitForTimeout(500);
  if (await title() !== trip) throw new Error(`nach Tabwechsel: ${await title()}`);
  await page.click('#close'); await page.waitForTimeout(400); await tab('route'); await page.waitForTimeout(500);
  if (await title() !== trip) throw new Error(`nach Schließen: ${await title()}`);
  let plans = 0; page.on('request', (r) => { if (r.url().includes('v5/plan')) plans += 1; });
  await page.reload({ waitUntil: 'networkidle' });
  if (await title() !== trip) throw new Error(`nach Neustart: ${await title()}`);
  await shot('weiter');
  await page.click('#back'); await page.waitForSelector('#body .trip');
  if (await page.locator('#body .trip').count() !== trips || plans) throw new Error(`Liste neu gesucht (${plans})`);
  await page.locator('#body .trip').first().click(); await page.waitForSelector('text=/Stand vor/'); await tab('route'); await page.waitForSelector('#title:text-is("Route")');
  await page.click('text=Später'); await page.waitForFunction((n) => document.querySelectorAll('#body .trip').length > n, trips);
  // Zwei Stunden später: Die alte Fahrt ist weg, die Liste wird neu gesucht.
  await page.locator('#body .trip').first().click(); await page.waitForSelector('text=/Stand vor/');
  await page.evaluate(() => dispatchEvent(new Event('pagehide')));
  const old = await page.evaluate(() => { const s = JSON.parse(localStorage.session); for (const v of [...s.open, ...s.route]) { if (v.itinerary) v.itinerary.legs.at(-1).endTime = new Date(Date.now() - 7200000).toISOString(); if (v.state) v.state.plannedAt -= 7200000; } return JSON.stringify(s); });
  await context.addInitScript((s) => { if (!sessionStorage.once) { sessionStorage.once = 1; localStorage.session = s; } }, old);
  plans = 0; await page.reload({ waitUntil: 'networkidle' });
  if (await title() !== 'Route' || !plans) throw new Error(`alte Fahrt: ${await title()}, ${plans} Suchen`);
  await page.evaluate(() => { sessionStorage.removeItem('once'); });
  await context.addInitScript(() => { if (localStorage.kaputt) { localStorage.removeItem('kaputt'); localStorage.session = '{"open":[{"type":"gibtsnicht"}]}'; } });
  await page.evaluate(() => { sessionStorage.once = 1; localStorage.kaputt = 1; }); await page.reload({ waitUntil: 'networkidle' });
  if (await page.locator('#sheet').isVisible()) throw new Error('kaputter Stand'); await tab('more');
});
await step('Langes Drücken auf dem Touchscreen', async () => {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: scheme, serviceWorkers: 'block' });
  const p = await c.newPage(); await p.goto('http://localhost:8080', { waitUntil: 'networkidle' });
  const cdp = await c.newCDPSession(p);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  await touch('touchStart', [{ x: 200, y: 400 }]); await touch('touchEnd', []); await p.waitForTimeout(900);
  if (await p.locator('#title').textContent() && (await p.locator('#title').textContent()).includes('Nahe')) throw new Error('kurzer Tipp löst aus');
  if (await p.locator('#sheet').isVisible()) await p.click('#close');
  await touch('touchStart', [{ x: 150, y: 420 }]); await p.waitForTimeout(800); await touch('touchEnd', []);
  await p.waitForSelector('#title:has-text("Nahe")', { timeout: 10000 });
  await p.waitForTimeout(1500); await p.screenshot({ path: `${out}/${scheme}-touch.png` });
  if (!await p.locator('text=Route hierhin').isVisible()) throw new Error('Blatt schließt beim Loslassen');
});
await step('Herunterziehen aktualisiert, Karte bleibt als Tab aktiv', async () => {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: scheme, serviceWorkers: 'block', geolocation: { latitude: 51.3397, longitude: 12.381 }, permissions: ['geolocation'] });
  const p = await c.newPage(); p.setDefaultTimeout(15000); await p.goto('http://localhost:8080', { waitUntil: 'networkidle' });
  const active = () => p.locator('#tabs .on').innerText();
  if (await active() !== 'Karte') throw new Error('Karte nicht aktiv');
  await p.click('[data-tab=nearby]'); await p.click('#body .row >> nth=0'); await p.waitForSelector('#body .lines .badge'); await p.waitForTimeout(1500);
  const cdp = await c.newCDPSession(p);
  const drag = async (to) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 600 }] });
    for (let y = 610; y <= to; y += 10) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y }] });
  };
  const end = () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  let calls = 0; p.on('request', (r) => { if (r.url().includes('stoptimes')) calls += 1; });
  await drag(640); await end(); await p.waitForTimeout(400); if (calls) throw new Error('kurzer Zug löst aus');
  await drag(760); await p.screenshot({ path: `${out}/${scheme}-ziehen.png` }); await end(); await p.waitForTimeout(1500);
  if (calls !== 1) throw new Error(`${calls} Abrufe`);
  if (await p.locator('#pull').evaluate((n) => n.offsetHeight)) throw new Error('Anzeige bleibt stehen');
  await p.click('#close'); await p.waitForTimeout(500); if (await active() !== 'Karte') throw new Error('nach Schließen kein Tab');
  await p.waitForTimeout(3000); await p.screenshot({ path: `${out}/${scheme}-kartentab.png` });
  if (!await p.locator('.maplibregl-user-location-dot').count()) throw new Error('eigener Standort fehlt');
  if (await p.locator('.maplibregl-compact-show').count()) throw new Error('Quellen noch offen');
});
await step('Start ohne Netz', async () => {
  const c = await browser.newContext(); const p = await c.newPage();
  await p.goto('http://localhost:8080'); await p.evaluate(() => navigator.serviceWorker.ready);
  await c.setOffline(true); await p.goto('http://localhost:8080'); await p.waitForSelector('#tabs button', { timeout: 5000 });
  await p.click('[data-tab=favorites]'); await p.waitForSelector('text=Noch keine weiteren', { timeout: 5000 });
});
console.log('Hinweis:', await page.locator('#notice').textContent() || '-');
console.log('Fehler:', errors.length ? [...new Set(errors)].slice(0, 8) : 'keine');
await browser.close();
