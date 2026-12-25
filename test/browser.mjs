// Manueller Live-Test: Server auf :8080 starten, dann `node test/browser.mjs`.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] ?? '.';
const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } : undefined;
const browser = await chromium.launch({ proxy, args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto('http://localhost:8080', { waitUntil: 'networkidle', timeout: 45000 });
await page.waitForTimeout(4000);
await page.screenshot({ path: `${out}/karte.png` });
await page.click('#favbtn');
await page.evaluate(() => localStorage.setItem('favorites', JSON.stringify([
  { name: 'Leipzig, Augustusplatz', stopId: 'de-DELFI_de:14713:13002::01', lat: 51.33918, lon: 12.38045 }])));
await page.click('#favbtn');
await page.click('.row');
await page.waitForSelector('.dep', { timeout: 20000 });
await page.waitForTimeout(3000);
await page.screenshot({ path: `${out}/abfahrten.png` });
console.log('Abfahrten:', await page.locator('.dep').count(), '| Hinweis:', await page.locator('#notice').textContent() || '-');
console.log('Fehler:', errors.length ? errors.slice(0, 8) : 'keine');
await browser.close();
