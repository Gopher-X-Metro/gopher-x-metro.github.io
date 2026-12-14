// Cross-checks what the site shows against the live upstream feeds and the published GTFS.
// Usage: node scripts/verify-live.mjs [--url http://localhost:3210] [--skip-static] [--json]
// Requires the Vite dev server (npm start) and Playwright (repo or global install).
//
// Checks:
//   - 10 stops near campus: Live.getDepartures() vs the NexTrip answer it parsed
//   - active Metro routes: Realtime.getVehicles() vs the NexTrip vehicles answer
//   - campus routes: Peak Transit positions are fresh and on the map
//   - Schedules: public/gtfs/schedules vs trips/stop_times/calendar from Metro Transit's GTFS

import fs from "fs";
import os from "os";
import path from "path";
import readline from "readline";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const base = valueOf("--url") ?? process.env.BASE_URL ?? "http://localhost:3210";
const staticOnly = args.includes("--skip-live");
const skipStatic = args.includes("--skip-static");
const asJson = args.includes("--json");

const report = { live: [], stops: [], vehicles: [], peak: [], static: [], notes: [], errors: [] };

function valueOf(flag) {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
}

function fail(message) {
    report.errors.push(message);
    console.error("ERROR: " + message);
}

/* Playwright: the repo doesn't depend on it; use the global install this machine has */
async function loadPlaywright() {
    for (const candidate of ["playwright", process.env.PLAYWRIGHT_PATH, "/home/ken/.local/lib/node_modules/playwright/index.mjs"].filter(Boolean)) {
        try { return await import(candidate); } catch {}
    }
    throw new Error("Playwright not found. Install it or set PLAYWRIGHT_PATH to its index.mjs.");
}

/** Metro Transit's GTFS sample dates, the same rule as scripts/build-gtfs.mjs */
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const ymd = d => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;

/** Splits one CSV line, respecting quoted fields */
function parseLine(line) {
    const fields = [];
    let field = "", quoted = false;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quoted) {
            if (c === '"' && line[i + 1] === '"') { field += '"'; i++; }
            else if (c === '"') quoted = false;
            else field += c;
        } else if (c === '"') quoted = true;
        else if (c === ",") { fields.push(field); field = ""; }
        else field += c;
    }
    fields.push(field);
    return fields;
}

async function eachRow(file, callback) {
    const lines = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
    let header;
    for await (const line of lines) {
        if (!line.trim()) continue;
        const fields = parseLine(line);
        if (!header) { header = fields.map(h => h.replace(/^\uFEFF/, "")); continue; }
        callback(Object.fromEntries(header.map((h, i) => [h, fields[i]])));
    }
}

/** Downloads and extracts the static GTFS once an hour under /tmp */
async function gtfsFolder() {
    const dir = path.join(os.tmpdir(), "gxm-verify-gtfs");
    const stamp = path.join(dir, "fetched");
    const fresh = fs.existsSync(stamp) && Date.now() - fs.statSync(stamp).mtimeMs < 60 * 60 * 1000;
    if (fresh && fs.existsSync(path.join(dir, "trips.txt"))) return dir;
    fs.mkdirSync(dir, { recursive: true });
    const zip = path.join(os.tmpdir(), "gxm-verify-gtfs.zip");
    console.log("Downloading Metro Transit GTFS…");
    const response = await fetch("https://svc.metrotransit.org/mtgtfs/gtfs.zip");
    if (!response.ok) throw new Error("GTFS download failed: HTTP " + response.status);
    fs.writeFileSync(zip, Buffer.from(await response.arrayBuffer()));
    execFileSync("unzip", ["-q", "-o", zip, "trips.txt", "stop_times.txt", "calendar.txt", "calendar_dates.txt", "feed_info.txt", "-d", dir]);
    fs.writeFileSync(stamp, new Date().toISOString());
    return dir;
}

