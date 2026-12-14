namespace RouteURL {

    /* Public */

    /**
     * Gets the routes from the URL as a Set
     */
    export function getRoutes() : Set<string> {
        return new Set((new URLSearchParams(window.location.search)).get("route")?.split(",").map(normalize).filter(String));
    }
    /**
     * Turns what a rider types or links ("green line", " e ", "football") into a route ID
     * @param text route number or name
     */
    export function normalize(text: string) : string {
        const clean = text.trim().toUpperCase().replace(/\s+LINE$/, "").replace(/^METRO\s+/, "").replace(/^ROUTE\s+/, "");
        return ROUTE_ALIASES[clean] ?? clean;
    }
    /**
     * Adds a new route to the URL without reloading the website
     * @param routeId route ID to add
     */
    export function addRoute(routeId: string) : void {
        const routes = getRoutes();
        if (!routes.has(routeId)) setRoutes(routes.add(routeId));
    }
    /**
     * Removes the specified route from the URL
     * @param routeId route ID to remove
     */
    export function removeRoute(routeId: string) : void {
        const routes = getRoutes();
        if (routes.delete(routeId)) setRoutes(routes);
    }
    /**
     * Runs a function whenever the URL's routes change
     * @param callbackfn function to run
     * @returns a function that stops listening
     */
    export function addListener(callbackfn: () => void) : () => void {
        listeners.add(callbackfn);
        return () => { listeners.delete(callbackfn); };
    }
    /**
     * The stop a link points at, if any
     */
    export function getStopId() : string | null {
        return new URLSearchParams(window.location.search).get("stop");
    }
    /**
     * Puts a stop in the URL, so the address bar can be shared, or removes it
     * @param stopId stop ID, or null to remove it
     */
    export function setStopId(stopId: string | null) : void {
        const search = params();
        if (stopId) search.set("stop", stopId); else search.delete("stop");
        write(search);
    }
    /**
     * A link that opens this stop's departures
     * @param stopId stop ID
     */
    export function stopLink(stopId: string) : string {
        const url = new URL(window.location.href);
        url.searchParams.set("stop", stopId);
        const routes = [...getRoutes()];
        if (routes.length) url.searchParams.set("route", routes.join(","));
        return url.toString();
    }

    /* Private */

    // Names riders use for routes whose IDs are numbers
    const ROUTE_ALIASES = {
        "BLUE": "901", "GREEN": "902", "RED": "903", "ORANGE": "904", "GOLD": "905",
        "A": "921", "B": "922", "C": "923", "D": "924", "E": "925",
        "FOOTBALL SHUTTLE": "FOOTBALL", "GAME DAY": "FOOTBALL",
    };
    const listeners = new Set<() => void>();

    const SAVED_KEY = "gxm-routes";
    // A first visit opens on the routes most students ride, rather than an empty map
    const FIRST_VISIT_ROUTES = "121,122,123,902";

    /** Opens on the routes shown last time (a link with its own ?route= wins) */
    function restore() : void {
        const search = params();
        if (search.has("route")) return;
        let routes: string | null = null;
        try { routes = localStorage.getItem(SAVED_KEY); } catch {}
        routes = routes ?? FIRST_VISIT_ROUTES;
        if (routes) { search.set("route", routes); write(search); }
    }
    restore();

    /** The URL's query parameters */
    function params() : URLSearchParams {
        return new URLSearchParams(window.location.search);
    }

    /** Writes the query parameters to the URL without adding a history entry */
    function write(search: URLSearchParams) : void {
        const query = search.toString();
        window.history.replaceState(window.history.state, "", query ? "./?" + query : "./");
    }

    /** Writes the routes to the URL and runs the listeners */
    function setRoutes(routes: Set<string>) : void {
        const search = params();
        if (routes.size === 0) search.delete("route"); else search.set("route", [...routes].join(","));
        write(search);
        try { localStorage.setItem(SAVED_KEY, [...routes].join(",")); } catch {}
        listeners.forEach(f => f());
    }
}

export default RouteURL;
