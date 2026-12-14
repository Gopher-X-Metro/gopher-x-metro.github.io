// Converts Metro Transit's static GTFS feed into small JSON files the site loads directly.
// Usage: node scripts/build-gtfs.mjs <folder with extracted gtfs .txt files>
// Output: public/gtfs/{calendar.json, stops.json, travel-times.json, schedules/<route_id>.json,
//         routes/<route_id>.json, patterns/<route_id>.json, shapes/<shape_id>.json}

import fs from "fs";
import path from "path";
import readline from "readline";

const source = process.argv[2];
const output = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1")), "..", "public", "gtfs");

if (!source) {
    console.error("Usage: node scripts/build-gtfs.mjs <gtfs folder>");
    process.exit(1);
}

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

/** Seconds since midnight of a GTFS time ("25:10:00" for a trip past midnight) */
function clockSeconds(text) {
    if (!text) return undefined;
    const [h, m, s] = text.split(":").map(Number);
    return h * 3600 + m * 60 + (s || 0);
}

/** Streams each row of a GTFS file as an object */
async function eachRow(file, callback) {
    const lines = readline.createInterface({ input: fs.createReadStream(path.join(source, file)), crlfDelay: Infinity });
    let header;
    for await (const line of lines) {
        if (!line.trim()) continue;
        const fields = parseLine(line);
        if (!header) { header = fields.map(h => h.replace(/^﻿/, "")); continue; }
        callback(Object.fromEntries(header.map((h, i) => [h, fields[i]])));
    }
}

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(path.join(output, "routes"), { recursive: true });
fs.mkdirSync(path.join(output, "shapes"), { recursive: true });

// Calendar
const calendar = [], dates = [];
await eachRow("calendar.txt", row => calendar.push(row));
await eachRow("calendar_dates.txt", row => dates.push(row));
fs.writeFileSync(path.join(output, "calendar.json"), JSON.stringify({ calendar, dates }));

// Stops as [stop_id, name, lat, lon] for the nearby-stops list
const stops = [];
await eachRow("stops.txt", row => {
    if (!row.location_type || row.location_type === "0")
        stops.push([row.stop_id, row.stop_name, Number(Number(row.stop_lat).toFixed(5)), Number(Number(row.stop_lon).toFixed(5))]);
});
fs.writeFileSync(path.join(output, "stops.json"), JSON.stringify(stops));

// Routes and the unique service/shape pairs of their trips
const routes = new Map();
const tripInfo = new Map();
await eachRow("routes.txt", row => routes.set(row.route_id, { route: row, trips: new Map() }));
await eachRow("trips.txt", row => {
    routes.get(row.route_id)?.trips.set(row.service_id + "|" + row.shape_id, { service_id: row.service_id, shape_id: row.shape_id });
    tripInfo.set(row.trip_id, { route: row.route_id, service: row.service_id, direction: row.direction || row.direction_id, directionId: row.direction_id, headsign: row.trip_headsign });
});
for (const [routeId, { route, trips }] of routes)
    fs.writeFileSync(path.join(output, "routes", routeId + ".json"), JSON.stringify({ route, trips: [...trips.values()] }));

