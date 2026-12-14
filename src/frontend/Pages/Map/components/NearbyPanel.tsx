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
}

const DIRECTION_NAMES: Record<string, string> = { NB: "Northbound", SB: "Southbound", EB: "Eastbound", WB: "Westbound" };

/** Key for a departure's arrival-at-destination time */
const etaKey = (stopId: string, d: Live.Departure) => stopId + "|" + d.routeId + "|" + d.time;

/** "10:04" from epoch milliseconds */
const clockText = (milliseconds: number) => new Date(milliseconds).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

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
        const loaded = await Promise.all(stops.map(async stop => {
            try {
                // Campus-only stops aren't in Metro Transit's feed, so their times come from Peak
                if (stop.id.startsWith("peak-")) {
                    const departures = await Live.getPeakStopDepartures(Number(stop.id.slice(5)), [...RouteURL.getRoutes()]);
                    return { ...stop, departures: departures.slice(0, 4), alerts: [] };
                }
                const { departures, alerts } = await Live.getDepartures(stop.id);
                return { ...stop, departures: departures.slice(0, 4), alerts };
            } catch {
                return { ...stop, error: true };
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

    // Loads favorites on open, then keeps everything fresh every 30 seconds
    useEffect(() => {
        if (!open) return;
        const refresh = async () => {
            setFavorites(await withDepartures(loadFavorites()));
            setNearby(current => current);
        };
        refresh();
        if (nearby.length === 0 && map) findNearby();
        const interval = setInterval(async () => {
            refresh();
            setNearby(await withDepartures(nearbyRef.current));
        }, 30000);
        return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, map])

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

    const toggleWatch = (stop: StopView, d: Live.Departure) =>
        Alerts.toggle({ stopId: stop.id, stopName: stop.name, routeName: d.routeName, tripId: d.tripId, time: d.time });

    const isFavorite = (id: string) => favorites.some(f => f.id === id);

    const toggleFavorite = (stop: StopView) => {
        const next = isFavorite(stop.id) ? favorites.filter(f => f.id !== stop.id) : [...favorites, stop];
        saveFavorites(next);
        setFavorites(next);
    }

    // The stop picked from the list: ringed on the map with its departures window open
    const [focusedId, setFocusedId] = useState<string | null>(null);
    const focusLayer = useRef<L.LayerGroup | null>(null);
    // Copied-link feedback, so a shared stop says it worked
    const [copied, setCopied] = useState<string | null>(null);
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
            setCopied(stop.id);
            setTimeout(() => setCopied(current => current === stop.id ? null : current), 1500);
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

    const renderStop = (stop: StopView) => {
        const minutes = walk(stop);
        // The first departure the rider can still walk to, and how long until they need to set off
        const catchable = minutes === undefined ? undefined
            : stop.departures?.find(d => !d.detour && d.time * 1000 - now >= minutes * 60000);
        const leave = catchable && minutes !== undefined
            ? { in: Math.round((catchable.time * 1000 - now) / 60000) - minutes, route: catchable.routeName }
            : undefined;
        return (
            <li key={stop.id} className={"stop-row" + (focusedId === stop.id ? " focused" : "")}>
                <div className="stop-head">
                    <button className="stop-name" onClick={() => focusStop(stop)} title="Show on map">
                        {stop.name}
                        {/* Both sides of a street share a name, so say which way this one goes */}
                        {stopDirection(stop) && <span className="stop-direction"> · {stopDirection(stop)}</span>}
                    </button>
                    <a className="dirs" href={Live.directionsUrl(stop.lat, stop.lng)} target="_blank" rel="noreferrer"
                       aria-label="Walking directions to this stop" title="Walking directions">🚶</a>
                    <button className="share" onClick={() => copyLink(stop)}
                            aria-label="Copy a link to this stop" title="Copy a link to this stop">
                        {copied === stop.id ? "✓" : "🔗"}
                    </button>
                    <button className={"star" + (isFavorite(stop.id) ? " on" : "")}
                            onClick={() => toggleFavorite(stop)}
                            aria-label={isFavorite(stop.id) ? "Remove from favorites" : "Add to favorites"}
                            title={isFavorite(stop.id) ? "Remove from favorites" : "Add to favorites"}>
                        {isFavorite(stop.id) ? "★" : "☆"}
                    </button>
                </div>
                {minutes !== undefined && <p className="walk">🚶 {minutes} min walk</p>}
                {leave && <p className={"leave-by" + (leave.in <= 1 ? " now" : "")}>
                    {leave.in <= 1 ? "Leave now" : `Leave in ${leave.in} min`} to catch the {leave.route}
                </p>}
                {stop.alerts?.map((alert, i) => <p key={i} className="stop-alert" onClick={e => e.currentTarget.classList.toggle("full")}>⚠ {alert}</p>)}
                {stop.error && <p className="muted">Couldn't load departures.</p>}
                {stop.departures && stop.departures.length === 0 && <p className="muted">No departures soon.</p>}
                <ul className="departures">
                    {stop.departures?.map((d, i) => {
                        const late = minutes !== undefined && d.time * 1000 - now < minutes * 60000;
                        const eta = destination ? etas[etaKey(stop.id, d)] : undefined;
                        return (
                            <li key={i} className={(late ? (d.actual ? "hurry" : "late") : "") + (shownRoutes.has(d.routeId) ? " route-on" : "")} title={late ? "You may not make this one on foot" : undefined}>
                                <button className="chip" style={{ background: "#" + (colors[d.routeId] ?? "444444") }}
                                        onClick={() => toggleRoute(d.routeId)}
                                        aria-pressed={shownRoutes.has(d.routeId)}
                                        title={(shownRoutes.has(d.routeId) ? "Hide" : "Show") + ` route ${d.routeName} on the map`}>{d.routeName}</button>
                                <span className="dest" role="button" tabIndex={0} onClick={() => toggleRoute(d.routeId)} onKeyDown={e => e.key === "Enter" && toggleRoute(d.routeId)}>{d.description}</span>
                                <span className="time">{d.actual && "📡 "}{Live.departureText(d.time, now)}</span>
                                {eta && (
                                    <span className={"eta" + (eta.arrival > (Destination.arriveBy() ?? Infinity) ? " late" : "")}
                                          title={`Arrives at ${destination?.name} at ${clockText(eta.arrival)}${eta.arrival > (Destination.arriveBy() ?? Infinity) ? ", after your target time" : ""}`}>
                                        → {clockText(eta.arrival)}
                                    </span>
                                )}
                                {d.detour && <span className="delay-est detour" title={d.detour}>detour: may skip stop</span>}
                                {!d.actual && estimates[stop.id + "|" + d.tripId] && (
                                    <span className={"delay-est " + estimates[stop.id + "|" + d.tripId].kind}
                                          title={estimates[stop.id + "|" + d.tripId].title}>
                                        {estimates[stop.id + "|" + d.tripId].text}
                                    </span>
                                )}
                                <button className={"bell" + (Alerts.isWatching(stop.id, d.tripId) ? " on" : "")}
                                        onClick={() => toggleWatch(stop, d)}
                                        aria-label={Alerts.isWatching(stop.id, d.tripId) ? "Stop alert" : "Alert me 5 minutes before"}
                                        title={Alerts.isWatching(stop.id, d.tripId) ? "Stop alert" : "Alert me 5 minutes before"}>
                                    {Alerts.isWatching(stop.id, d.tripId) ? "🔔" : "🔕"}
                                </button>
                            </li>
                        );
                    })}
                </ul>
            </li>
        );
    }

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
                    <button className="tab" aria-pressed={tab === "nearby"} onClick={() => setTab("nearby")}>🚏 Nearby</button>
                    <button className="tab" aria-pressed={tab === "plan"} onClick={() => setTab("plan")}>🧭 Plan</button>
                    <button className="nearby-close" onClick={() => setOpen(false)} aria-label="Close panel" title="Close">✕</button>
                </>) : (<>
                    <button className="nearby-toggle" onClick={() => openTab("nearby")} aria-expanded={false}>🚏 Stops near me</button>
                    <button className="nearby-toggle" onClick={() => openTab("plan")} aria-expanded={false}>🧭 Plan</button>
                </>)}
            </div>
            {open && (
                <div className={"nearby-body" + (tab === "plan" ? " plan-body" : "")}>
                    {tab === "plan" ? <Plan map={map} position={position}
                        positionLabel={status === "fallback" ? "the middle of the map" : "your location"}/> : (<>
                    {favorites.length > 0 && (<>
                        <h4>★ Favorites</h4>
                        <ul>{favorites.map(renderStop)}</ul>
                    </>)}
                    <div className="nearby-header">
                        <h4>Nearby</h4>
                        <button className="refresh" onClick={findNearby} title="Search again from your location">↻</button>
                    </div>
                    {NEARBY_MESSAGES[status] && <p className="muted">{NEARBY_MESSAGES[status]}</p>}
                    <ul>{nearby.filter(stop => !isFavorite(stop.id)).map(renderStop)}</ul>
                    <p className="muted legend">📡 = live time from a tracked vehicle. 🏃 = leaves before you could walk there (dimmed if no live bus is tracking it). Tap 🔕 to get an alert 5 min before a bus leaves. Scheduled times may note a bus that usually runs late or leaves early, <a href="https://kennedyjohnson.github.io/metro-transit-delays/" target="_blank" rel="noreferrer">from its past runs</a>.{destination && " A time after → is when that bus reaches your destination."}</p>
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
    directions.textContent = "🚶 Directions";
    directions.title = "Walking directions to this stop";
    const share = document.createElement("button");
    share.type = "button";
    share.textContent = "🔗 Copy link";
    share.title = "Copy a link to this stop";
    share.addEventListener("click", event => {
        event.stopPropagation();
        copyLink();
        share.textContent = "✓ Copied";
        setTimeout(() => { share.textContent = "🔗 Copy link"; }, 1500);
    });
    actions.append(directions, share);
    root.appendChild(actions);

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
            time.textContent = (d.actual ? "📡 " : "") + Live.departureText(d.time);
            time.dataset.departureTime = String(d.time);
            time.dataset.live = d.actual ? "1" : "0";
            if (i === 0) time.className = "next";
            // With a destination set, say when this bus gets there
            if (destination) ArriveBy.arrival(stop.id, d.routeId, d.time, destination).then(eta => {
                if (!eta) return;
                const arrival = document.createElement("span");
                arrival.className = "stop-popup-eta";
                arrival.textContent = " → " + clockText(eta.arrival);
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