/** Picks the next matching weekday that isn't a holiday for most services */
function sampleDate(dates, dayIndex, from = new Date()) {
    const d = new Date(from);
    d.setHours(12, 0, 0, 0);
    for (let i = 0; i < 21; i++, d.setDate(d.getDate() + 1)) {
        if (d.getDay() !== dayIndex) continue;
        const date = ymd(d);
        if (dates.filter(x => x.date === date).length < 5) return date;
    }
    return ymd(d);
}

function runsService(calendar, dates, service, date) {
    const exception = dates.find(x => x.service_id === service && x.date === date);
    if (exception) return exception.exception_type === "1";
    const c = calendar.find(x => x.service_id === service);
    if (!c || !(c.start_date <= date && date <= c.end_date)) return false;
    const day = new Date(date.slice(0, 4) + "-" + date.slice(4, 6) + "-" + date.slice(6) + "T12:00").getDay();
    return c[DAYS[day]] === "1";
}

/** Trip counts per direction/day from the published GTFS, plus the sample dates used */
async function sourceSchedule(routeIds) {
    const dir = await gtfsFolder();
    const calendar = [], dates = [];
    await eachRow(path.join(dir, "calendar.txt"), row => calendar.push(row));
    await eachRow(path.join(dir, "calendar_dates.txt"), row => dates.push(row));
    const trips = new Map();
    await eachRow(path.join(dir, "trips.txt"), row => {
        if (routeIds.includes(row.route_id)) trips.set(row.trip_id, { route: row.route_id, service: row.service_id, direction: row.direction || row.direction_id });
    });
    // First stop's departure time per trip, for the route's trips only
    const first = new Map();
    await eachRow(path.join(dir, "stop_times.txt"), row => {
        if (!trips.has(row.trip_id)) return;
        const sequence = Number(row.stop_sequence);
        const current = first.get(row.trip_id);
        if (current && sequence >= current.sequence) return;
        const [h, m] = row.departure_time.split(":").map(Number);
        first.set(row.trip_id, { sequence, seconds: h * 3600 + m * 60 });
    });
    const dayIndex = { Weekday: 3, Saturday: 6, Sunday: 0 };
    const result = { dates: {}, counts: {}, feed: {} };
    for (const [name, index] of Object.entries(dayIndex)) {
        const date = sampleDate(dates, index);
        const monday = new Date(date.slice(0, 4) + "-" + date.slice(4, 6) + "-" + date.slice(6) + "T12:00").getDay();
        result.dates[name] = { date, weekday: DAYS[monday], expected: DAYS[index] };
        result.feed[name] = new Map();
        for (const [tripId, info] of trips) {
            if (!first.has(tripId) || !runsService(calendar, dates, info.service, date)) continue;
            const key = info.route + "|" + info.direction;
            const entry = result.feed[name].get(key) ?? { trips: 0, earliest: Infinity, latest: 0 };
            const seconds = first.get(tripId).seconds;
            entry.trips++;
            entry.earliest = Math.min(entry.earliest, seconds);
            entry.latest = Math.max(entry.latest, seconds);
            result.feed[name].set(key, entry);
        }
    }
    let feedDate = "";
    try {
        await eachRow(path.join(dir, "feed_info.txt"), row => { feedDate = row.feed_start_date + " – " + row.feed_end_date; });
    } catch {}
    result.feedDate = feedDate;
    return result;
}