// Schedules: for a sample weekday, Saturday and Sunday, when each route runs and how often
const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
// Local calendar date as YYYYMMDD: toISOString would convert to UTC, which after 6 PM Central is the next day
const ymd = d => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
function sampleDate(dayIndex) {
    // The next matching day that isn't a holiday-style exception for most services
    const d = new Date();
    for (let i = 0; i < 21; i++, d.setDate(d.getDate() + 1)) {
        if (d.getDay() !== dayIndex) continue;
        const date = ymd(d);
        if (dates.filter(x => x.date === date).length < 5) return date;
    }
    return ymd(d);
}
function runs(service, date) {
    const exception = dates.find(x => x.service_id === service && x.date === date);
    if (exception) return exception.exception_type === "1";
    const c = calendar.find(x => x.service_id === service);
    return !!c && c.start_date <= date && date <= c.end_date && c[days[new Date(date.slice(0, 4) + "-" + date.slice(4, 6) + "-" + date.slice(6) + "T12:00").getDay()]] === "1";
}
const firstStop = new Map(); // trip_id -> [sequence, seconds]
const tripStops = new Map(); // trip_id -> [[sequence, stop_id, arrival seconds]]
await eachRow("stop_times.txt", row => {
    const seq = Number(row.stop_sequence), current = firstStop.get(row.trip_id);
    if (!tripStops.has(row.trip_id)) tripStops.set(row.trip_id, []);
    tripStops.get(row.trip_id).push([seq, row.stop_id, clockSeconds(row.arrival_time || row.departure_time)]);
    if (!current || seq < current[0]) {
        const [h, m] = row.departure_time.split(":").map(Number);
        firstStop.set(row.trip_id, [seq, h * 3600 + m * 60]);
    }
});
const dayTypes = { Weekday: sampleDate(3), Saturday: sampleDate(6), Sunday: sampleDate(0) };
const schedules = new Map();
for (const [tripId, info] of tripInfo) {
    const start = firstStop.get(tripId);
    if (!start) continue;
    for (const [dayType, date] of Object.entries(dayTypes)) {
        if (!runs(info.service, date)) continue;
        const route = schedules.get(info.route) ?? {};
        const key = info.direction;
        route[dayType] ??= {};
        route[dayType][key] ??= { headsigns: {}, starts: [] };
        route[dayType][key].starts.push(start[1]);
        route[dayType][key].headsigns[info.headsign] = (route[dayType][key].headsigns[info.headsign] ?? 0) + 1;
        schedules.set(info.route, route);
    }
}
/** Groups trip start times into spans that share a similar frequency */
function spans(starts) {
    starts.sort((a, b) => a - b);
    const round = gap => gap <= 12 ? Math.round(gap) : Math.round(gap / 5) * 5;
    const out = [];
    for (let i = 0; i < starts.length; i++) {
        const gap = i + 1 < starts.length ? round((starts[i + 1] - starts[i]) / 60) : null;
        const last = out[out.length - 1];
        if (last && gap !== null && last.every !== null && Math.abs(last.every - gap) <= Math.max(2, last.every * 0.25) && gap <= 90) {
            last.to = starts[i + 1];
            last.gaps.push(gap);
        } else if (gap !== null && gap <= 90) out.push({ from: starts[i], to: starts[i + 1], every: gap, gaps: [gap] });
        else if (!last || last.to !== starts[i]) out.push({ from: starts[i], to: starts[i], every: null, gaps: [] });
    }
    return out.map(span => {
        const median = span.gaps.length ? span.gaps.sort((a, b) => a - b)[Math.floor(span.gaps.length / 2)] : null;
        return [span.from, span.to, median];
    });
}
fs.mkdirSync(path.join(output, "schedules"), { recursive: true });
for (const [routeId, route] of schedules) {
    const out = {};
    for (const [dayType, directions] of Object.entries(route))
        out[dayType] = Object.entries(directions).map(([direction, d]) => ({
            direction,
            headsign: Object.entries(d.headsigns).sort((a, b) => b[1] - a[1])[0][0],
            trips: d.starts.length,
            spans: spans(d.starts),
        }));
    fs.writeFileSync(path.join(output, "schedules", routeId + ".json"), JSON.stringify(out));
}
// Which routes have a timetable, so the site asks only for those (campus-only Peak routes have none)
fs.writeFileSync(path.join(output, "schedules", "index.json"), JSON.stringify([...schedules.keys()].sort()));

