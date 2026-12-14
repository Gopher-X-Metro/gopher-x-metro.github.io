import React, { useCallback, useEffect, useRef, useState } from "react";
import L from "leaflet";
import Live from "src/backend/Live";
import Resources from "src/backend/Resources";
import RouteURL from "src/backend/URL";
import Alerts from "src/backend/Alerts";
import Delays from "src/backend/Delays";
import Peak from "src/backend/Peak";
import ArriveBy from "src/backend/ArriveBy";
import Destination from "src/backend/Destination";
import Plan from "./Plan";

interface StopView {
    id: string;
    name: string;
    lat: number;
    lng: number;
    meters?: number;
    departures?: Live.Departure[];
    alerts?: string[];
    error?: boolean;
    /** When these departures arrived, epoch milliseconds */
    loadedAt?: number;
    /** The last refresh failed, so these times are old */
    stale?: boolean;
}

const DIRECTION_NAMES: Record<string, string> = { NB: "Northbound", SB: "Southbound", EB: "Eastbound", WB: "Westbound" };

/** Stops with the same name this close together are the two sides of one place */
const PAIRED_STOP_METERS = 80;
/** Route rows shown for one stop before the rest are left to the stop's own popup */
const MAX_ROUTE_ROWS = 3;
/** Departures shown per route row */
const MAX_ROUTE_TIMES = 3;

/** Key for a departure's arrival-at-destination time */
const etaKey = (stopId: string, d: Live.Departure) => stopId + "|" + d.routeId + "|" + d.time;

/** "10:04" from epoch milliseconds */
const clockText = (milliseconds: number) => new Date(milliseconds).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/**
 * Groups stops that riders see as one place: the two sides of a street hear the same name and sit a few
 * meters apart, so they get one header and a sub-group per direction instead of two blocks
 */
function groupStops(stops: StopView[]) : StopView[][] {
    const groups: StopView[][] = [];
    for (const stop of stops) {
        const pair = groups.find(group => group[0].name === stop.name
            && L.latLng(group[0].lat, group[0].lng).distanceTo([stop.lat, stop.lng]) <= PAIRED_STOP_METERS);
        if (pair) pair.push(stop); else groups.push([stop]);
    }
    return groups;
}

/** Which way buses at a stop head, from regular routes only: campus loops carry a placeholder direction in Metro Transit's data */
function stopDirection(stop: StopView) : string | undefined {
    const d = stop.departures?.find(d => !Peak.UNIVERSITY_ROUTES[d.routeId]);
    return d ? DIRECTION_NAMES[d.direction] : undefined;
}

const FAVORITES_KEY = "gxm-favorite-stops";
const PANEL_CLOSED_KEY = "gxm-nearby-closed";

function panelClosed() : boolean {
    try { return localStorage.getItem(PANEL_CLOSED_KEY) === "1"; } catch { return false; }
}

/** A departure the rider asked to be told about */

/** Reads saved stops, which may be unavailable in private browsing */
function loadFavorites() : StopView[] {
    try { return JSON.parse(localStorage.getItem(FAVORITES_KEY) ?? "[]"); } catch { return []; }
}

function saveFavorites(favorites: StopView[]) : void {
    try { localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites.map(({ id, name, lat, lng }) => ({ id, name, lat, lng })))); } catch {}
}

/**
 * Panel listing favorite and nearby stops with their next departures and walking times
 */
