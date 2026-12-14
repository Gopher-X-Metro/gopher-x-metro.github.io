# Gopher-X-Metro

Live map of UMN campus buses (Peak Transit) + Metro Transit buses/light rail. React 19 + Vite, TypeScript, Chakra UI, Leaflet (+ maplibre), Tailwind. GitHub Pages, served at the domain root.

## Commands
- Setup: `cd ~/Documents/Github/gopher-x-metro.github.io && npm ci` (Node 22).
- Local data (gitignored `public/gtfs/`; needed for the map). If missing: `cd ~/Documents/Github/gopher-x-metro.github.io && curl -sSfL -o gtfs.zip https://svc.metrotransit.org/mtgtfs/gtfs.zip && unzip -q -o gtfs.zip calendar.txt calendar_dates.txt routes.txt trips.txt shapes.txt stops.txt stop_times.txt -d gtfs && node scripts/build-gtfs.mjs gtfs`
- Verify (same as CI; only unit test is the trip planner): `cd ~/Documents/Github/gopher-x-metro.github.io && npx tsc --noEmit && npm run build`, plus `npm run test-itinerary` when touching `src/backend/Itinerary.mjs`. `npm run knip` finds dead code.
- Run: `npm start` (Vite; port from `.env.local` `PORT`, default 3000). Visual check: `mobile-check http://localhost:3000`, and look at the Map, Schedule and Alerts pages.
- Deploy: push to main = deploy (`.github/workflows/deploy.yml`; also Mondays 10:00 UTC to pick up GTFS changes).

## Rules
- Org repo `Gopher-X-Metro/gopher-x-metro.github.io`, not under KennedyJohnson. Work on a branch + PR to `main`.
- Env vars use CRA-era names: code reads `process.env.REACT_APP_*` / `process.env.PUBLIC_URL`, mapped by `define` in `vite.config.mjs`. Don't switch to `import.meta.env`.
- Secrets: `.env.local` (`REACT_APP_PEAK_KEY`, `PORT`). Never open, print or commit it; ask Ken if a value is needed. CI uses the repo secret `REACT_APP_PEAK_KEY` (it ends up in the bundle). Without it campus buses vanish but everything else works.
- `public/Gopher-X-Metro/index.html` redirects the old `/Gopher-X-Metro/` URL. Keep it.
- `public/data/campus-buildings.json` is committed; regenerate by hand with `npm run build-buildings` (Overpass) only when campus buildings change.

## Edit together
- `public/sw.js`: bump `VERSION` when cached app-shell files change (shell cache-first; `gtfs/` + `data/` network-first; live APIs and tiles never cached).
- `src/backend/Itinerary.mjs` (plain JS so Node can test it) and its types in `src/backend/Itinerary.d.mts`.
- `scripts/build-gtfs.mjs` writes `schedules/index.json`; `Schedule.getTimetable` reads it to skip routes with no timetable (`126`, `FOOTBALL`).
- `src/backend/Delays.ts` `featureRow()` / `TreeModel` mirror `docs/features.js` / `docs/model.js` in `~/Documents/Github/metro-transit-delays`; that repo owns the model and the JSON format `Predictions.ts` reads.

## Done when
- `tsc` and build pass, no console errors at 375px and desktop, and `sw.js` `VERSION` is bumped if needed.