// Stop patterns: each route's unique ordered stop lists, and which pattern each trip follows
const patterns = new Map(); // route_id -> { patterns: string[][], index: Map<key, number>, trips: {} }
for (const [tripId, stopList] of tripStops) {
    const routeId = tripInfo.get(tripId)?.route;
    if (!routeId) continue;
    const stopIds = stopList.sort((a, b) => a[0] - b[0]).map(s => s[1]);
    const key = stopIds.join(",");
    if (!patterns.has(routeId)) patterns.set(routeId, { patterns: [], index: new Map(), trips: {} });
    const route = patterns.get(routeId);
    if (!route.index.has(key)) { route.index.set(key, route.patterns.length); route.patterns.push(stopIds); }
    route.trips[tripId] = route.index.get(key);
}
fs.mkdirSync(path.join(output, "patterns"), { recursive: true });
for (const [routeId, route] of patterns)
    fs.writeFileSync(path.join(output, "patterns", routeId + ".json"), JSON.stringify({ patterns: route.patterns, trips: route.trips }));

// Ride times: for each route pattern, the median seconds from its first stop at every stop, so the trip planner
// can say how long a ride to a stop near a destination takes. Stop ids become indexes into one shared list, and
// every number is an integer, to keep the file small.
const patternTimes = new Map(); // route_id -> per pattern index: cumulative seconds of each trip
const patternDirections = new Map(); // route_id -> per pattern index: direction_id
for (const [tripId, rows] of tripStops) {
    const info = tripInfo.get(tripId);
    const routeId = info?.route;
    const ordered = rows.slice().sort((a, b) => a[0] - b[0]);
    const index = patterns.get(routeId)?.index.get(ordered.map(row => row[1]).join(","));
    if (index === undefined) continue;
    // Metro Transit times every stop; a feed that leaves interpolated times blank skips those trips
    const base = ordered[0][2];
    if (base === undefined || ordered.some(row => row[2] === undefined)) continue;
    if (!patternTimes.has(routeId)) patternTimes.set(routeId, []);
    const patternsTimes = patternTimes.get(routeId);
    patternsTimes[index] ??= [];
    patternsTimes[index].push(ordered.map(row => row[2] - base));
    if (!patternDirections.has(routeId)) patternDirections.set(routeId, []);
    patternDirections.get(routeId)[index] ??= Number(info.directionId) || 0;
}
/** Middle value of a list of numbers */
function median(values) {
    const sorted = values.slice().sort((a, b) => a - b);
    return sorted[Math.floor((sorted.length - 1) / 2)];
}
const travelStops = [], travelStopIndex = new Map();
const travel = {};
for (const [routeId, route] of patterns) {
    const times = patternTimes.get(routeId);
    if (!times) continue;
    travel[routeId] = route.patterns.map((stopIds, index) => {
        const trips = times[index];
        if (!trips?.length) return undefined;
        const s = stopIds.map(id => {
            if (!travelStopIndex.has(id)) { travelStopIndex.set(id, travelStops.length); travelStops.push(id); }
            return travelStopIndex.get(id);
        });
        const t = stopIds.map((_, i) => Math.round(median(trips.map(trip => trip[i]))));
        return { s, t, d: patternDirections.get(routeId)[index] ?? 0 };
    }).filter(Boolean);
}
fs.writeFileSync(path.join(output, "travel-times.json"), JSON.stringify({ stops: travelStops, routes: travel }));

// Shapes as ordered [lat, lon] points
const shapes = new Map();
await eachRow("shapes.txt", row => {
    if (!shapes.has(row.shape_id)) shapes.set(row.shape_id, []);
    shapes.get(row.shape_id).push([Number(row.shape_pt_sequence), Number(row.shape_pt_lat), Number(row.shape_pt_lon)]);
});
for (const [shapeId, points] of shapes)
    fs.writeFileSync(path.join(output, "shapes", shapeId + ".json"), JSON.stringify(points.sort((a, b) => a[0] - b[0]).map(p => [p[1], p[2]])));

console.log(`Wrote ${routes.size} routes and ${shapes.size} shapes to ${output}`);
console.log(`Travel times: ${Object.keys(travel).length} routes, ${travelStops.length} stops, ${fs.statSync(path.join(output, "travel-times.json")).size} bytes`);
