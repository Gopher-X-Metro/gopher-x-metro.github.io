import { fetchWithTimeout, getCachedJSON } from "src/backend/Fetch.ts";

const HOUR = 60 * 60 * 1000;
namespace Schedule {
    /* Public */

    /**
     * Gets all the routes that are avalible
     * @returns a list of all the routes
     */
    export async function getRoutes() : Promise<Array<any>> {
        const data = await getCachedJSON("https://svc.metrotransit.org/schedule/routes", HOUR);
        // A failed or malformed answer is no routes, so the caller can tell it apart from a route that isn't there
        return Array.isArray(data) ? data.filter(route => route && typeof route === "object") : [];
    }
    /**
     * Gets the specified route data of all routes
     * @param routeId the route ID
     * @returns the route data
     */
    export async function getRoute(routeId: string) : Promise<any> {
        return (await getRoutes()).find(route => route.route_id === routeId);
    }
    /**
     * Gets more specified details about the route
     * @param routeId the route ID
     * @returns the specified data about the route
     */
    export async function getRouteDetails(routeId: string) : Promise<any> {
        const route = await getRoute(routeId);
        if (!route) return { schedules: [] };
        const data = await getCachedJSON("https://svc.metrotransit.org/schedule/routedetails/"+route.route_url_param, HOUR);
        return data && Array.isArray(data.schedules) ? data : { schedules: [] };
    }
    /**
     * Gets the stop list for the route and schedule
     * @param routeId       route ID
     * @param scheduleId    schedule ID
     * @returns             stop list for the route schedule
     */
    export async function getStopList(routeId: string, scheduleId: number) : Promise<Array<any>> {
        const data = await getCachedJSON("https://svc.metrotransit.org/schedule/stoplist/"+routeId+"/"+scheduleId, HOUR);
        return Array.isArray(data) ? data.filter(info => info && typeof info === "object") : [];
    }

    /**
     * Gets a route's generated timetable (service spans by day and direction), or null if it has none
     * @param routeId the route ID
     */
    export function getTimetable(routeId: string) : Promise<any> {
        if (!timetables.has(routeId))
            timetables.set(routeId, fetchTimetable(routeId));
        return timetables.get(routeId)!;
    }

    /** Fetches a route's timetable unless the build's index says that route has none */
    async function fetchTimetable(routeId: string) : Promise<any> {
        const index = await getTimetableIndex();
        // Campus-only Peak routes (126, FOOTBALL) have no Metro Transit timetable, so skip the request
        if (index && !index.includes(routeId)) return null;
        try {
            const response = await fetchWithTimeout(process.env.PUBLIC_URL + "/gtfs/schedules/" + routeId + ".json");
            return response.ok && response.headers.get("content-type")?.includes("json") ? await response.json() : null;
        } catch {
            timetables.delete(routeId);
            return null;
        }
    }

    /**
     * The route ids with a timetable, or undefined when the index is missing (an older deployment), in
     * which case each route's own file is tried as before
     */
    function getTimetableIndex() : Promise<string[] | undefined> {
        scheduleIndex ??= fetchWithTimeout(process.env.PUBLIC_URL + "/gtfs/schedules/index.json")
            .then(response => response.ok ? response.json() : undefined)
            .then(data => Array.isArray(data) ? data : undefined)
            .catch(() => undefined);
        return scheduleIndex;
    }
    const timetables = new Map<string, Promise<any>>();
    let scheduleIndex : Promise<string[] | undefined> | undefined;

    /**
     * Gets today's schedule type: "Weekday", "Saturday" or "Sunday"
     */
    export function getWeekDate() : string {
        const day = new Date().getDay();
        return day === 0 ? "Sunday" : day === 6 ? "Saturday" : "Weekday";
    }
}

export default Schedule;
