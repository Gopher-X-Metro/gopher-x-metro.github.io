import GtfsRealtimeBindings from "gtfs-realtime-bindings";

/** How long one request may take before it is abandoned, in milliseconds */
const TIMEOUT_MS = 8000;
/** Pause before the one retry of a failed request, in milliseconds */
const RETRY_MS = 500;

/**
 * Fetches a URL, aborting it after a timeout so a stalled network can't hang a panel forever
 * @param url       address to fetch
 * @param timeout   how long the request may take, in milliseconds
 */
export async function fetchWithTimeout(url: string, timeout = TIMEOUT_MS) : Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
        return await fetch(url, { signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Runs a request, trying once more after a short pause when it fails.
 * A timeout is not retried: the seconds are already spent, and a panel waiting twice as long is worse than
 * showing its error or last known times.
 * @param load makes the request; resolves to undefined on failure
 */
async function withRetry<T>(load: () => Promise<T | undefined>) : Promise<T | undefined> {
    try {
        const first = await load();
        if (first !== undefined) return first;
    } catch (e) {
        if ((e as Error)?.name === "AbortError") return undefined;
    }
    await new Promise(resolve => setTimeout(resolve, RETRY_MS));
    try {
        return await load();
    } catch {
        return undefined;
    }
}

/**
 * Fetches JSON, returning undefined when the request fails or the body isn't JSON
 * @param url address to fetch
 */
export async function getJSON(url: string) : Promise<any> {
    return withRetry(async () => {
        const response = await fetchWithTimeout(url);
        return response.ok ? await response.json() : undefined;
    });
}

const cache = new Map<string, { time: number, ttl: number, data: Promise<any> }>();

/**
 * Runs a request and reuses its answer for a while, sharing one request between callers
 * @param key   what the answer is cached under
 * @param ttl   how long to reuse a successful answer, in milliseconds
 * @param load  makes the request; resolves to undefined on failure
 */
function cached<T>(key: string, ttl: number, load: () => Promise<T | undefined>) : Promise<T | undefined> {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.time < hit.ttl) return hit.data;

    const data = load().catch(() => undefined);
    cache.set(key, { time: Date.now(), ttl, data });
    // Failed requests are retried soon instead of being reused
    data.then(result => { if (result === undefined) cache.set(key, { time: Date.now(), ttl: 5000, data }); });
    return data;
}

/**
 * Fetches JSON and reuses the answer for a while, sharing one request between callers
 * @param url   address to fetch
 * @param ttl   how long to reuse a successful answer, in milliseconds
 */
export function getCachedJSON(url: string, ttl: number) : Promise<any> {
    return cached(url, ttl, () => getJSON(url));
}

/**
 * Fetches a GTFS-realtime protobuf feed and reuses the decoded entities for a while
 * @param url   address of the feed
 * @param ttl   how long to reuse a successful answer, in milliseconds
 */
export function getCachedFeed(url: string, ttl: number) : Promise<GtfsRealtimeBindings.transit_realtime.IFeedEntity[] | undefined> {
    return cached(url, ttl, async () => {
        const buffer = await withRetry(async () => {
            const response = await fetchWithTimeout(url);
            return response.ok ? new Uint8Array(await response.arrayBuffer()) : undefined;
        });
        if (!buffer) return undefined;
        try {
            return GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buffer).entity;
        } catch {
            // A truncated or not-a-feed body is no answer, not a crash
            return undefined;
        }
    });
}