function clock(seconds) {
    const minutes = Math.round(seconds / 60) % (24 * 60);
    const h = Math.floor(minutes / 60), m = minutes % 60;
    return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** "7:02 PM" or "7:02" in the browser's locale, as the app builds it */
function localeClock(time, locale) {
    return new Date(time * 1000).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}

/** Minutes parsed from a departure label, or null for a clock time */
function textMinutes(text) {
    if (/^due/i.test(text)) return 0;
    const minutes = /^(\d+)\s*min/i.exec(text);
    return minutes ? Number(minutes[1]) : null;
}

function describe(departure) {
    return `${departure.routeName} ${departure.tripId} ${departure.direction} @${departure.time} (${departure.text})`;
}

/** Compares the app's departures with the NexTrip answer it parsed */
function compareStop(stop, app, raw, campusRoutes, locale, capturedAt) {
    const issues = [];
    const source = raw.departures ?? [];
    const byTrip = new Map(source.map(d => [String(d.trip_id), d]));
    const appTrips = app.departures.map(d => d.tripId);
    const seen = new Set();

    for (const departure of app.departures) {
        const original = byTrip.get(departure.tripId);
        if (!original) { issues.push(`app has trip ${departure.tripId} (${departure.routeName}) that the feed does not`); continue; }
        if (seen.has(departure.tripId)) issues.push(`duplicate departure ${describe(departure)}`);
        seen.add(departure.tripId);
        if (String(departure.routeId) !== String(original.route_id)) issues.push(`${departure.tripId}: route ${departure.routeId} vs feed ${original.route_id}`);
        const shortName = original.route_short_name ?? original.route_id;
        if (departure.routeName !== String(shortName)) issues.push(`${departure.tripId}: route name "${departure.routeName}" vs feed "${shortName}"`);
        if (departure.direction !== original.direction_text) issues.push(`${departure.tripId}: direction "${departure.direction}" vs feed "${original.direction_text}"`);
        if (departure.description !== original.description) issues.push(`${departure.tripId}: destination "${departure.description}" vs feed "${original.description}"`);

        const campus = campusRoutes.includes(String(original.route_id));
        if (!campus) {
            if (departure.actual !== original.actual) issues.push(`${departure.tripId}: live flag ${departure.actual} vs feed ${original.actual}`);
            if (Number(departure.time) !== Number(original.departure_time)) issues.push(`${departure.tripId}: time ${departure.time} vs feed ${original.departure_time}`);
        } else if (!departure.actual) {
            // withCampusTimes only rewrites the first N campus trips; later timetable trips keep their own flag
            if (departure.time !== Number(original.departure_time)) issues.push(`${departure.tripId}: live campus time ${departure.time} differs but is not marked live`);
        }

        // The label has to agree with the epoch time it came with
        const minutes = Math.round((departure.time * 1000 - capturedAt) / 60000);
        const label = textMinutes(departure.text);
        if (label !== null) {
            if (Math.abs(label - Math.max(0, minutes)) > 1) issues.push(`${departure.tripId}: "${departure.text}" vs ${minutes} min from ${departure.time}`);
        } else {
            const expected = localeClock(departure.time, locale);
            if (departure.text !== expected) issues.push(`${departure.tripId}: clock "${departure.text}" vs "${expected}"`);
        }
    }

    for (const original of source) {
        if (campusRoutes.includes(String(original.route_id))) continue;
        if (!seen.has(String(original.trip_id))) issues.push(`feed trip ${original.trip_id} (${original.route_id}) missing from the app`);
    }

    // Campus routes swap timetable rows for Peak's live arrivals; show how many changed
    const campusSource = source.filter(d => campusRoutes.includes(String(d.route_id))).length;
    const campusShown = app.departures.filter(d => campusRoutes.includes(String(d.routeId))).length;

    // Order: the app sorts by time; non-campus trips must keep their feed order
    for (let i = 1; i < app.departures.length; i++)
        if (app.departures[i].time < app.departures[i - 1].time) issues.push(`departures out of order at ${describe(app.departures[i])}`);

    return { stop: stop.id, name: stop.name, source: source.length, shown: app.departures.length, campus: { source: campusSource, shown: campusShown }, issues };
}

/** Compares vehicle lists; duplicates in the feed are collapsed the way the map keys them */
function compareVehicles(routeId, app, raw, now) {
    const issues = [];
    // The rail feed lists some trains twice, and can pair a real position with a 0,0 placeholder
    const groups = new Map();
    for (const vehicle of raw ?? []) {
        const key = String(vehicle.trip_id);
        groups.set(key, [...(groups.get(key) ?? []), vehicle]);
    }
    const seenRaw = new Map();
    const unusable = [];
    for (const [tripId, entries] of groups) {
        const valid = entries.filter(v => validPosition(v.latitude, v.longitude, v.location_time));
        if (!valid.length) { unusable.push(entries[0]); continue; }
        // Keep the newest report of a trip that appears more than once
        const newest = valid.reduce((a, b) => Number(b.location_time) > Number(a.location_time) ? b : a);
        if (valid.some(v => v.latitude !== newest.latitude || v.longitude !== newest.longitude))
            issues.push(`${tripId}: feed reports the same trip at two different positions`);
        seenRaw.set(tripId, newest);
    }
    const appByTrip = new Map((app ?? []).map(v => [String(v.trip_id), v]));
    const stale = [...seenRaw.values()].filter(v => now / 1000 - Number(v.location_time) > 15 * 60).length;
    for (const [tripId, vehicle] of seenRaw) {
        const shown = appByTrip.get(tripId);
        if (!shown) { issues.push(`${tripId}: in the feed but missing from Realtime.getVehicles`); continue; }
        if (shown.latitude !== vehicle.latitude || shown.longitude !== vehicle.longitude)
            issues.push(`${tripId}: app ${shown.latitude},${shown.longitude} vs feed ${vehicle.latitude},${vehicle.longitude}`);
        if (shown.timestamp !== vehicle.location_time) issues.push(`${tripId}: timestamp ${shown.timestamp} vs location_time ${vehicle.location_time}`);
    }
    // A trip with only a placeholder has no position to draw
    for (const vehicle of unusable) {
        const tripId = String(vehicle.trip_id);
        if (appByTrip.has(tripId)) issues.push(`${tripId}: unusable position ${vehicle.latitude},${vehicle.longitude} at ${vehicle.location_time} was not dropped`);
    }
    for (const tripId of appByTrip.keys())
        if (!seenRaw.has(tripId) && !unusable.some(v => String(v.trip_id) === tripId))
            issues.push(`${tripId}: returned by the app but not in the feed`);
    return {
        route: routeId,
        raw: (raw ?? []).length,
        feed: seenRaw.size,
        shown: (app ?? []).length,
        trips: appByTrip.size,
        invalid: unusable.length,
        stale,
        issues,
    };
}

function validPosition(lat, lng, time) {
    return Number.isFinite(lat) && Number.isFinite(lng) && lat >= 43.4 && lat <= 49.5 && lng >= -97.6 && lng <= -89
        && Number(time) > 0;
}

async function main() {
    const stopsFile = path.join(root, "public", "gtfs", "stops.json");
    if (!fs.existsSync(stopsFile)) throw new Error("public/gtfs/stops.json is missing. See AGENTS.md for generating it.");

    if (!staticOnly) await checkLiveStopsAndVehicles();
    if (!skipStatic) await checkStatic();

    print();
    process.exitCode = report.errors.length || report.stops.some(s => s.issues.length) || report.vehicles.some(v => v.issues.length)
        || report.peak.some(p => p.issues.length) ? 1 : 0;
}

async function checkLiveStopsAndVehicles() {
    const playwright = await loadPlaywright();
    const browser = await playwright.chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const consoleErrors = [];
    page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
    page.on("pageerror", error => consoleErrors.push("pageerror: " + error.message));
    // Keep the Nearby panel from loading its own stops before the checks do, and record feed answers
    // from the first request (the sidebar checks vehicles for every route on load)
    await page.addInitScript(() => {
        try { localStorage.setItem("gxm-nearby-closed", "1"); } catch {}
        const entries = [];
        const original = window.fetch;
        window.fetch = async function (input, init) {
            const response = await original.call(this, input, init);
            try {
                const url = typeof input === "string" ? input : input.url;
                if (response.ok && /svc\.metrotransit\.org\/nextrip|peaktransit\.com/.test(url)) {
                    // Read the copy before handing the response back, so it is recorded when the app uses it
                    const body = await response.clone().text();
                    entries.push({ url, body, at: Date.now() });
                }
            } catch {}
            return response;
        };
        window.__feedRecorder = entries;
    });
    // No routes on the map: the map loads without opening any stop popup
    await page.goto(base + "/?route=", { waitUntil: "load" });
    await page.waitForTimeout(1500);

    const stopIds = campusStops();
    const result = await page.evaluate(async stopIds => {
        const Live = (await import("/src/backend/Live.ts")).default;
        const Peak = (await import("/src/backend/Peak.ts")).default;
        const out = [];
        const recorded = (pattern) => window.__feedRecorder.filter(e => pattern.test(e.url)).at(-1);
        for (const stop of stopIds) {
            const app = await Live.getDepartures(stop.id);
            const entry = recorded(new RegExp("/nextrip/" + stop.id + "(?:\\?|$)"));
            out.push({
                stop,
                app,
                raw: entry ? JSON.parse(entry.body) : null,
                capturedAt: entry?.at ?? Date.now(),
                campusRoutes: Object.keys(Peak.UNIVERSITY_ROUTES),
                locale: navigator.language,
            });
        }
        return out;
    }, stopIds.map(({ id, name }) => ({ id, name })));

    for (const item of result) {
        if (!item.raw) { report.errors.push(`no NexTrip answer recorded for stop ${item.stop.id}`); continue; }
        report.stops.push(compareStop(item.stop, item.app, item.raw, item.campusRoutes, item.locale, item.capturedAt));
    }

    const routes = await page.evaluate(async () => {
        const Realtime = (await import("/src/backend/Realtime.ts")).default;
        const routes = await Realtime.getRoutes();
        return (routes ?? []).map(r => r.route_id);
    });
    const wanted = ["2", "3", "10", "18", "21", "901", "902"].filter(id => routes.includes(id));
    const vehicles = await page.evaluate(async routeIds => {
        const Realtime = (await import("/src/backend/Realtime.ts")).default;
        const out = [];
        for (const routeId of routeIds) {
            const before = window.__feedRecorder.length;
            const app = await Realtime.getVehicles(routeId);
            const entry = window.__feedRecorder.slice(before).find(e => e.url.endsWith("/nextrip/vehicles/" + routeId))
                ?? window.__feedRecorder.filter(e => e.url.endsWith("/nextrip/vehicles/" + routeId)).at(-1);
            out.push({ routeId, app, raw: entry ? JSON.parse(entry.body) : null });
        }
        return out;
    }, wanted);
    for (const item of vehicles) {
        if (!item.raw) { report.errors.push(`no vehicles answer recorded for route ${item.routeId}`); continue; }
        report.vehicles.push(compareVehicles(item.routeId, item.app, item.raw, Date.now()));
    }

    // Campus buses: live positions from Peak, and the same buses drawn on the map
    const campus = ["121", "122"];
    const peak = await page.evaluate(async routeIds => {
        const Realtime = (await import("/src/backend/Realtime.ts")).default;
        const out = [];
        for (const routeId of routeIds) {
            const now = Date.now() / 1000;
            const buses = (await Realtime.getVehicles(routeId)) ?? [];
            out.push({
                routeId,
                count: buses.length,
                buses: buses.map(bus => ({
                    tripId: bus.trip_id,
                    lat: bus.latitude,
                    lng: bus.longitude,
                    time: bus.timestamp,
                    age: now - Number(bus.timestamp),
                    routeID: bus.routeID,
                })),
            });
        }
        return out;
    }, campus);
    for (const item of peak) {
        const issues = [];
        for (const bus of item.buses) {
            if (!bus.tripId || !String(bus.tripId).startsWith("peak-")) issues.push(`trip id ${bus.tripId} is not peak-<vehicle>`);
            if (!validPosition(bus.lat, bus.lng, bus.time)) issues.push(`${bus.tripId}: unusable position ${bus.lat},${bus.lng} at ${bus.time}`);
            if (!(bus.age >= -60 && bus.age < 120)) issues.push(`${bus.tripId}: position ${Math.round(bus.age)} s old`);
        }
        report.peak.push({ route: item.routeId, count: item.count, issues });
    }

    // Vehicles drawn for route 2 and the Green Line, counted from the map's route tags
    for (const [routeId, tag] of [["2", "2"], ["902", "Green"]]) {
        await page.goto(base + "/?route=" + routeId, { waitUntil: "load" });
        await page.waitForTimeout(9000);
        const tags = await page.evaluate(() => [...document.querySelectorAll(".route-tag")].map(e => e.textContent));
        const shown = tags.filter(text => text === tag).length;
        const source = report.vehicles.find(v => v.route === routeId);
        report.live.push({ what: `map markers for route ${routeId}`, shown, source: source ? source.feed - source.invalid - source.stale : "not checked" });
    }

    if (consoleErrors.length) report.notes.push(`console errors: ${consoleErrors.join(" | ")}`);
    await browser.close();
}

/** 10 stops around campus: the closest to Coffman Union, plus Coffman */
function campusStops() {
    const stops = JSON.parse(fs.readFileSync(path.join(root, "public", "gtfs", "stops.json"), "utf8"));
    const center = { lat: 44.9735, lng: -93.2358 };
    const meters = ([, , lat, lng]) => Math.hypot((lat - center.lat) * 111000, (lng - center.lng) * 79000);
    const nearest = [...stops].sort((a, b) => meters(a) - meters(b)).slice(0, 10)
        .map(([id, name]) => ({ id, name }));
    if (!nearest.some(stop => stop.id === "13209")) {
        const coffman = stops.find(([id]) => id === "13209");
        if (coffman) nearest[nearest.length - 1] = { id: coffman[0], name: coffman[1] };
    }
    return nearest;
}

async function checkStatic() {
    const routes = ["121", "2"];
    let source;
    try { source = await sourceSchedule(routes); }
    catch (error) { fail("static GTFS check failed: " + error.message); return; }

    // The sample date must be the weekday its section claims; a UTC/local mix-up shifts it by one
    for (const [day, info] of Object.entries(source.dates)) {
        if (info.weekday !== info.expected)
            report.errors.push(`schedule sample for ${day} is ${info.date} (${info.weekday}), not a ${info.expected}`);
    }

    const playwright = await loadPlaywright();
    const browser = await playwright.chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    for (const routeId of routes) {
        const file = path.join(root, "public", "gtfs", "schedules", routeId + ".json");
        const generated = JSON.parse(fs.readFileSync(file, "utf8"));
        const mtime = fs.statSync(file).mtime.toISOString().slice(0, 10);
        for (const day of ["Weekday", "Saturday", "Sunday"]) {
            for (const direction of generated[day] ?? []) {
                const feed = source.feed[day].get(routeId + "|" + direction.direction);
                const entry = {
                    route: routeId,
                    day,
                    direction: direction.direction,
                    generated: direction.trips,
                    feed: feed?.trips ?? 0,
                    fileDate: mtime,
                    sample: source.dates[day].date,
                    feedDate: source.feedDate,
                    issues: [],
                };
                if (entry.generated !== entry.feed) {
                    entry.issues.push(`${day} ${direction.direction}: schedule file has ${entry.generated} trips, the published feed has ${entry.feed}`);
                }
                const earliest = feed?.earliest ?? 0;
                if (feed && direction.spans.length) {
                    const first = direction.spans[0][0];
                    // The app rounds start times to the minute; within 2 minutes is the same first trip
                    if (Math.abs(first - earliest) > 120)
                        entry.issues.push(`${day} ${direction.direction}: first trip ${clock(first)} vs feed ${clock(earliest)}`);
                }
                report.static.push(entry);
            }
        }
    }

    // The Schedules page must render the file it loads
    await page.goto(base + "/", { waitUntil: "load" });
    await page.waitForTimeout(2000);
    await page.getByRole("button", { name: "Schedules" }).click();
    await page.waitForTimeout(1500);
    const text = await page.locator(".schedules-page:visible").innerText();
    const route121 = JSON.parse(fs.readFileSync(path.join(root, "public", "gtfs", "schedules", "121.json"), "utf8"));
    const weekday = route121.Weekday?.[0];
    if (!weekday) report.errors.push("route 121 has no weekday schedule in public/gtfs");
    else {
        const firstSpan = `${clock(weekday.spans[0][0])} – ${clock(weekday.spans[0][1])}`;
        if (!text.includes(firstSpan)) report.errors.push(`Schedules page does not show "${firstSpan}"`);
        if (!text.includes(clock(weekday.spans.at(-1)[1]))) report.errors.push("Schedules page is missing the last weekday span");
    }
    await browser.close();
}

function print() {
    if (asJson) {
        console.log(JSON.stringify(report, null, 2));
        return;
    }
    console.log(`\nCross-check against ${base}\n`);
    console.log("STOPS (Live.getDepartures vs NexTrip)");
    for (const stop of report.stops) {
        const status = stop.issues.length ? `MISMATCH (${stop.issues.length})` : "ok";
        console.log(`  ${stop.stop.padEnd(6)} ${stop.name.slice(0, 38).padEnd(40)} feed ${String(stop.source).padStart(2)}  shown ${String(stop.shown).padStart(2)}  ${status}`);
        for (const issue of stop.issues.slice(0, 5)) console.log("      - " + issue);
    }
    console.log("\nVEHICLES (Realtime.getVehicles vs NexTrip)");
    for (const route of report.vehicles) {
        const status = route.issues.length ? `MISMATCH (${route.issues.length})` : "ok";
        console.log(`  route ${route.route.padEnd(4)} feed ${String(route.raw).padStart(2)} entries, ${String(route.feed).padStart(2)} trips, ${String(route.invalid).padStart(2)} unusable, ${String(route.stale).padStart(2)} stale  app ${String(route.shown).padStart(2)} entries, ${String(route.trips).padStart(2)} trips  ${status}`);
        for (const issue of route.issues.slice(0, 5)) console.log("      - " + issue);
    }
    console.log("\nCAMPUS (Peak Transit positions)");
    for (const route of report.peak) {
        const status = route.issues.length ? `PROBLEM (${route.issues.length})` : "ok";
        console.log(`  route ${route.route}  ${route.count} buses  ${status}`);
        for (const issue of route.issues.slice(0, 5)) console.log("      - " + issue);
    }
    console.log("\nMAP MARKERS");
    for (const item of report.live) console.log(`  ${item.what}: ${item.shown} shown, ${item.source} valid feed positions`);
    console.log("\nSCHEDULES (public/gtfs vs published GTFS)");
    for (const entry of report.static) {
        const status = entry.issues.length ? "MISMATCH" : "ok";
        console.log(`  ${entry.route} ${entry.day.padEnd(8)} ${entry.direction.padEnd(2)} file ${String(entry.generated).padStart(3)}  feed ${String(entry.feed).padStart(3)}  sample ${entry.sample}  ${status}`);
        for (const issue of entry.issues) console.log("      - " + issue);
    }
    for (const entry of report.stops) {
        if (!entry.campus || entry.campus.source === entry.campus.shown) continue;
        console.log(`\nINFO: stop ${entry.stop} campus routes: ${entry.campus.source} timetable rows replaced by ${entry.campus.shown} live Peak arrivals`);
    }
    for (const note of report.notes) console.log("\nNOTE: " + note);
    for (const error of report.errors) console.log("ERROR: " + error);
    const mismatches = report.stops.reduce((n, s) => n + s.issues.length, 0) + report.vehicles.reduce((n, v) => n + v.issues.length, 0)
        + report.peak.reduce((n, p) => n + p.issues.length, 0) + report.static.reduce((n, s) => n + s.issues.length, 0);
    console.log(`\n${report.stops.length} stops, ${report.vehicles.length} routes, ${report.static.length} schedule rows: ${mismatches} mismatches, ${report.errors.length} errors`);
}

await main();
