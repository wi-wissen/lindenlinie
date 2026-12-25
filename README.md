# Lindenlinie

Inoffizielle PWA: Live-Abfahrten, Routen (auch zu Fuß), Suche, Favoriten, Leihräder und E-Scooter auf einer Karte.
Nicht kommerziell. Kein Angebot von LVB, nextbike oder Dott.

## Daten

- Fahrplan und Echtzeit: [Transitous](https://transitous.org/sources/) ([Nutzungsregeln](https://transitous.org/api/))
- Karte: [OpenFreeMap](https://openfreemap.org/), © OpenMapTiles, Daten von OpenStreetMap
- Sharing: GBFS-Feeds von nextbike (CC0) und Dott (keine Lizenz im Feed angegeben)
- Icons: [Tabler Icons](https://tabler.io/icons) (MIT), neu bauen mit `npm run icons`
- MapLibre GL JS liegt unter `public/vendor/`, Lizenz in `public/vendor/LICENSE.txt`

## Entwickeln

    npm install
    npm start          # http://localhost:8080
    npm test

## Veröffentlichen

In den Repo-Einstellungen unter *Pages* als Quelle **GitHub Actions** wählen.
