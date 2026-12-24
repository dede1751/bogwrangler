import type { Ledger } from "./model";
import { fold } from "./identity";
import { getOrAdd } from "./memo";

/** A town payments can be placed in, from the places in Organize. Its region groups towns; without one, its country does. */
export interface Place { id: string; name: string; country: string; region: string; lat: number; lon: number }
export type Point = Pick<Place, "lat" | "lon">;

const countryNames = new Intl.DisplayNames("en", { type: "region" });
export const countryName = (code: string) => countryNames.of(code) ?? code;

export const placeKey = (value: string) =>
  fold(value).replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const indexes = new WeakMap<object, Map<string, Place>>();
const noPlaces: NonNullable<Ledger["places"]> = {};
/** The ledger's places by each of their names and other names. */
function placeIndex(ledger: Pick<Ledger, "places">) {
  const stored = ledger.places ?? noPlaces;
  return getOrAdd(indexes, stored, () => new Map(Object.entries(stored).flatMap(([id, { name, country, region, lat, lon, aliases }]) => {
    const place = { id, name, country, region: region || countryName(country), lat, lon };
    return [name, ...aliases].map((alias): [string, Place] => [placeKey(alias), place]);
  })));
}

export const findPlace = (ledger: Pick<Ledger, "places">, value: string) => placeIndex(ledger).get(placeKey(value));

const streetWords = new Set(["via", "viale", "v", "corso", "cso", "piazza", "piazzale", "largo", "strada", "vicolo", "loc"]);
/** The first known town named in free text, skipping street names such as "Via Roma". */
export function placeInText(ledger: Pick<Ledger, "places">, value: string) {
  const names = placeIndex(ledger);
  const words = placeKey(value).split(" ");
  for (let start = 0; start < words.length; start++) {
    if (streetWords.has(words[start - 1])) continue;
    for (let length = words.length - start; length >= 1; length--) {
      const phrase = words.slice(start, start + length).join(" ");
      if (phrase.length < 4) continue;
      const place = names.get(phrase);
      if (place) return place;
    }
  }
}

export const radians = (degrees: number) => degrees * Math.PI / 180;
/** Great-circle distance in kilometres. */
export const distanceKm = (a: Point, b: Point) => 6371 * Math.acos(Math.min(1, Math.sin(radians(a.lat)) * Math.sin(radians(b.lat)) +
  Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.cos(radians(a.lon - b.lon))));
