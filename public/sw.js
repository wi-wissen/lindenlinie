// Nur die App-Hülle wird gespeichert. Echtzeitdaten kommen immer aus dem Netz.
const CACHE = 'shell-v14';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'lib.js', 'theme.js', 'favicon.svg', 'icon.svg', 'icons.svg', 'icon-192.png', 'icon-512.png', 'maskable-512.png',
  'manifest.webmanifest', 'vendor/maplibre-gl.js', 'vendor/maplibre-gl.css'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))));
self.addEventListener('fetch', (e) => {
  if (new URL(e.request.url).origin !== location.origin) return;
  // Erst Netz, damit Updates ankommen; offline aus dem Speicher.
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((all) => (all[0] ? all[0].focus() : self.clients.openWindow('./'))));
});
