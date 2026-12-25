// Manueller Live-Test: Server auf :8080 starten, dann `node test/browser.mjs [Ausgabeordner] [light|dark]`.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const [out = '.', scheme = 'light'] = process.argv.slice(2);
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
const step = async (name, fn) => {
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
await step('Zurück-Taste', async () => { await page.goBack(); await page.waitForSelector('#body .chips'); });
await step('Favorit', async () => {
  await page.click('#fav'); await page.click('#close'); await page.click('[data-tab=favorites]'); await page.waitForSelector('#body .row');
});
await step('Suche, Leipzig zuerst', async () => {
  await page.click('#close'); await page.click('#searchbtn'); await page.fill('input[type=search]', 'Lindenauer');
  await page.waitForSelector('#body .row'); await shot('suche');
  console.log('     erster Treffer:', (await page.locator('#body .row').first().innerText()).replace(/\s+/g, ' '));
});
await step('Route', async () => {
  await page.click('#body .row >> nth=0'); await page.click('text=Route hierhin'); await page.click('text=Verbindungen suchen');
  await page.waitForSelector('text=Fußweg'); await shot('route');
  console.log('     zu Fuß angeboten:', await page.locator('text=Zu Fuß').count() > 0);
});
await step('Verbindung mit Linie auf Karte', async () => {
  await page.locator('#body .row', { hasText: 'Fußweg' }).first().click(); await page.waitForSelector('text=/Stand vor/'); await shot('verbindung');
});
await step('Verlauf', async () => {
  await page.click('#close'); await page.click('#searchbtn'); await page.waitForSelector('text=Zuletzt gesucht');
});
await step('Hell/Dunkel umschalten behält Ebenen', async () => {
  await page.click('#close'); await page.click('[data-tab=more]');
  await page.click(scheme === 'dark' ? 'text=Hell' : 'text=Dunkel'); await page.click('#close'); await shot('umgeschaltet');
});
console.log('Hinweis:', await page.locator('#notice').textContent() || '-');
console.log('Fehler:', errors.length ? [...new Set(errors)].slice(0, 8) : 'keine');
await step('Start ohne Netz', async () => {
  const c = await browser.newContext(); const p = await c.newPage();
  await p.goto('http://localhost:8080'); await p.evaluate(() => navigator.serviceWorker.ready);
  await c.setOffline(true); await p.goto('http://localhost:8080'); await p.waitForSelector('#tabs button', { timeout: 5000 });
  await p.click('[data-tab=favorites]'); await p.waitForSelector('text=Noch keine', { timeout: 5000 });
});
await browser.close();
