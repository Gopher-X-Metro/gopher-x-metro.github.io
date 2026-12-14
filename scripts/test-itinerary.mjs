// Checks the trip planner's math against a synthetic travel-times file: node scripts/test-itinerary.mjs
import assert from "node:assert/strict";
import { distance, walkMinutes, findRide, planTrips } from "../src/backend/Itinerary.mjs";

// Two stops on a route, B right at the destination. D1 takes 10 minutes, D2 takes 50.
const ORIGIN = { lat: 44.97, lng: -93.23 };
const DESTINATION = { lat: 44.97, lng: -93.23 };
const BOARD = { id: "A", name: "Board here", ...ORIGIN };
const ALIGHT = { id: "B", name: "Alight here", lat: 44.97, lng: -93.23 };
const HALF_MILE = { id: "F", name: "Half a mile away", lat: 44.977, lng: -93.23 };
const FAR = { id: "C", name: "Far from the destination", lat: 45.0, lng: -93.23 };

const travel = {
    stops: ["A", "B", "C", "F"],
    routes: {
        D1: [{ s: [0, 1], t: [0, 600] }],
        D2: [{ s: [0, 1], t: [0, 3000] }],
        // Serves the boarding stop and a stop three kilometers from the destination, so no ride helps
        X1: [{ s: [0, 2], t: [0, 600] }],
        // Runs the other way: the destination stop comes before the boarding stop
        Y1: [{ s: [1, 0], t: [0, 600] }],
    },
};
const stopCoords = new Map([BOARD, ALIGHT, HALF_MILE, FAR].map(stop => [stop.id, { lat: stop.lat, lng: stop.lng }]));
const stopNames = new Map([BOARD, ALIGHT, HALF_MILE, FAR].map(stop => [stop.id, stop.name]));

const MINUTE = 60 * 1000;
const at = (hour, minute, second = 0) => new Date(2026, 0, 5, hour, minute, second).getTime();
const departure = (hour, minute, routeId, extra = {}) => ({
    tripId: routeId + hour + minute, routeId, routeName: routeId, time: at(hour, minute) / 1000, actual: false, ...extra,
});
const plan = (options) => planTrips({
    now: at(9, 50), arriveBy: at(10, 20), origin: ORIGIN, destination: DESTINATION,
    stops: [{ ...BOARD, departures: [] }], travel, stopCoords, stopNames, ...options,
});

// Walking: ~80 m per minute of street path, never 0
assert.equal(walkMinutes(0), 1);
assert.equal(walkMinutes(800), 13);
assert.ok(Math.abs(distance(44.97, -93.23, 44.977, -93.23) - 778) < 5);

// A direct ride: board at A, get off at B, ten minutes later
const direct = findRide(travel, stopCoords, "D1", "A", DESTINATION);
assert.deepEqual(direct, { toStopId: "B", seconds: 600, meters: 0 });
assert.equal(findRide(travel, stopCoords, "D2", "B", DESTINATION), undefined, "nothing to ride from the last stop");

// Arrives before the target, and of two departures the later one is the one to take
const onTime = plan({ stops: [{ ...BOARD, departures: [departure(10, 0, "D1"), departure(10, 4, "D1")] }] });
assert.equal(onTime.missesTarget, false);
assert.equal(onTime.options.length, 1, "one option per route and boarding stop");
assert.equal(onTime.options[0].routeName, "D1");
assert.equal(onTime.options[0].leaveAt, at(10, 4) - MINUTE);
assert.equal(onTime.options[0].arrivalAt, at(10, 15));
assert.equal(onTime.options[0].walkToStop, 1);
assert.equal(onTime.options[0].walkFromStop, 1);
assert.equal(onTime.options[0].onTime, true);

// Too slow: the earliest arrival misses the target, and says so
const missed = plan({ stops: [{ ...BOARD, departures: [departure(10, 0, "D2")] }] });
assert.equal(missed.missesTarget, true);
assert.equal(missed.options.length, 1);
assert.equal(missed.options[0].onTime, false);
assert.equal(missed.options[0].arrivalAt, at(10, 51));

