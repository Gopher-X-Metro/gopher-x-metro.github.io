import { getCachedJSON, getJSON } from "src/backend/Fetch.ts";
import Peak from "src/backend/Peak.ts";

namespace Realtime {
    /**
     * Gets the running routes
     * @returns list of routes data
     */
    export async function getRoutes() : Promise<Array<any>> {
        const data = await getCachedJSON("https://svc.metrotransit.org/nextrip/routes", 10 * 60 * 1000);
        // A failed or malformed answer is no routes, not a crash in every caller
        return Array.isArray(data) ? data.filter(route => route && typeof route === "object") : [];
    }
    /**
     * Gets the specific route if its running
     * @param routeId the route ID
     * @returns route data
     */
    export async function getRoute(routeId: string) : Promise<any> {
        return (await getRoutes()).find(route => route.route_id === routeId);
    }
    /**
     * Gets the data of the specific stop
     * @param stopId the stop ID
     * @returns the stop data
     */
    export async function getStop(stopId: string) : Promise<any> {
        const data = await getCachedJSON("https://svc.metrotransit.org/nextrip/"+stopId, 10000)
        return data && typeof data === "object" ? data : undefined;
    }
    /**
     * Gets the current vehicles running on the route
     * @param routeId the route ID
     * @returns a list of vehicle data
     */
    export async function getVehicles(routeId: string) : Promise<any> {
        
        // Check if University Route
        if (Object.keys(Peak.UNIVERSITY_ROUTES).includes(routeId)) {
            const feed = await getRealtimeGTFSUniversity();
            // No answer from the campus feed: undefined, so the map keeps the buses' last known places
            if (!Array.isArray(feed?.vehicles)) return undefined;
            let json = feed.vehicles
            .filter((vehicle: any) => vehicle && (Peak.UNIVERSITY_ROUTES[routeId] === vehicle.routeID || Peak.NIGHT_ROUTES[routeId] === vehicle.routeID))
            // Buses without a trip are parked or heading to the garage, not carrying riders
            .filter(vehicle => vehicle.tripID && !vehicle.hidden && !atGarage(vehicle.lat, vehicle.lng)
                && hasPosition(vehicle.lat, vehicle.lng, vehicle.positionUpdated)
                // Peak keeps old records around; a bus that hasn't reported in minutes isn't there anymore
                && Date.now() / 1000 - Number(vehicle.positionUpdated) < 300);

            json.forEach(vehicle => {
                // Keyed by bus, since trip IDs aren't unique between campus buses
                vehicle.trip_id = "peak-" + vehicle.vehicleID;
                vehicle.latitude = vehicle.lat;
                vehicle.longitude = vehicle.lng;
                vehicle.timestamp = vehicle.positionUpdated;
                vehicle.bearing = vehicle.linkBearing;
            })

            return json;
        }

        // Check if the route exists in Transit
        if (!(await getRoute(routeId))) return 

        // Run on Metro Routes; Metro Transit only refreshes positions every ~30 seconds, so poll every 5
        const cached = metroVehicles.get(routeId);
        if (cached && Date.now() - cached.time < METRO_POLL_MS) return cached.data;
        const request = fetchMetroVehicles(routeId);
        metroVehicles.set(routeId, { time: Date.now(), data: request });
        return request;
    }
    async function fetchMetroVehicles(routeId: string) : Promise<any> {
        const json = await getJSON("https://svc.metrotransit.org/nextrip/vehicles/" + routeId);
        // A failed or malformed answer is undefined so the map keeps the last known positions; an empty
        // list is a real answer (no buses running on the route)
        if (!Array.isArray(json)) return undefined;
        // The feed includes parked buses at latitude/longitude 0 with no location time; they aren't positions
        return json
            .filter((vehicle: any) => vehicle && typeof vehicle === "object")
            .filter((vehicle: any) => hasPosition(vehicle.latitude, vehicle.longitude, vehicle.location_time))
            .map((vehicle: any) => ({ ...vehicle, timestamp: vehicle.location_time }));
    }
    /**
     * Gets the fetched data of the university busses
     */
    export async function getRealtimeGTFSUniversity(): Promise<any> {
        // One shared request for every campus route; Peak positions refresh every few seconds
        if (!universityRequest || Date.now() - universityTime > PEAK_POLL_MS) {
            universityTime = Date.now();
            universityRequest = getJSON(GTFS_REALTIME_URL_UMN);
        }
        return universityRequest;
    }
    // The campus bus garage off SE Como Ave and 30th Ave SE, where buses sit overnight
    const GARAGE = { south: 44.9846, north: 44.9905, west: -93.2155, east: -93.2068 };

    /** If a position is inside the campus bus garage */
    function atGarage(lat: number, lng: number) : boolean {
        return lat >= GARAGE.south && lat <= GARAGE.north && lng >= GARAGE.west && lng <= GARAGE.east;
    }

    // Every route on this site runs inside Minnesota
    const MINNESOTA = { south: 43.4, north: 49.5, west: -97.6, east: -89.0 };

    /**
     * Whether a reported position is usable: inside Minnesota, with a real update time
     * (both feeds include placeholders at latitude/longitude 0 and time 0)
     */
    function hasPosition(lat: any, lng: any, time: any) : boolean {
        const [latitude, longitude, updated] = [Number(lat), Number(lng), Number(time)];
        return Number.isFinite(latitude) && Number.isFinite(longitude) && Number.isFinite(updated)
            && latitude >= MINNESOTA.south && latitude <= MINNESOTA.north
            && longitude >= MINNESOTA.west && longitude <= MINNESOTA.east
            && updated > 0;
    }

    const PEAK_POLL_MS = 2000;
    const METRO_POLL_MS = 5000;
    let universityRequest: Promise<any> | undefined;
    let universityTime = 0;
    const metroVehicles = new Map<string, { time: number, data: Promise<any> }>();

    const GTFS_REALTIME_URL_UMN = `https://api.peaktransit.com/v5/index.php?app_id=_RIDER&key=${process.env.REACT_APP_PEAK_KEY}&controller=vehicles2&action=list&agencyID=88`;


}

export default Realtime;