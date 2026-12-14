# Gopher X Metro

One live map of every University of Minnesota campus bus alongside Metro Transit buses and light rail, so students can see all their transit options in one place.

**Live site:** https://gopher-x-metro.github.io/

[![Gopher X Metro on an iPhone: live buses, route picker, nearby stops and place search](media/demo.gif)](https://gopher-x-metro.github.io/)

Full-quality video: [media/demo.mp4](media/demo.mp4)

## What it does
- Shows live campus buses (Peak Transit) and Metro Transit buses and light rail on one map, styled like the [Gopher Trip site](https://umn.rider.peaktransit.com/).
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

Built with TypeScript, React, Vite, Leaflet, GTFS / GTFS-Realtime, and the Metro Transit and Peak Transit APIs. Map data © OpenStreetMap contributors.
