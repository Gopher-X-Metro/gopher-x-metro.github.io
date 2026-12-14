// Trip-planning math: which departure near you reaches a stop by a destination, and when you'd arrive.
// Plain ES module with the types in Itinerary.d.ts, so the Node test can import it without a build step.

/** Street paths run ~30% longer than a straight line, and walking is ~80 m per minute */
const PATH_FACTOR = 1.3;
const WALK_METERS_PER_MINUTE = 80;

/** Meters between two points */
export function distance(lat1, lng1, lat2, lng2) {
    const toRad = Math.PI / 180;
    const x = (lng2 - lng1) * toRad * Math.cos((lat1 + lat2) / 2 * toRad);
    const y = (lat2 - lat1) * toRad;
    return Math.sqrt(x * x + y * y) * 6371000;
}

/** Walking minutes for a straight-line distance, never less than one */
export function walkMinutes(meters) {
    return Math.max(1, Math.round(meters * PATH_FACTOR / WALK_METERS_PER_MINUTE));
}

/** Where each stop id sits in a travel-times file's shared stop list */
const stopIndexes = new WeakMap();
function stopIndex(travel) {
    if (!stopIndexes.has(travel)) {
        const indexes = new Map();
        travel.stops.forEach((id, i) => { if (!indexes.has(id)) indexes.set(id, i); });
        stopIndexes.set(travel, indexes);
    }
    return stopIndexes.get(travel);
}

/**
 * The quickest one-seat ride on a route from one stop to a stop within walking range of the destination.
 * Only buses that carry you there without changing vehicles count: another route is a transfer, which this
 * planner does not model, so it reports no ride instead of inventing one.
 * @returns the stop to get off at, ride seconds and meters to walk from there, or undefined
 */
export function findRide(travel, stopCoords, routeId, fromStopId, destination, maxWalkMeters = 800) {
    const patterns = travel.routes[routeId];
    const from = stopIndex(travel).get(fromStopId);
    if (!patterns || from === undefined) return undefined;
    let best;
    for (const pattern of patterns) {
        for (let i = 0; i < pattern.s.length; i++) {
            // A loop can serve the same stop twice; each pass is a separate chance to ride
            if (pattern.s[i] !== from) continue;
            for (let j = i + 1; j < pattern.s.length; j++) {
                const toStopId = travel.stops[pattern.s[j]];
                const point = stopCoords.get(toStopId);
                if (!point) continue;
                const meters = distance(point.lat, point.lng, destination.lat, destination.lng);
                if (meters > maxWalkMeters) continue;
                const seconds = pattern.t[j] - pattern.t[i];
                const total = seconds / 60 + walkMinutes(meters);
                if (!best || total < best.total) best = { toStopId, seconds, meters, total };
            }
        }
    }
    return best && { toStopId: best.toStopId, seconds: best.seconds, meters: best.meters };
}

/**
 * Plans one-seat trips to a destination by an arrival time, from the departures at stops near you.
 *
 * A trip counts as on time when the arrival the panel will show (whole minutes, seconds dropped) is no
 * later than the target plus a small grace window. Whole minutes are compared because a rider reads
 * "arrives 9:44", not 9:44:59, and shipping them two minutes early for an arithmetic reason would
 * contradict what the panel itself displays.
 *
 * @returns the options that arrive in time (or, if none do, the earliest arrivals, marked as missing the
 *          target), ranked by the latest you can leave
 */
export function planTrips({ now, arriveBy, origin, destination, stops, travel, stopCoords, stopNames, maxWalkMeters = 800, graceMinutes = 2, limit = 3 }) {
    const target = Math.floor(arriveBy / 60000);
    const onTime = [], late = [];
    for (const stop of stops) {
        const walkToStop = walkMinutes(distance(origin.lat, origin.lng, stop.lat, stop.lng));
        for (const departure of stop.departures ?? []) {
            if (!departure.time) continue;
            const departureAt = departure.time * 1000;
            // You can't get to the stop before the bus leaves
            if (departureAt - walkToStop * 60000 < now) continue;
            const ride = findRide(travel, stopCoords, departure.routeId, stop.id, destination, maxWalkMeters);
            if (!ride) continue;
            const walkFromStop = walkMinutes(ride.meters);
            const arrivalAt = departureAt + ride.seconds * 1000 + walkFromStop * 60000;
            const option = {
                stopId: stop.id,
                stopName: stop.name,
                routeId: departure.routeId,
                routeName: departure.routeName,
                description: departure.description,
                tripId: departure.tripId,
                live: !!departure.actual,
                departureAt,
                leaveAt: departureAt - walkToStop * 60000,
                arrivalAt,
                walkToStop,
                walkFromStop,
                rideMinutes: Math.round(ride.seconds / 60),
                toStopId: ride.toStopId,
                toStopName: stopNames?.get(ride.toStopId),
                onTime: Math.floor(arrivalAt / 60000) - target <= graceMinutes,
            };
            (option.onTime ? onTime : late).push(option);
        }
    }
    const options = onTime.length ? keepBest(onTime, true) : keepBest(late, false);
    return { options: options.slice(0, limit), missesTarget: onTime.length === 0 && late.length > 0 };
}

/** One option per route and boarding stop: the latest departure that still works, or the earliest arrival */
function keepBest(options, onTime) {
    const best = new Map();
    for (const option of options) {
        const key = option.routeId + "|" + option.stopId;
        const found = best.get(key);
        const better = !found
            || (onTime ? option.leaveAt > found.leaveAt || (option.leaveAt === found.leaveAt && option.arrivalAt < found.arrivalAt)
                       : option.arrivalAt < found.arrivalAt);
        if (better) best.set(key, option);
    }
    return [...best.values()].sort(onTime
        ? (a, b) => b.leaveAt - a.leaveAt || a.arrivalAt - b.arrivalAt
        : (a, b) => a.arrivalAt - b.arrivalAt);
}

export default { distance, walkMinutes, findRide, planTrips };
