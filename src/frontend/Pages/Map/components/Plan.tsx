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
    /** How to describe it to the rider */
    label: string;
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
export default function Plan({ map, position, positionLabel }: { map: L.Map | null, position: { lat: number, lng: number } | null, positionLabel?: string }) {
    const [query, setQuery] = useState(Destination.get()?.name ?? "");
    const [target, setTarget] = useState<Destination.Target | null>(Destination.get());
    const [by, setBy] = useState<number>(() => Destination.getBy() ?? defaultBy());
    const [suggestions, setSuggestions] = useState<Places.Place[]>([]);
    const [buildings, setBuildings] = useState<Places.Place[]>([]);
    const [origin, setOrigin] = useState<Origin | null>(position ? { ...position, label: "your location" } : null);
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

    // The nearby stops already located the rider; otherwise ask, and use the middle of the map when that's denied
    useEffect(() => {
        if (position) {
            setOrigin({ ...position, label: positionLabel ?? "your location" });
            return;
        }
        let cancelled = false;
        const fallback = () => {
            const center = map?.getCenter();
            if (center && !cancelled) setOrigin({ lat: center.lat, lng: center.lng, label: "the middle of the map" });
        };
        if (navigator.geolocation)
            navigator.geolocation.getCurrentPosition(
                found => { if (!cancelled) setOrigin({ lat: found.coords.latitude, lng: found.coords.longitude, label: "your location" }); },
                fallback,
                { timeout: 8000, maximumAge: 60000 });
        else fallback();
        return () => { cancelled = true; };
    }, [position, positionLabel, map]);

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

    // Plans as soon as there is somewhere to go, and again when the time changes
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
                                    {place.detail === "Campus building" ? "🏫 " : "📍 "}
                                    <b>{place.name}</b> <span>{place.detail === "Campus building" ? "" : place.detail}</span>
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
            <p className="plan-origin">
                🧭 From {origin ? origin.label : "locating you…"} · up to a {Live.walkMinutes(ArriveBy.MAX_WALK_METERS)} min walk to a stop
            </p>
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
                                        🚶 {option.walkToStop} min to {option.stopName} · {option.live ? "📡 live" : "scheduled"} {clock(option.departureAt)}
                                        {" · "}ride {option.rideMinutes} min → {option.toStopName ?? "your stop"} · 🚶 {option.walkFromStop} min
                                    </p>
                                </li>
                            ))}
                        </ul>
                    </>
                )}
            </div>
            <p className="muted plan-note">Ride times are typical for the route and direction. Plans leave a {ArriveBy.BUFFER_MINUTES} minute cushion, and arrival times use the live feed when a bus is tracked.</p>
        </div>
    );
}
