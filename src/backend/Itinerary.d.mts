// Types for Itinerary.js, the pure trip-planning math

export interface Point {
    lat: number;
    lng: number;
}

/** One route pattern: stop indexes into Travel.stops, cumulative seconds from the first stop, and direction_id */
export interface TravelPattern {
    s: number[];
    t: number[];
    d?: number;
}

/** The generated travel-times.json file */
export interface Travel {
    stops: string[];
    routes: Record<string, TravelPattern[]>;
}

export interface ItineraryDeparture {
    tripId?: string;
    routeId: string;
    routeName: string;
    /** Departure time in epoch seconds */
    time: number;
    actual: boolean;
    description?: string;
}

export interface ItineraryStop extends Point {
    id: string;
    name: string;
    departures?: ItineraryDeparture[];
}

export interface Ride {
    /** Stop to get off at */
    toStopId: string;
    /** Ride time in seconds */
    seconds: number;
    /** Meters to walk from that stop to the destination */
    meters: number;
}

export interface ItineraryOption {
    stopId: string;
    stopName: string;
    routeId: string;
    routeName: string;
    description?: string;
    tripId?: string;
    /** Departure was reported by a live feed rather than the timetable */
    live: boolean;
    /** Epoch milliseconds */
    departureAt: number;
    leaveAt: number;
    arrivalAt: number;
    walkToStop: number;
    walkFromStop: number;
    rideMinutes: number;
    toStopId: string;
    toStopName?: string;
    /** Arrives at least the buffer before the target time */
    onTime: boolean;
}

export interface PlanInput {
    /** Now in epoch milliseconds */
    now: number;
    /** Target arrival in epoch milliseconds */
    arriveBy: number;
    origin: Point;
    destination: Point;
    stops: ItineraryStop[];
    travel: Travel;
    stopCoords: Map<string, Point>;
    stopNames?: Map<string, string>;
    maxWalkMeters?: number;
    bufferMinutes?: number;
    limit?: number;
}

export interface PlanResult {
    options: ItineraryOption[];
    /** Options exist, but the earliest one is after the target time */
    missesTarget: boolean;
}

export function distance(lat1: number, lng1: number, lat2: number, lng2: number): number;
export function walkMinutes(meters: number): number;
export function findRide(travel: Travel, stopCoords: Map<string, Point>, routeId: string, fromStopId: string, destination: Point, maxWalkMeters?: number): Ride | undefined;
export function planTrips(input: PlanInput): PlanResult;

declare const Itinerary: {
    distance: typeof distance;
    walkMinutes: typeof walkMinutes;
    findRide: typeof findRide;
    planTrips: typeof planTrips;
};
export default Itinerary;
