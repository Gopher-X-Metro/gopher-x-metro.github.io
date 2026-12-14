import Live from "src/backend/Live";
import Itinerary from "src/backend/Itinerary.mjs";
import { fetchWithTimeout } from "src/backend/Fetch";
import type { Travel, Point, Ride, ItineraryStop, ItineraryOption } from "src/backend/Itinerary.mjs";

/**
 * "Get me to class by 9:50": one-seat trips from where the rider is to a destination, using the
 * generated ride times plus the live departures the nearby panel already shows.
 */
namespace ArriveBy {
    export interface PlanResult {
        options: ItineraryOption[];
        /** Options exist, but the earliest arrives after the target time */
        missesTarget: boolean;
        /** The ride times or departures couldn't be loaded */
        failed: boolean;
    }

    export interface Eta {
        /** Arrival time at the destination, epoch milliseconds */
        arrival: number;
        /** Ride time in minutes */
        minutes: number;
        /** Walk from the stop you get off at, in minutes */
        walk: number;
        toStopId: string;
    }

    // Furthest walk to a boarding stop, the same range the nearby list uses
    export const MAX_WALK_METERS = 800;
    /** The last arrival the panel counts as on time is this many minutes after the target */
    export const GRACE_MINUTES = 2;

    /**
     * Plans direct trips that arrive by a time
     * @param origin        where the rider is
     * @param destination   where they're going
     * @param arriveBy      target arrival in epoch milliseconds
     */
    export async function plan(origin: Point, destination: Point, arriveBy: number, limit = 3) : Promise<PlanResult> {
        const data = await load();
        if (!data) return { options: [], missesTarget: false, failed: true };
        // Campus-only (Peak) stops have no stop ids in the Metro Transit ride times, so no one-seat trip can
        // start there, and asking Peak for their departures is a cross-origin request the browser blocks
        const nearby = (await Live.nearestStops(origin.lat, origin.lng, 10, MAX_WALK_METERS))
            .filter(stop => !stop.id.startsWith("peak-"));
        const stops = (await Promise.all(nearby.map(async stop => {
            try {
                const { departures } = await Live.getDepartures(stop.id);
                // A detour that skips this stop can't be planned on
                return { id: stop.id, name: stop.name, lat: stop.lat, lng: stop.lng, departures: departures.filter(d => !d.detour) };
            } catch {
                return undefined;
            }
        }))).filter(Boolean) as ItineraryStop[];
        const result = Itinerary.planTrips({
            now: Date.now(), arriveBy, origin, destination, stops,
            travel: data.travel, stopCoords: data.stopCoords, stopNames: data.stopNames,
            maxWalkMeters: MAX_WALK_METERS, graceMinutes: GRACE_MINUTES, limit,
        });
        return { ...result, failed: false };
    }

    /**
     * When a departure at a stop would get the rider to a destination: the ETA shown beside live times
     * @param stopId        stop the rider boards at
     * @param routeId       route of the departure
     * @param time          departure in epoch seconds
     * @param destination   where they're going
     */
    export async function arrival(stopId: string, routeId: string, time: number, destination: Point) : Promise<Eta | undefined> {
        const data = await load();
        if (!data || !time) return undefined;
        const key = [stopId, routeId, destination.lat, destination.lng].join("|");
        if (!rides.has(key)) rides.set(key, Itinerary.findRide(data.travel, data.stopCoords, routeId, stopId, destination, MAX_WALK_METERS));
        const ride = rides.get(key);
        if (!ride) return undefined;
        const walk = Itinerary.walkMinutes(ride.meters);
        return {
            arrival: time * 1000 + ride.seconds * 1000 + walk * 60000,
            minutes: Math.round(ride.seconds / 60),
            walk,
            toStopId: ride.toStopId,
        };
    }

    /* Private */

    interface Data {
        travel: Travel;
        stopCoords: Map<string, Point>;
        stopNames: Map<string, string>;
    }

    let data : Promise<Data | undefined> | undefined;
    const rides = new Map<string, Ride | undefined>();

    /** Loads the generated ride times and every stop's location, once per session */
    function load() : Promise<Data | undefined> {
        if (!data) data = (async () => {
            const [response, stops] = await Promise.all([fetchWithTimeout(process.env.PUBLIC_URL + "/gtfs/travel-times.json"), Live.getStops()]);
            if (!response.ok) return undefined;
            const travel = await response.json() as Travel;
            // A malformed ride-times file would make the planner throw on every departure; treat it as missing
            if (!travel || !Array.isArray(travel.stops) || !travel.routes || typeof travel.routes !== "object") return undefined;
            return {
                travel,
                stopCoords: new Map(stops.map(([id, , lat, lng]) => [id, { lat, lng }])),
                stopNames: new Map(stops.map(([id, name]) => [id, name])),
            };
        })().catch(() => {
            // Forget the failed load so the next plan tries again
            data = undefined;
            return undefined;
        });
        return data;
    }
}

export default ArriveBy;
