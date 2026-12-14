import React, { useCallback, useEffect, useRef, useState } from "react";
import L from "leaflet";
import ArriveBy from "src/backend/ArriveBy";
import Destination from "src/backend/Destination";
import Live from "src/backend/Live";
import Places from "src/backend/Places";
import Resources from "src/backend/Resources";

interface Origin {
    lat: number;
    lng: number;
    /** Where it came from, which is what the rider is told */
    kind: "location" | "map";
}

/** The next quarter-ish hour, so the time field starts on something sensible */
function defaultBy() : number {
    const now = new Date();
    const minutes = now.getHours() * 60 + now.getMinutes() + 20;
    return Math.min(23 * 60 + 55, Math.ceil(minutes / 5) * 5);
}

/** "9:47" from epoch milliseconds */
function clock(milliseconds: number) : string {
    return new Date(milliseconds).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** "09:47" for a time input, from minutes after midnight */
function fieldTime(minutes: number) : string {
    return String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");
}

type Status = "idle" | "loading" | "done";

/**
 * "Get me to class by 9:50": destination, arrival time, and the direct trips that get there.
 * Shown as one of the two tabs of the stops panel, so it covers the map on phones and sits beside it on desktop.
 */
export default function Plan({ map, position, positionFromLocation }: { map: L.Map | null, position: { lat: number, lng: number } | null, positionFromLocation?: boolean }) {
    const [query, setQuery] = useState(Destination.get()?.name ?? "");
    const [target, setTarget] = useState<Destination.Target | null>(Destination.get());
    const [by, setBy] = useState<number>(() => Destination.getBy() ?? defaultBy());
    const [suggestions, setSuggestions] = useState<Places.Place[]>([]);
    const [buildings, setBuildings] = useState<Places.Place[]>([]);
    // The plan starts where the nearby stops already found the rider, or on the map center; asking for the
    // rider's own location is a button, never a prompt the moment the tab opens
    const [origin, setOrigin] = useState<Origin | null>(() => position
        ? { lat: position.lat, lng: position.lng, kind: positionFromLocation ? "location" : "map" }
        : map ? { lat: map.getCenter().lat, lng: map.getCenter().lng, kind: "map" } : null);
    const [locating, setLocating] = useState(false);
    const [locationNote, setLocationNote] = useState<string | null>(null);
    const choseOrigin = useRef(false);
    const [result, setResult] = useState<ArriveBy.PlanResult | null>(null);
    const [status, setStatus] = useState<Status>("idle");
    const [colors, setColors] = useState<Record<string, string>>({});
    const container = useRef<HTMLDivElement>(null);

    useEffect(() => {
        Places.getBuildings().then(setBuildings);
    }, []);

    useEffect(() => {
        if (container.current) {
            L.DomEvent.disableClickPropagation(container.current);
            L.DomEvent.disableScrollPropagation(container.current);
        }
    }, []);

    // A link with a destination but no time gets the default, so the rest of the panel has a target too
    useEffect(() => {
        if (Destination.getBy() === null) Destination.setBy(by);
    }, [by]);

    // The map arrives after the first render, and the nearby stops may find a location later; neither
    // overrides a choice the rider made with the buttons
    useEffect(() => {
        if (choseOrigin.current) return;
        const place = position ?? (map ? { lat: map.getCenter().lat, lng: map.getCenter().lng } : undefined);
        if (!place) return;
        const kind = position && positionFromLocation ? "location" : "map";
        setOrigin(current => current && current.lat === place.lat && current.lng === place.lng && current.kind === kind
            ? current
            : { lat: place.lat, lng: place.lng, kind });
    }, [position, positionFromLocation, map]);

    /** Starts the plan from the middle of the map as it is now */
    const useMapCenter = () => {
        const center = map?.getCenter();
        if (!center) return;
        choseOrigin.current = true;
        setLocationNote(null);
        setOrigin({ lat: center.lat, lng: center.lng, kind: "map" });
    };

    /** Asks the browser for the rider's location, only when they press the button */
    const locate = () => {
        if (!navigator.geolocation) {
            useMapCenter();
            setLocationNote("This browser can't share a location, so plans start from the map center.");
            return;
        }
        setLocating(true);
        navigator.geolocation.getCurrentPosition(
            found => {
                setLocating(false);
                setLocationNote(null);
                choseOrigin.current = true;
                setOrigin({ lat: found.coords.latitude, lng: found.coords.longitude, kind: "location" });
            },
            error => {
                setLocating(false);
                // The fallback first clears old messages, so the explanation goes after it
                useMapCenter();
                setLocationNote(error.code === error.PERMISSION_DENIED
                    ? "Location is blocked for this site, so plans start from the map center."
                    : "Couldn't get your location, so plans start from the map center.");
            },
            { timeout: 10000, maximumAge: 60000 });
    };

    // Campus buildings first, then anything else in the metro the geocoder knows
    useEffect(() => {
        const text = query.trim();
        // The chosen place stays in the box without re-opening the list
        if (text.length < 2 || (target && text === target.name)) { setSuggestions([]); return; }
        let cancelled = false;
        const timeout = setTimeout(async () => {
            const campus = Places.matchBuildings(buildings, text);
            const found = text.length >= 3 ? await Places.search(text).catch(() => []) : [];
            if (cancelled) return;
            const named = new Set(campus.map(place => place.name.toLowerCase()));
            setSuggestions([...campus, ...found.filter(place => !named.has(place.name.toLowerCase()))].slice(0, 6));
        }, 300);
        return () => { cancelled = true; clearTimeout(timeout); };
    }, [query, buildings, target]);

    const select = (place: Places.Place) => {
        setQuery(place.name);
        setSuggestions([]);
        setTarget({ name: place.name, lat: place.lat, lng: place.lng });
        Destination.set({ name: place.name, lat: place.lat, lng: place.lng });
        // Drops the phone keyboard so the results are visible
        (document.activeElement as HTMLElement | null)?.blur();
    };

    const find = useCallback(async () => {
        if (!target || !origin) return;
        const arriveBy = Destination.arriveBy();
        // Nothing to plan when the target time has already gone today
        if (arriveBy === null || arriveBy < Date.now()) return;
        setStatus("loading");
        const found = await ArriveBy.plan({ lat: origin.lat, lng: origin.lng }, { lat: target.lat, lng: target.lng }, arriveBy);
        setResult(found);
        setStatus("done");
        const routeIds = [...new Set(found.options.map(option => option.routeId))];
        const loaded: Record<string, string> = {};
        await Promise.all(routeIds.map(async id => { loaded[id] = await Resources.getColor(id); }));
        setColors(previous => ({ ...previous, ...loaded }));
    }, [target, origin]);

    // Plans as soon as there is somewhere to go, and again when the time or the starting point changes
    useEffect(() => {
        if (!target || !origin) return;
        const timeout = setTimeout(find, 250);
        return () => clearTimeout(timeout);
    }, [target, origin, by, find]);

    const setTime = (text: string) => {
        const match = /^(\d{1,2}):(\d{2})$/.exec(text);
        if (!match) return;
        const minutes = Number(match[1]) * 60 + Number(match[2]);
        setBy(minutes);
        Destination.setBy(minutes);
    };

    const arriveBy = Destination.arriveBy();
    const passed = arriveBy !== null && arriveBy < Date.now();
    const options = result?.options ?? [];
    const originText = origin ? (origin.kind === "location" ? "your location" : "the map center") : "the map center";

    return (
        <div className="plan" ref={container}>
            <div className="plan-field">
                <label htmlFor="plan-destination">Where to</label>
                <input id="plan-destination" type="text" value={query} placeholder="Building or place"
                       autoComplete="off" role="combobox" aria-expanded={suggestions.length > 0} aria-controls="plan-suggestions"
                       aria-autocomplete="list"
                       onChange={event => { setQuery(event.target.value); setTarget(null); Destination.set(null); }}
                       onKeyDown={event => {
                           if (event.key === "Enter" && suggestions.length) { event.preventDefault(); select(suggestions[0]); }
                           if (event.key === "Escape") setSuggestions([]);
                       }}/>
                {suggestions.length > 0 && (
                    <ul id="plan-suggestions" className="plan-suggestions" role="listbox" aria-label="Matching places">
                        {suggestions.map(place => (
                            <li key={place.id} role="presentation">
                                <button type="button" role="option" aria-selected={target?.name === place.name} onClick={() => select(place)}>
                                    <b>{place.name}</b> <span>{place.detail}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
            <div className="plan-field plan-time">
                <label htmlFor="plan-arrive-by">Arrive by</label>
                <input id="plan-arrive-by" type="time" value={fieldTime(by)} onChange={event => setTime(event.target.value)}/>
                <button type="button" className="plan-go" onClick={find} disabled={!target || !origin || passed}>Find a ride</button>
            </div>
            <div className="plan-origin">
                <p className="plan-origin-text">
                    From {originText} · up to a {Live.walkMinutes(ArriveBy.MAX_WALK_METERS)} min walk to a stop
                </p>
                <div className="plan-origin-actions">
                    <button type="button" className="plan-locate" onClick={locate} disabled={locating}
                            aria-pressed={origin?.kind === "location"}>
                        {locating ? "Finding you…" : "Use my location"}
                    </button>
                    <button type="button" className="plan-locate" onClick={useMapCenter} aria-pressed={origin?.kind === "map"}>
                        Map center
                    </button>
                </div>
                {locationNote && <p className="plan-location-note" role="status">{locationNote}</p>}
            </div>
            <div className="plan-results" aria-live="polite">
                {!target && <p className="muted">Pick a campus building or search for a place to see which bus gets you there.</p>}
                {target && passed && <p className="plan-warn">{clock(arriveBy!)} has already passed today. Pick a later time.</p>}
                {target && !passed && status === "loading" && <p className="muted">Finding rides…</p>}
                {target && !passed && status === "done" && result?.failed && (
                    <p className="plan-warn">Couldn't load ride times. Check your connection, then try Find a ride again.</p>
                )}
                {target && !passed && status === "done" && result && !result.failed && options.length === 0 && (
                    <p className="plan-warn">
                        No direct ride from stops near you to {target.name}. This planner shows one-seat rides only,
                        so it won't invent a transfer. Try a stop closer to {target.name}.
                    </p>
                )}
                {target && !passed && status === "done" && options.length > 0 && (
                    <>
                        {result?.missesTarget && (
                            <p className="plan-warn">No direct ride arrives by {clock(arriveBy!)}. The earliest arrival misses your target:</p>
                        )}
                        <ul className="plan-options" aria-label={"Ways to reach " + target.name}>
                            {options.map(option => (
                                <li key={option.routeId + option.stopId + option.departureAt}>
                                    <div className="plan-option-head">
                                        <span className="chip" style={{ background: "#" + (colors[option.routeId] ?? "444444") }}>{option.routeName}</span>
                                        <span className="plan-leave">
                                            {option.leaveAt <= Date.now() ? "Leave now" : "Leave by " + clock(option.leaveAt)}
                                        </span>
                                        <span className={"plan-arrive" + (option.onTime ? "" : " late")}>
                                            arrives {clock(option.arrivalAt)}
                                        </span>
                                    </div>
                                    <p className="plan-legs">
                                        {option.walkToStop} min walk to {option.stopName}
                                        {" · "}{option.live ? "Live" : "Scheduled"} {clock(option.departureAt)}
                                        {" · "}ride {option.rideMinutes} min → {option.toStopName ?? "your stop"}
                                        {" · "}{option.walkFromStop} min walk
                                    </p>
                                </li>
                            ))}
                        </ul>
                    </>
                )}
            </div>
            <p className="muted plan-note">
                Ride times are typical for the route and direction. Times are shown to the minute, and arriving up to
                {" "}{ArriveBy.GRACE_MINUTES} minutes after your target still counts. Arrival times use the live feed when a bus is tracked.
            </p>
        </div>
    );
}
