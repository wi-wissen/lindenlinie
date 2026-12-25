# Lindenlinie

Inoffizielle PWA: Live-Abfahrten, Routen (auch zu Fuß), Suche, Favoriten, Leihräder und E-Scooter auf einer Karte.
Nicht kommerziell. Kein Angebot von LVB, nextbike oder Dott.

## Daten

- Fahrplan und Echtzeit: [Transitous](https://transitous.org/sources/) ([Nutzungsregeln](https://transitous.org/api/))
- Karte: [OpenFreeMap](https://openfreemap.org/), © OpenMapTiles, Daten von OpenStreetMap
- Sharing: GBFS-Feeds von nextbike (CC0) und Dott (keine Lizenz im Feed angegeben)
- Baustellen: Stadt Leipzig, [Verkehrsraumeinschränkungen](https://opendata.leipzig.de/dataset/verkehrsraumeinschrankungen-punkte-stadt-leipzig), gefiltert, [Datenlizenz Deutschland Namensnennung 2.0](https://www.govdata.de/dl-de/by-2-0). Die Action holt sie zweimal täglich, weil der Server keine Browser-Zugriffe erlaubt.
- Icons: [Tabler Icons](https://tabler.io/icons) (MIT), neu bauen mit `npm run icons`
- MapLibre GL JS liegt unter `public/vendor/`, Lizenz in `public/vendor/LICENSE.txt`

## Entwickeln

    npm install
    npm run baustellen # aktuelle Baustellen laden
    npm start          # http://localhost:8080
    npm test

## Veröffentlichen

In den Repo-Einstellungen unter *Pages* als Quelle **GitHub Actions** wählen.

GitHub pausiert geplante Läufe in öffentlichen Repos nach 60 Tagen ohne Aktivität. Dann unter *Actions* wieder einschalten.

## Lizenz

[MIT](LICENSE). Die Daten haben eigene Lizenzen, siehe oben.
