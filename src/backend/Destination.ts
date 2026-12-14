/**
 * Where the rider is going and when they want to be there, kept in the URL (so a plan can be shared) and
 * in localStorage (so it survives a reload). Never leaves the device.
 */
namespace Destination {
    export interface Target {
        name: string;
        lat: number;
        lng: number;
    }

    /**
     * The destination set now, if any
     */
    export function get() : Target | null {
        return target;
    }

    /**
     * The target arrival as minutes after midnight, or null for "no particular time"
     */
    export function getBy() : number | null {
        return by;
    }

    /**
     * Sets the destination, or clears it with null
     */
    export function set(next: Target | null) : void {
        target = next;
        save();
        notify();
    }

    /**
     * Sets the target arrival as minutes after midnight, or clears it with null
     */
    export function setBy(minutes: number | null) : void {
        by = Number.isFinite(minutes) ? minutes : null;
        save();
        notify();
    }

    /**
     * Runs a function whenever the destination or arrival time changes
     * @returns a function that stops listening
     */
    export function addListener(callbackfn: () => void) : () => void {
        listeners.add(callbackfn);
        return () => { listeners.delete(callbackfn); };
    }

    /**
     * The target arrival for today as epoch milliseconds, or null
     */
    export function arriveBy() : number | null {
        if (by === null) return null;
        const now = new Date();
        return new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.floor(by / 60), by % 60).getTime();
    }

    /* Private */

    const SAVED_KEY = "gxm-destination";
    const listeners = new Set<() => void>();
    let target : Target | null = null;
    let by : number | null = null;

    /** Reads the destination from the URL, falling back to the last one saved */
    function restore() : void {
        const search = new URLSearchParams(window.location.search);
        const to = search.get("to")?.split(",").map(Number);
        if (to?.length === 2 && to.every(Number.isFinite)) {
            target = { name: search.get("toname") ?? "Destination", lat: to[0], lng: to[1] };
            by = parseClock(search.get("by"));
            return;
        }
        try {
            const saved = JSON.parse(localStorage.getItem(SAVED_KEY) ?? "null");
            if (saved && Number.isFinite(saved.lat) && Number.isFinite(saved.lng)) {
                target = { name: saved.name ?? "Destination", lat: saved.lat, lng: saved.lng };
                by = parseClock(saved.by);
            }
        } catch {}
    }

    /** Keeps the address bar shareable and the destination across reloads */
    function save() : void {
        const search = new URLSearchParams(window.location.search);
        for (const key of ["to", "toname", "by"]) search.delete(key);
        if (target) {
            search.set("to", target.lat.toFixed(5) + "," + target.lng.toFixed(5));
            search.set("toname", target.name);
            if (by !== null) search.set("by", String(Math.floor(by / 60)).padStart(2, "0") + ":" + String(by % 60).padStart(2, "0"));
        }
        const query = search.toString();
        window.history.replaceState(window.history.state, "", query ? "./?" + query : "./");
        try {
            if (target) localStorage.setItem(SAVED_KEY, JSON.stringify({ name: target.name, lat: target.lat, lng: target.lng, by }));
            else localStorage.removeItem(SAVED_KEY);
        } catch {}
    }

    /** "09:47" -> 587, or null */
    function parseClock(text: string | null | undefined) : number | null {
        const match = /^(\d{1,2}):(\d{2})$/.exec(text ?? "");
        if (!match) return null;
        const minutes = Number(match[1]) * 60 + Number(match[2]);
        return minutes >= 0 && minutes < 24 * 60 ? minutes : null;
    }

    function notify() : void {
        listeners.forEach(callbackfn => callbackfn());
    }

    restore();
}

export default Destination;
