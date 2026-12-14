/**
 * Places a rider can pick as a destination: campus buildings from the committed GeoJSON, and anything else
 * through the same free OpenStreetMap geocoder the search bar uses.
 */
namespace Places {
    export interface Place {
        id: string;
        name: string;
        detail: string;
        lat: number;
        lng: number;
    }

    /**
     * Searches the Twin Cities for places matching some text
     * @param query what the rider typed
     * @param signal aborts the request when the query changes
     */
    export async function search(query: string, signal?: AbortSignal) : Promise<Place[]> {
        const response = await fetch(PHOTON_URL + encodeURIComponent(query), { signal });
        const data = await response.json();
        return (data.features ?? []).map((feature: any) => {
            const p = feature.properties;
            return {
                id: `${p.osm_type}${p.osm_id}`,
                name: p.name ?? [p.housenumber, p.street].filter(Boolean).join(" "),
                detail: [p.name ? p.street : null, p.city].filter(Boolean).join(", "),
                lat: feature.geometry.coordinates[1],
                lng: feature.geometry.coordinates[0],
            };
        });
    }

    /**
     * Every campus building by name and center point, loaded once
     */
    export function getBuildings() : Promise<Place[]> {
        buildings ??= fetch(process.env.PUBLIC_URL + "/data/campus-buildings.json")
            .then(response => response.ok ? response.json() : undefined)
            .then(data => (data?.features ?? []).map((feature: any) => {
                const ring: number[][] = feature.geometry.coordinates[0];
                // The closing point repeats the first one, so it's left out of the average
                const points = ring.slice(0, -1);
                const [lat, lng] = points.reduce((sum, [x, y]) => [sum[0] + y, sum[1] + x], [0, 0]);
                return {
                    id: "campus-" + feature.properties.name,
                    name: feature.properties.name,
                    detail: "Campus building",
                    lat: lat / points.length,
                    lng: lng / points.length,
                };
            }))
            .catch(() => []);
        return buildings;
    }

    /**
     * Campus buildings whose name matches what the rider typed, best match first
     * @param all buildings, as returned by getBuildings
     * @param query what the rider typed
     */
    export function matchBuildings(all: Place[], query: string, limit = 3) : Place[] {
        const words = query.toLowerCase().split(/\s+/).filter(Boolean);
        if (!words.length) return [];
        return all
            .map(place => {
                const name = place.name.toLowerCase();
                // Every typed word has to appear, so "fraser hall" finds "Fraser Hall"
                if (!words.every(word => name.includes(word))) return undefined;
                const starts = name.startsWith(words[0]) ? 0 : 1;
                const position = name.indexOf(words[0]);
                return { place, rank: starts * 100 + position + name.length / 100 };
            })
            .filter(Boolean)
            .sort((a, b) => a!.rank - b!.rank)
            .slice(0, limit)
            .map(found => found!.place);
    }

    /* Private */

    // Free OpenStreetMap geocoder, biased toward the Twin Cities
    const PHOTON_URL = "https://photon.komoot.io/api/?limit=5&lat=44.9737&lon=-93.2317&bbox=-93.8,44.6,-92.7,45.3&q=";
    let buildings : Promise<Place[]> | undefined;
}

export default Places;