// No direct route: X1 only reaches a stop 3 km out, Y1 runs the wrong way
const noRoute = plan({
    stops: [{ ...BOARD, departures: [departure(10, 0, "X1"), departure(10, 0, "Y1")] }],
});
assert.equal(noRoute.options.length, 0);
assert.equal(noRoute.missesTarget, false);

// Walk too far: the boarding stop is half a mile away and the bus leaves in ten minutes
const walkTooFar = plan({ stops: [{ ...HALF_MILE, departures: [departure(10, 0, "D1")] }] });
assert.equal(walkTooFar.options.length, 0);

// Walk too slow: a stop 300 m away needs a 5 minute walk; a bus leaving in 2 minutes is gone
const tooSlow = plan({
    stops: [{ ...HALF_MILE, lat: 44.9727, lng: -93.23, departures: [departure(9, 52, "D1")] }],
});
assert.equal(tooSlow.options.length, 0);

// A live departure keeps its flag, so the panel can show it as tracked
const live = plan({ stops: [{ ...BOARD, departures: [departure(10, 0, "D1", { actual: true })] }] });
assert.equal(live.options[0].live, true);

// On time means the arrival shown in the panel (whole minutes) is at or before the target, plus a
// two minute grace window. 9:44:30 and 9:46:30 both display as 9:44 and 9:46 for a 9:46 target.
const seconds = (hour, minute, second) => ({
    tripId: "d" + hour + minute + second, routeId: "D1", routeName: "D1", time: at(hour, minute, second) / 1000, actual: false,
});
const displayedMinute = milliseconds => Math.floor(milliseconds / 60000);
const target = at(9, 46);
const contradiction = plan({
    now: at(9, 30),
    arriveBy: target,
    stops: [{ ...BOARD, departures: [seconds(9, 33, 30), seconds(9, 35, 30)] }],
});
assert.equal(contradiction.missesTarget, false, "9:44 and 9:46 both make a 9:46 target");
assert.equal(contradiction.options.length, 1, "one option per route and boarding stop");
assert.equal(contradiction.options[0].arrivalAt, at(9, 46, 30));
assert.equal(displayedMinute(contradiction.options[0].arrivalAt), displayedMinute(target));
assert.equal(contradiction.options[0].onTime, true);

// The grace window: 9:48 counts for a 9:46 target, 9:49 does not
const graceArrival = plan({ now: at(9, 30), arriveBy: target, stops: [{ ...BOARD, departures: [seconds(9, 37, 30)] }] });
assert.equal(graceArrival.options[0].arrivalAt, at(9, 48, 30));
assert.equal(graceArrival.options[0].onTime, true, "2 minutes after the target still counts");
assert.equal(graceArrival.missesTarget, false);

const missesByAMinute = plan({ now: at(9, 30), arriveBy: target, stops: [{ ...BOARD, departures: [seconds(9, 38, 30)] }] });
assert.equal(missesByAMinute.options[0].arrivalAt, at(9, 49, 30));
assert.equal(missesByAMinute.options[0].onTime, false);
assert.equal(missesByAMinute.missesTarget, true);
assert.equal(displayedMinute(missesByAMinute.options[0].arrivalAt) - displayedMinute(target), 3);

// Worth leaving later for: among on-time departures the latest one is chosen
const latest = plan({
    now: at(9, 30),
    arriveBy: target,
    stops: [{ ...BOARD, departures: [seconds(9, 33, 30), seconds(9, 35, 30), seconds(9, 36, 30)] }],
});
assert.equal(latest.options.length, 1);
assert.equal(latest.options[0].departureAt, at(9, 36, 30));
assert.equal(latest.options[0].arrivalAt, at(9, 47, 30));
assert.equal(latest.options[0].onTime, true);

// A zero grace window is available for callers that want the stricter rule
const strict = plan({ now: at(9, 30), arriveBy: target, graceMinutes: 0, stops: [{ ...BOARD, departures: [seconds(9, 36, 30)] }] });
assert.equal(strict.options[0].onTime, false);

console.log("itinerary: all checks passed");
