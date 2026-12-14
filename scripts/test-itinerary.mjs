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
const at = (hour, minute) => new Date(2026, 0, 5, hour, minute).getTime();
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

console.log("itinerary: all checks passed");