export default function NearbyPanel({ map, isMobile }: { map: L.Map | null, isMobile: boolean }) {
    const [favorites, setFavorites] = useState<StopView[]>(loadFavorites);
    const [nearby, setNearby] = useState<StopView[]>([]);
    // Opens on its own so departures are the first thing a rider sees, except on phones where it would cover the map
    // (closing it is remembered). A shared plan link opens on the plan itself.
    const [open, setOpenState] = useState(() => Destination.get() !== null
        || (!window.matchMedia("(max-width: 1024px)").matches && !panelClosed()));
    const setOpen = (next: boolean) => {
        try { localStorage.setItem(PANEL_CLOSED_KEY, next ? "" : "1"); } catch {}
        setOpenState(next);
    };
    // Nearby and Plan are the two tabs of this panel
    const [tab, setTab] = useState<"nearby" | "plan">(() => Destination.get() ? "plan" : "nearby");
    // Where the rider is going, for the arrival time beside each departure
    const [destination, setDestination] = useState(Destination.get());
    useEffect(() => Destination.addListener(() => setDestination(Destination.get())), []);
    const [etas, setEtas] = useState<Record<string, ArriveBy.Eta>>({});
    // Nearby search: idle -> searching -> found | fallback | none | failed (see NEARBY_MESSAGES)
    const [status, setStatus] = useState<NearbyStatus>("idle");
    const latestSearch = useRef(0);
    // Route colors for the chips; a ref lets a stop opened from a link use the newest ones
    const [colors, setColors] = useState<Record<string, string>>({});
    const colorsRef = useRef<Record<string, string>>({});
    colorsRef.current = colors;
    // Routes shown on the map; departure chips toggle them, same as the sidebar route buttons
    const [shownRoutes, setShownRoutes] = useState<Set<string>>(() => RouteURL.getRoutes());
    useEffect(() => RouteURL.addListener(() => setShownRoutes(RouteURL.getRoutes())), []);
    // Reads the URL, not state, since stop popups keep this function after the state changes
    const toggleRoute = (routeId: string) =>
        RouteURL.getRoutes().has(routeId) ? RouteURL.removeRoute(routeId) : RouteURL.addRoute(routeId);
    const [position, setPosition] = useState<{ lat: number, lng: number } | null>(null);
    const container = useRef<HTMLDivElement>(null);
    // Re-render when alerts change anywhere (this panel or a stop popup)
    const [, setAlertsVersion] = useState(0);
    useEffect(() => Alerts.addListener(() => setAlertsVersion(v => v + 1)), []);
    // Delay estimates for scheduled (not yet tracked) departures, loaded after the departures show;
    // only confident ones come back, keyed "stopId|tripId"
    const [estimates, setEstimates] = useState<Record<string, Delays.Estimate>>({});
    useEffect(() => {
        let cancelled = false;
        Promise.all([...favorites, ...nearby].map(async stop =>
            [...(await Delays.estimates(stop.id, stop.departures ?? []))].map(([tripId, e]) => [stop.id + "|" + tripId, e] as const)))
            .then(found => { if (!cancelled) setEstimates(Object.fromEntries(found.flat())); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [favorites, nearby]);

    useEffect(() => {
        if (container.current) {
            L.DomEvent.disableClickPropagation(container.current);
            L.DomEvent.disableScrollPropagation(container.current);
        }
    }, [container, open])

    /** Loads departures for a list of stops */
    const withDepartures = useCallback(async (stops: StopView[]) : Promise<StopView[]> => {
        // The last times each stop showed, so a failed refresh can keep them, marked with their age
        const previousStop = (id: string) => favoritesRef.current.find(f => f.id === id) ?? nearbyRef.current.find(s => s.id === id);
        const loaded = await Promise.all(stops.map(async stop => {
            const previous = previousStop(stop.id);
            try {
                // Campus-only stops aren't in Metro Transit's feed, so their times come from Peak
                if (stop.id.startsWith("peak-")) {
                    const departures = await Live.getPeakStopDepartures(Number(stop.id.slice(5)), [...RouteURL.getRoutes()]);
                    return { ...stop, departures: departures.slice(0, 4), alerts: [], loadedAt: Date.now(), stale: false };
                }
                const { departures, alerts } = await Live.getDepartures(stop.id);
                return { ...stop, departures: departures.slice(0, 4), alerts, loadedAt: Date.now(), stale: false };
            } catch {
                // Keep the last successful times and say how old they are; a rider can still plan around them
                if (previous?.departures?.length)
                    return { ...stop, departures: previous.departures, alerts: previous.alerts, loadedAt: previous.loadedAt, stale: true };
                return { ...stop, error: true, stale: false };
            }
        }));
        // Route colors for the chips
        const routeIds = new Set(loaded.flatMap(stop => stop.departures?.map(d => d.routeId) ?? []));
        const found: Record<string, string> = {};
        await Promise.all([...routeIds].map(async id => { found[id] = await Resources.getColor(id); }));
        setColors(previous => ({ ...previous, ...found }));
        return loaded;
    }, [])

    /** Finds stops near the user, or near the middle of the map if location is unavailable */
    const findNearby = useCallback(() => {
        // Only the newest search may update the list (↻ can be pressed again mid-search)
        const searchId = ++latestSearch.current;
        const isLatest = () => searchId === latestSearch.current;
        setStatus("searching");
        const search = async (lat: number, lng: number, usedLocation: boolean) => {
            if (!isLatest()) return;
            setPosition({ lat, lng });
            try {
                const stops = await Live.nearestStops(lat, lng, 5, 800);
                const loaded = await withDepartures(stops);
                if (!isLatest()) return;
                setNearby(loaded);
                setStatus(stops.length === 0 ? "none" : usedLocation ? "found" : "fallback");
            } catch {
                if (isLatest()) setStatus("failed");
            }
        };
        const fallback = () => {
            const center = map?.getCenter();
            if (center) search(center.lat, center.lng, false);
            else if (isLatest()) setStatus("failed");
        };
        if (navigator.geolocation)
            navigator.geolocation.getCurrentPosition(
                p => search(p.coords.latitude, p.coords.longitude, true),
                fallback,
                { timeout: 8000, maximumAge: 60000 });
        else fallback();
    }, [map, withDepartures])

    // Loads favorites on open, then keeps everything fresh every 30 seconds. Nearby stops are only searched
    // for (and so the location only asked for) once the Nearby tab is the one on show.
    useEffect(() => {
        if (!open) return;
        const refresh = async () => {
            // Saved stops carry no times, so take back the ones already on screen for a failed refresh to fall back on
            const saved = loadFavorites().map(favorite => {
                const previous = favoritesRef.current.find(f => f.id === favorite.id);
                return previous
                    ? { ...favorite, departures: previous.departures, alerts: previous.alerts, loadedAt: previous.loadedAt, stale: previous.stale }
                    : favorite;
            });
            setFavorites(await withDepartures(saved));
            setNearby(current => current);
        };
        refresh();
        if (nearby.length === 0 && map && tab === "nearby") findNearby();
        const interval = setInterval(async () => {
            refresh();
            setNearby(await withDepartures(nearbyRef.current));
        }, 30000);
        return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, map, tab])

    const nearbyRef = useRef<StopView[]>([]);
    nearbyRef.current = nearby;

    const favoritesRef = useRef<StopView[]>([]);
    favoritesRef.current = favorites;

    // Arrival times at the destination, beside the departures on show, so a rider can see which bus gets them there
    useEffect(() => {
        if (!destination) {
            setEtas({});
            return;
        }
        let cancelled = false;
        (async () => {
            const found: Record<string, ArriveBy.Eta> = {};
            for (const stop of [...favoritesRef.current, ...nearbyRef.current])
                for (const d of stop.departures ?? []) {
                    if (!d.time) continue;
                    const eta = await ArriveBy.arrival(stop.id, d.routeId, d.time, destination);
                    if (eta) found[etaKey(stop.id, d)] = eta;
                }
            if (!cancelled) setEtas(found);
        })().catch(() => {});
        return () => { cancelled = true; };
    }, [destination, favorites, nearby]);

    const isFavorite = (id: string) => favorites.some(f => f.id === id);

    /** One star covers a merged place: both sides of the street get saved or removed together */
    const toggleFavorite = (stops: StopView[]) => {
        const saved = stops.some(stop => isFavorite(stop.id));
        const next = saved
            ? favorites.filter(favorite => !stops.some(stop => stop.id === favorite.id))
            : [...favorites, ...stops.filter(stop => !isFavorite(stop.id))];
        saveFavorites(next);
        setFavorites(next);
    }

    // The stop picked from the list: ringed on the map with its departures window open
    const [focusedId, setFocusedId] = useState<string | null>(null);
    const focusLayer = useRef<L.LayerGroup | null>(null);
    // Countdowns tick every 15 s between feed refreshes
    const [now, setNow] = useState(Date.now());
    useEffect(() => {
        if (!open) return;
        setNow(Date.now());
        const tick = setInterval(() => setNow(Date.now()), 15000);
        return () => clearInterval(tick);
    }, [open]);

    const clearFocus = useCallback(() => {
        focusLayer.current?.remove();
        focusLayer.current = null;
        setFocusedId(null);
        RouteURL.setStopId(null);
    }, []);

    const copyLink = async (stop: StopView) => {
        const link = RouteURL.stopLink(stop.id);
        try {
            await navigator.clipboard.writeText(link);
        } catch {
            window.prompt("Copy this link to the stop:", link);
        }
    };

    const focusStop = (stop: StopView) => {
        if (!map) return;
        focusLayer.current?.remove();
        map.closePopup();

        const ring = L.circleMarker([stop.lat, stop.lng], {
            radius: 16, color: "#ffcc33", weight: 4, fill: false, className: "focus-ring", interactive: false,
        });
        const popup = L.popup({ autoPanPaddingTopLeft: [20, 90], autoPanPaddingBottomRight: [60, 140] })
            .setLatLng([stop.lat, stop.lng])
            .setContent(stopPopup(stop, colorsRef.current, toggleRoute, () => copyLink(stop)));
        focusLayer.current = L.layerGroup([ring]).addTo(map);
        popup.on("remove", () => { if (focusLayer.current?.hasLayer(ring)) clearFocus(); });

        map.setView([stop.lat, stop.lng], 17, { animate: false });
        // Keep the stop clear of the panel, which covers the map's left side on desktop
        const covered = !isMobile ? container.current?.querySelector(".nearby-body")?.getBoundingClientRect().right ?? 0 : 0;
        if (covered) map.panBy([-covered / 2, 0], { animate: false });
        popup.openOn(map);
        setFocusedId(stop.id);
        RouteURL.setStopId(stop.id);
        if (isMobile) setOpen(false);
    }

    // A shared link (?stop=13209) opens that stop's departures on load
    useEffect(() => {
        const linked = RouteURL.getStopId();
        if (!linked || !map) return;
        let cancelled = false;
        (async () => {
            const info = await Live.getStopInfo(linked);
            if (!info || cancelled) return;
            const [stop] = await withDepartures([{ ...info }]);
            if (!cancelled) {
                setOpen(true);
                focusStop(stop);
            }
        })();
        return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [map]);

    const walk = (stop: StopView) => {
        if (stop.meters !== undefined) return Live.walkMinutes(stop.meters);
        if (!position) return undefined;
        return Live.walkMinutes(L.latLng(position).distanceTo([stop.lat, stop.lng]));
    }

    /** One row per route and headsign, soonest first, with its next few times */
    const routeRows = (stop: StopView) => {
        const rows = new Map<string, Live.Departure[]>();
        for (const d of stop.departures ?? []) {
            const key = d.routeId + "|" + d.description;
            rows.set(key, [...(rows.get(key) ?? []), d]);
        }
        return [...rows.values()].sort((a, b) => a[0].time - b[0].time).slice(0, MAX_ROUTE_ROWS);
    };

    /** The soonest bus you can still walk to, said as when to set off */
    const leaveBy = (stop: StopView, minutes: number | undefined) => {
        if (minutes === undefined) return undefined;
        const catchable = stop.departures?.find(d => !d.detour && d.time * 1000 - now >= minutes * 60000);
        if (!catchable) return undefined;
        const leaveAt = catchable.time * 1000 - minutes * 60000;
        return leaveAt <= now + 60000
            ? `Leave now for the ${catchable.routeName}`
            : `Leave by ${clockText(leaveAt)} for the ${catchable.routeName}`;
    };

    const renderGroup = (stops: StopView[]) => {
        const favorite = stops.some(stop => isFavorite(stop.id));
        const focused = stops.some(stop => stop.id === focusedId);
        const walks = stops.map(walk).filter(minutes => minutes !== undefined) as number[];
        const minutes = walks.length ? Math.min(...walks) : undefined;
        return (
            <li key={stops.map(stop => stop.id).join(",")} className={"stop-group" + (focused ? " focused" : "")}>
                <div className="stop-head">
                    <button className="stop-name" onClick={() => focusStop(stops[0])} title="Show on map">
                        {stops[0].name}
                    </button>
                    {/* A single stop says which way it goes beside its name; a merged pair labels each side */}
                    {stops.length === 1 && stopDirection(stops[0]) && (
                        <span className="stop-direction">{stopDirection(stops[0])}</span>
                    )}
                    <button className={"star" + (favorite ? " on" : "")}
                            onClick={() => toggleFavorite(stops)}
                            aria-label={favorite ? "Remove from favorites" : "Add to favorites"}
                            title={favorite ? "Remove from favorites" : "Add to favorites"}>
                        {favorite ? "★" : "☆"}
                    </button>
                </div>
                {minutes !== undefined && <p className="walk">{minutes} min walk</p>}
                {stops.map(stop => {
                    const stale = !!stop.stale;
                    // A stale list can't say when to leave: its times may already have passed
                    const leave = stale ? undefined : leaveBy(stop, walk(stop));
                    const late = (d: Live.Departure) => {
                        if (stale) return false;
                        const walkToStop = walk(stop);
                        return walkToStop !== undefined && d.time * 1000 - now < walkToStop * 60000;
                    };
                    return (
                        <div className="stop-side" key={stop.id}>
                            {stops.length > 1 && <h5 className="stop-side-name">{stopDirection(stop) ?? "Stops"}</h5>}
                            {leave && <p className="leave-by">{leave}</p>}
                            {stop.alerts?.map((alert, i) => <p key={i} className="stop-alert" onClick={e => e.currentTarget.classList.toggle("full")}>{alert}</p>)}
                            {stop.error && <p className="muted">Couldn't load departures.</p>}
                            {stale && stop.loadedAt !== undefined && (
                                <p className="muted stale-note">Couldn't refresh live times — {Live.asOfText(stop.loadedAt, now)}.</p>
                            )}
                            {stop.departures && stop.departures.length === 0 && !stale && !stop.error && <p className="muted">No departures soon.</p>}
                            <ul className="routes">
                                {routeRows(stop).map(departures => {
                                    const d = departures[0];
                                    const eta = destination && !stale ? etas[etaKey(stop.id, d)] : undefined;
                                    const estimate = d.actual ? undefined : estimates[stop.id + "|" + d.tripId];
                                    const on = shownRoutes.has(d.routeId);
                                    return (
                                        <li key={d.routeId + "|" + d.description} className={on ? "route-on" : undefined}>
                                            <button className="chip" style={{ background: "#" + (colors[d.routeId] ?? "444444") }}
                                                    onClick={() => toggleRoute(d.routeId)}
                                                    aria-pressed={on}
                                                    title={(on ? "Hide" : "Show") + ` route ${d.routeName} on the map`}>{d.routeName}</button>
                                            <span className="dest" title={d.description}>{d.description}</span>
                                            <span className="times">
                                                {departures.slice(0, MAX_ROUTE_TIMES).map((departure, i) => (
                                                    <React.Fragment key={departure.tripId + departure.time}>
                                                        {i > 0 && <span className="sep" aria-hidden="true">·</span>}
                                                        <span className={"time" + (!stale && departure.actual ? " live" : "") + (late(departure) ? " late" : "") + (stale ? " stale" : "")}
                                                              title={stale ? "Time from before the last refresh" : departure.actual ? "Live time from a tracked bus" : "Scheduled time"}>
                                                            {!stale && departure.actual && <span className="sr-only">live </span>}
                                                            {stale ? clockText(departure.time * 1000) : Live.departureText(departure.time, now).replace(" Min", " min")}
                                                        </span>
                                                    </React.Fragment>
                                                ))}
                                            </span>
                                            {eta && (
                                                <span className="eta" title={`Arrives at ${destination?.name} at ${clockText(eta.arrival)}`}>
                                                    arrive {clockText(eta.arrival)}
                                                </span>
                                            )}
                                            {d.detour && <span className="route-note" title={d.detour}>may skip stop</span>}
                                            {estimate && <span className={"delay-est " + estimate.kind} title={estimate.title}>{estimate.text}</span>}
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>
                    );
                })}
            </li>
        );
    }

    // Stops that share a name and sit together become one row
    const groups = groupStops([...favorites, ...nearby.filter(stop => !isFavorite(stop.id))]);
    const favoriteGroups = groups.filter(group => group.some(stop => isFavorite(stop.id)));
    const nearbyGroups = groups.filter(group => !group.some(stop => isFavorite(stop.id)));

    /** Opens the panel on one of its tabs */
    const openTab = (next: "nearby" | "plan") => {
        if (!open && isMobile) map?.closePopup();
        setTab(next);
        setOpen(true);
    };

    return (
        <div ref={container} className={"nearby-panel" + (isMobile ? " mobile" : "") + (open ? " open" : "") + (tab === "plan" ? " planning" : "")}>
            <div className="panel-tabs">
                {open ? (<>
                    <button className="tab" aria-pressed={tab === "nearby"} onClick={() => setTab("nearby")}>Nearby</button>
                    <button className="tab" aria-pressed={tab === "plan"} onClick={() => setTab("plan")}>Plan</button>
                    <button className="nearby-close" onClick={() => setOpen(false)} aria-label="Close panel" title="Close">✕</button>
                </>) : (<>
                    <button className="nearby-toggle" onClick={() => openTab("nearby")} aria-expanded={false}>Stops near me</button>
                    <button className="nearby-toggle" onClick={() => openTab("plan")} aria-expanded={false}>Plan</button>
                </>)}
            </div>
            {open && (
                <div className={"nearby-body" + (tab === "plan" ? " plan-body" : "")}>
                    {tab === "plan" ? <Plan map={map} position={position} positionFromLocation={status === "found" || status === "searching"}/> : (<>
                    {favoriteGroups.length > 0 && (<>
                        <h4>Favorites</h4>
                        <ul>{favoriteGroups.map(renderGroup)}</ul>
                    </>)}
                    <div className="nearby-header">
                        <h4>Nearby</h4>
                        <button className="refresh" onClick={findNearby} title="Search again from your location" aria-label="Search again from your location">↻</button>
                    </div>
                    {NEARBY_MESSAGES[status] && <p className="muted">{NEARBY_MESSAGES[status]}</p>}
                    <ul>{nearbyGroups.map(renderGroup)}</ul>
                    <p className="muted legend">A dot marks a live bus; other times are scheduled. A dimmed time is one you can't walk to in time. Tap a route number to show or hide it on the map. Scheduled times may note a bus that usually runs late or leaves early, <a href="https://kennedyjohnson.github.io/metro-transit-delays/" target="_blank" rel="noreferrer">from its past runs</a>.{destination && " A time after arrive is when that bus reaches your destination."}</p>
                    </>)}
                </div>
            )}
        </div>
    )
}

type NearbyStatus = "idle" | "searching" | "found" | "fallback" | "none" | "failed";
const NEARBY_MESSAGES: Record<NearbyStatus, string> = {
    idle: "",
    searching: "Finding stops near you…",
    found: "",
    fallback: "Showing stops near the middle of the map (location unavailable).",
    none: "No stops within a 10 minute walk.",
    failed: "Couldn't load nearby stops. Tap ↻ to try again.",
};

/**
 * The departures window for a stop picked from the list, matching the map's stop popup:
 * one row per route with its next few times
 */
function stopPopup(stop: StopView, colors: Record<string, string>, toggleRoute: (routeId: string) => void, copyLink: () => void) : HTMLElement {
    const root = document.createElement("div");
    root.className = "stop-popup";
    const name = document.createElement("h3");
    name.textContent = stop.name;
    root.appendChild(name);

    const actions = document.createElement("div");
    actions.className = "stop-popup-actions";
    const directions = document.createElement("a");
    directions.href = Live.directionsUrl(stop.lat, stop.lng);
    directions.target = "_blank";
    directions.rel = "noreferrer";
    directions.textContent = "Walking directions";
    directions.title = "Walking directions to this stop";
    const share = document.createElement("button");
    share.type = "button";
    share.textContent = "Copy link";
    share.title = "Copy a link to this stop";
    share.addEventListener("click", event => {
        event.stopPropagation();
        copyLink();
        share.textContent = "Copied";
        setTimeout(() => { share.textContent = "Copy link"; }, 1500);
    });
    actions.append(directions, share);
    root.appendChild(actions);

    if (stop.stale && stop.loadedAt !== undefined) {
        const note = document.createElement("p");
        note.className = "stop-popup-empty stale-note";
        note.textContent = `Couldn't refresh live times — ${Live.asOfText(stop.loadedAt)}.`;
        root.appendChild(note);
    }

    const byRoute = new Map<string, Live.Departure[]>();
    for (const d of stop.departures ?? []) byRoute.set(d.routeId, [...(byRoute.get(d.routeId) ?? []), d]);
    if (byRoute.size === 0) {
        const empty = document.createElement("p");
        empty.className = "stop-popup-empty";
        empty.textContent = stop.error ? "Couldn't load departures." : "No departures soon.";
        root.appendChild(empty);
        return root;
    }

    const list = document.createElement("ul");
    for (const [routeId, departures] of byRoute) {
        const row = document.createElement("li");
        const chip = document.createElement("button");
        chip.className = "stop-popup-chip";
        chip.textContent = departures[0].routeName;
        chip.style.background = "#" + (colors[routeId] ?? "444444");
        chip.title = "Show or hide this route on the map";
        chip.addEventListener("click", event => { event.stopPropagation(); toggleRoute(routeId); });
        row.appendChild(chip);

        const times = document.createElement("span");
        times.className = "stop-popup-times";
        const destination = Destination.get();
        departures.slice(0, 5).forEach((d, i) => {
            const time = document.createElement("span");
            // Old times show as clock times, since a countdown would claim they're live
            time.textContent = (stop.stale
                ? clockText(d.time * 1000)
                : Live.departureText(d.time).replace(" Min", " min"));
            time.dataset.departureTime = String(d.time);
            time.dataset.live = d.actual ? "1" : "0";
            time.className = (i === 0 ? "next" : "") + (!stop.stale && d.actual ? " live" : "") + (stop.stale ? " stale" : "");
            // With a destination set, say when this bus gets there
            if (destination && !stop.stale) ArriveBy.arrival(stop.id, d.routeId, d.time, destination).then(eta => {
                if (!eta) return;
                const arrival = document.createElement("span");
                arrival.className = "stop-popup-eta";
                arrival.textContent = " arrive " + clockText(eta.arrival);
                arrival.title = "Arrives at " + destination.name + " at " + clockText(eta.arrival);
                time.appendChild(arrival);
            }).catch(() => {});
            times.appendChild(time);
        });
        row.appendChild(times);
        if (departures[0].detour) {
            const flag = document.createElement("span");
            flag.className = "stop-popup-detour";
            flag.textContent = "detour: may skip stop";
            flag.title = departures[0].detour;
            row.appendChild(flag);
        }
        row.appendChild(Alerts.routeBell(stop.id, stop.name, departures[0].routeName, departures));
        list.appendChild(row);
    }
    root.appendChild(list);
    return root;
}
