# Gopher X Metro

One live map of every University of Minnesota campus bus alongside Metro Transit buses and light rail, so students can see all their transit options in one place.

**Live site:** https://gopher-x-metro.github.io/

Unofficial, student-built project. Not affiliated with or endorsed by the University of Minnesota, Metro Transit, the Metropolitan Council or Peak Transit; their names and marks describe the services shown.

[![Gopher X Metro on an iPhone: live buses, route picker, nearby stops and place search](media/demo.gif)](https://gopher-x-metro.github.io/)

Full-quality video: [media/demo.mp4](media/demo.mp4)

## What it does
- Shows live campus buses (Peak Transit) and Metro Transit buses and light rail on one map: the same campus buses as [Gopher Trip](https://umn.rider.peaktransit.com/).
- Tap a bus for its next stop and delay, check departures at nearby stops, search for a place, and see schedules and service alerts.
- Plans a one-seat trip: pick a campus building or any place, set when you need to arrive, and it says which nearby bus to take, when to leave, and when you'll get there. With a destination set, each departure also shows when that bus reaches it.
- Flags scheduled departures that usually run late, using models from the companion project [Will My Bus Be Late?](https://kennedyjohnson.github.io/metro-transit-delays/).
- Runs free with no paid services: Leaflet + OpenStreetMap for the map, Photon for search, and static JSON built from Metro Transit's GTFS feed. A GitHub Action rebuilds the data and redeploys every Monday and on every push to `main`.

## History
Built in 2024 by **Adam, Ken, Riley, Will, Babacar, Alex, Mike, and Andy** (Social Coding at UMN). In 2026 Ken revived it after the original hosting lapsed, keeping the original team's full commit history. Originals: [2024 repo](https://github.umn.edu/joh20327/Gopher-City-Bus), [2024 website](https://gopher-bus-x-metro-buses.vercel.app/) (no longer maintained).

## Run it locally
```bash
npm install
curl -L -o gtfs.zip https://svc.metrotransit.org/mtgtfs/gtfs.zip
unzip gtfs.zip calendar.txt calendar_dates.txt routes.txt trips.txt shapes.txt stops.txt stop_times.txt -d gtfs
npm run gtfs gtfs
npm start
```
Trip-planner math: `npm run test-itinerary` (plain Node, no dependencies).Campus buses need a Peak Transit key in `.env.local` (`REACT_APP_PEAK_KEY`); without it the Metro Transit side still works.

## Sources and credits

- [Leaflet](https://leafletjs.com/) (BSD-2-Clause) — the map and its layers.
- [MapLibre GL JS](https://maplibre.org/) (BSD-3-Clause) with [OpenFreeMap](https://openfreemap.org/) tiles built from [OpenMapTiles](https://www.openmaptiles.org/) — the vector basemap.
- [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL) — map data; campus buildings come from OpenStreetMap via the Overpass API.
- [Photon](https://photon.komoot.io/) by komoot — place and address search.
- [React](https://react.dev/), [Vite](https://vite.dev/), [Chakra UI](https://chakra-ui.com/), [proj4](https://github.com/proj4js/proj4js) (MIT) — UI, build and projection.
- [GTFS](https://gtfs.org/documentation/schedule/reference/) and [GTFS-Realtime](https://gtfs.org/documentation/realtime/reference/) — feed formats.
- [Metro Transit](https://www.metrotransit.org/nextrip) — bus and light-rail locations, departures, schedules and alerts, from the NexTrip API and GTFS feeds.
- [UMN Peak Transit](https://umn.rider.peaktransit.com/) — campus bus locations and departures.
- [Open-Meteo](https://open-meteo.com/) — weather.
- The usually-late model comes from the companion project [Will My Bus Be Late?](https://kennedyjohnson.github.io/metro-transit-delays/).
- Full licence texts for the bundled libraries: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). `public/data/campus-buildings.json` is OpenStreetMap data under the ODbL (see [public/data/LICENSE](public/data/LICENSE)).

Similar tools: [Gopher Trip](https://umn.rider.peaktransit.com/) (UMN campus buses), [Transit](https://transitapp.com/) (buses and trains everywhere), [Metro Transit Trip Planner](https://www.metrotransit.org/trip-planner).
