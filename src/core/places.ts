import type { Ledger, Transaction } from "./model";
import { categoryIndex, businessFor, hasHolidayLabel, personFor, reportedCategory, resolveAnnotation } from "./categories";
import { transactionDate } from "./dates";
import { transactionValueIn } from "./fx";
import { getOrAdd } from "./memo";
import { sumKnown } from "./money";
import { accountIndex } from "./ledger";
import { inPeriod, type Period } from "./period";
import { countryName, distanceKm, findPlace, placeInText, placeKey, radians, type Place } from "./gazetteer";

type PlaceSource = "statement" | "description" | "merchant" | "trip" | "day";
/** Where a payment was made. A transit payment was passed on the way, so it places neither its day nor other payments. */
interface PaymentPlace { place: Place; source: PlaceSource; trip: boolean; transit: boolean }

// Bills, subscriptions, and investments have no meaningful place.
const placelessCategories = new Set(["expense:rent", "expense:phone", "expense:subscriptions", "expense:investments", "expense:insurance", "expense:fees"]);
// A web address marks an online shop; other online businesses are marked as having no place in Organize.
const online = /\.(?:com|io|de|it)\b|www\./i;
const toPeople = /BANCOMAT Pay\s+Verso|Bonifico da Voi disposto|Pagamento (?:da cellulare|generico)/i;

/** The town a statement prints for the merchant, or one its text names. */
function statementCity(ledger: Ledger, transaction: Transaction, source: string) {
  if (transaction.town) return findPlace(ledger, transaction.town);
  const text = transaction.description;
  const match = (source === "ubs" ? text.match(/\b\d{4,5} ([A-Z][A-Za-zÀ-ÿ.' -]{2,}?)(?:;|\n|TWINT|$)/) : null)
    ?? text.match(/ ([A-Z][a-zA-Z' -]+) \(CTV\. DI/);
  return match ? findPlace(ledger, match[1].trim()) : undefined;
}

/** The merchant part of a payment, used to carry a known place over to the same merchant's other payments. */
function merchant(ledger: Ledger, transaction: Transaction) {
  const business = businessFor(ledger, transaction);
  if (business) return business;
  const lines = transaction.description.split("\n");
  const pos = lines.join(" ").match(/POS (.+?)\s?\d\d\/\d\d-/)?.[1];
  const name = transaction.counterparty ?? lines.find((line) => line.startsWith("PRESSO "))?.slice(7) ?? pos ?? lines[0];
  return placeKey(name.split(",")[0]).split(" ").slice(0, 2).join(" ");
}

export function paymentPlaces(ledger: Ledger, transactions: Transaction[], internal: Set<string>) {
  const accounts = accountIndex(ledger);
  const located = new Map<string, PaymentPlace>();
  const pending: { transaction: Transaction; tripId?: string; holiday: boolean; transit: boolean }[] = [];
  const merchants = new Map<string, Set<Place>>();
  const tripStops = new Map<string, Set<Place>>();
  const byDay = new Map<string, Set<Place>>();
  const dayKey = (transaction: Transaction) => `${accounts.get(transaction.accountId)?.source}:${transactionDate(transaction)}`;
  const add = (index: Map<string, Set<Place>>, key: string, place: Place) => getOrAdd(index, key, () => new Set()).add(place);
  for (const transaction of transactions) {
    if (transaction.amount.minor >= 0 || internal.has(transaction.id) || transaction.kind === "fee" || transaction.kind === "exchange") continue;
    const annotation = resolveAnnotation(ledger, transaction).annotation;
    const text = `${transaction.description} ${transaction.counterparty ?? ""}`;
    const location = ledger.connections?.businesses?.[businessFor(ledger, transaction)]?.location;
    if (placelessCategories.has(annotation?.category ?? "") || transaction.counterpartyType === "person" || location === "remote" ||
      personFor(ledger, transaction) || toPeople.test(transaction.description) || online.test(text)) continue;
    const tripId = annotation?.tripId;
    const holiday = hasHolidayLabel(annotation);
    const source = accounts.get(transaction.accountId)?.source ?? "";
    const headOffice = location === "office";
    const transit = location === "transit";
    const statement = headOffice ? undefined : statementCity(ledger, transaction, source);
    const described = statement || headOffice ? undefined : placeInText(ledger, transaction.counterparty ?? transaction.description.split("\n").slice(0, 2).join(" "));
    const place = statement ?? described;
    if (place) {
      located.set(transaction.id, { place, source: statement ? "statement" : "description", trip: holiday, transit });
      if (transit) continue;
      add(merchants, merchant(ledger, transaction), place);
      add(byDay, dayKey(transaction), place);
      if (tripId) add(tripStops, tripId, place);
    } else pending.push({ transaction, tripId, holiday, transit });
  }
  const unique = (places: Set<Place> | undefined) => places?.size === 1 ? places.values().next().value : undefined;
  for (const { transaction, tripId, holiday, transit } of pending) {
    const name = tripId ? ledger.trips?.[tripId] ?? "" : "";
    const trip = name ? findPlace(ledger, name) ?? placeInText(ledger, name) : undefined;
    const sameCountry = (place: Place) => !trip || place.country === trip.country;
    const day = unique(byDay.get(dayKey(transaction)));
    const known = unique(merchants.get(merchant(ledger, transaction)));
    if (day && sameCountry(day)) located.set(transaction.id, { place: day, source: "day", trip: holiday, transit });
    else if (known && sameCountry(known)) located.set(transaction.id, { place: known, source: "merchant", trip: holiday, transit });
    else if (trip && ![...tripStops.get(tripId!) ?? []].some(place => place.country === trip.country && distanceKm(place, trip) >= 30))
      located.set(transaction.id, { place: trip, source: "trip", trip: true, transit });
  }
  return located;
}

export interface PlaceTotal {
  id: string;
  name: string;
  place: Place;
  value: number;
  trip: number;
  transactionIds: string[];
  categories: Map<string, number>;
  /** Where a group is drawn: the spending-weighted middle of its towns. Towns are drawn at their own place. */
  centre?: { lat: number; lon: number };
  /** A group's town names, largest first. */
  members?: string[];
}

/** Mostly spent on trips, which the dashboard colours apart from everyday spending. */
export const isTrip = ({ trip, value }: { trip: number; value: number }) => trip * 2 > value;

/** Places ranked by how many of the ledger's payments were located there; grouping in this order keeps areas the same across periods. */
export function placeOrder(located: Map<string, PaymentPlace>): Place[] {
  const counts = new Map<string, { place: Place; count: number }>();
  for (const { place } of located.values()) counts.set(place.id, { place, count: (counts.get(place.id)?.count ?? 0) + 1 });
  return [...counts.values()].sort((a, b) => b.count - a.count || a.place.id.localeCompare(b.place.id)).map(({ place }) => place);
}

/** The spending-weighted middle of some places, averaged on the sphere so it stays right across the 180th meridian. */
function weightedCentre(parts: { place: Place; value: number }[]) {
  const [x, y, z] = parts.reduce(([x, y, z], { place, value }) => {
    const [lat, lon, weight] = [radians(place.lat), radians(place.lon), Math.max(value, 1)];
    return [x + Math.cos(lat) * Math.cos(lon) * weight, y + Math.cos(lat) * Math.sin(lon) * weight, z + Math.sin(lat) * weight];
  }, [0, 0, 0]);
  return { lat: Math.atan2(z, Math.hypot(x, y)) * 180 / Math.PI, lon: Math.atan2(y, x) * 180 / Math.PI };
}

/** Spending per place in a period, largest first, with how much of it was on trips. */
export function placeTotals(ledger: Ledger, transactions: Transaction[], located: Map<string, PaymentPlace>, currency: string,
  selected: (transaction: Transaction) => boolean) {
  const totals = new Map<string, PlaceTotal>();
  const byCategory = categoryIndex(ledger);
  let missing = 0;
  for (const transaction of transactions) {
    if (!selected(transaction) || transaction.amount.minor >= 0) continue;
    const found = located.get(transaction.id);
    if (!found) continue;
    const { place } = found;
    const value = transactionValueIn(transaction, currency, ledger.quotes, -transaction.amount.minor);
    if (value === undefined) { missing++; continue; }
    const total = getOrAdd(totals, place.id, () => ({ id: `place:${place.id}`, name: place.name, place, value: 0, trip: 0, transactionIds: [], categories: new Map() }));
    total.value += value;
    if (found.trip) total.trip += value;
    total.transactionIds.push(transaction.id);
    const { id: category } = reportedCategory(byCategory, transaction, resolveAnnotation(ledger, transaction).annotation?.category, "expense");
    total.categories.set(category, (total.categories.get(category) ?? 0) + value);
  }
  return { places: [...totals.values()].sort((a, b) => b.value - a.value), missing };
}

interface DaySpot { place: Place; value: number | undefined; trip: boolean; direct: number; transactionIds: string[] }

/** Rank places by direct purchases first and spending second. */
export function placeDays(ledger: Ledger, transactions: Transaction[], located: Map<string, PaymentPlace>, period: Period, currency: string) {
  const days = new Map<string, Map<string, DaySpot>>();
  for (const transaction of transactions) {
    const found = located.get(transaction.id);
    const date = transactionDate(transaction);
    if (!found || found.source === "trip" || found.transit || !inPeriod(date, period)) continue;
    const value = transactionValueIn(transaction, currency, ledger.quotes, -transaction.amount.minor);
    const current = getOrAdd(getOrAdd(days, date, () => new Map()), found.place.id, (): DaySpot =>
      ({ place: found.place, value: 0, trip: false, direct: 0, transactionIds: [] }));
    current.value = sumKnown([current.value, value]);
    current.trip ||= found.trip;
    if (found.source === "statement" || found.source === "description") current.direct++;
    current.transactionIds.push(transaction.id);
  }
  return new Map([...days].map(([date, day]) => [date, [...day.values()].sort((a, b) => b.direct - a.direct || (b.value ?? 0) - (a.value ?? 0))]));
}

export type PlaceLevel = "town" | "area" | "region" | "country";
export const placeLevels: [PlaceLevel, string][] = [["town", "Town"], ["area", "Area"], ["region", "Region"], ["country", "Country"]];
export interface PlaceGroup { id: string; name: string; anchor: Place; size: number }

/**
 * Groups places, given most important first. An area gathers the towns within 30 km of its most important town;
 * regions are cantons, Italian regions, and their equivalents.
 */
export function placeGroups(ordered: Place[], level: PlaceLevel) {
  const groups = new Map<string, PlaceGroup>();
  const byPlace = new Map<string, PlaceGroup>();
  for (const place of ordered) {
    const key = level === "area" ? [...groups.values()].find(({ anchor }) => anchor.country === place.country && distanceKm(anchor, place) < 30)?.id
      : `${level}:${level === "town" ? place.id : level === "region" ? `${place.country}:${place.region}` : place.country}`;
    const group = (key && groups.get(key)) || { id: key ?? `area:${place.id}`, anchor: place, size: 0,
      name: level === "region" ? place.region : level === "country" ? countryName(place.country) : place.name };
    groups.set(group.id, group);
    group.size++;
    byPlace.set(place.id, group);
  }
  for (const group of groups.values()) if (level === "area" && group.size > 1) group.name = `${group.anchor.name} area`;
  return byPlace;
}

/** Merges place totals into groups, largest first. Pass groups made from `placeOrder` to keep areas the same across periods. */
export function groupTotals(totals: PlaceTotal[], level: PlaceLevel, groups = placeGroups(totals.map(({ place }) => place), level)): PlaceTotal[] {
  if (level === "town") return totals;
  const parts = new Map<PlaceGroup, PlaceTotal[]>();
  for (const total of totals) getOrAdd(parts, groups.get(total.place.id)!, () => []).push(total);
  return [...parts].map(([group, members]) => {
    const categories = new Map<string, number>();
    for (const [category, value] of members.flatMap((member) => [...member.categories])) categories.set(category, (categories.get(category) ?? 0) + value);
    return {
      // An area with one town in the period is named after that town rather than the anchor it usually shares.
      id: `place:${group.id}`, name: level === "area" && members.length === 1 ? members[0].name : group.name, place: group.anchor, categories, centre: weightedCentre(members),
      value: members.reduce((sum, { value }) => sum + value, 0), trip: members.reduce((sum, { trip }) => sum + trip, 0),
      transactionIds: members.flatMap(({ transactionIds }) => transactionIds), members: members.map(({ name }) => name),
    };
  }).sort((a, b) => b.value - a.value);
}

/** The map shows one level at a time, finer as you zoom in, up to each MapLibre zoom; 0 shows the whole world. */
export const mapZoomLevels = [["country", 4], ["region", 6.5], ["area", 9], ["town", Infinity]] as const satisfies [PlaceLevel, number][];
export const levelAt = (zoom: number): PlaceLevel => mapZoomLevels.find(([, to]) => zoom < to)![0];

export interface MapBubble {
  id: string;
  level: PlaceLevel;
  name: string;
  lat: number;
  lon: number;
  value: number;
  /** Size relative to the largest bubble at the same level, from 0 to 1 by area. */
  share: number;
  trip: boolean;
  payments: number;
  members: string[];
}

/** Bubbles for every level's totals, so the map can switch level while zooming without recomputing. */
export function mapBubbles(levels: [PlaceLevel, PlaceTotal[]][]): MapBubble[] {
  return levels.flatMap(([level, totals]) => totals.map((total) => ({
    id: total.id, level, name: total.name, lat: (total.centre ?? total.place).lat, lon: (total.centre ?? total.place).lon, value: total.value, trip: isTrip(total),
    share: Math.sqrt(Math.max(total.value, 0) / (totals[0].value || 1)), payments: total.transactionIds.length, members: total.members ?? [],
  })));
}

/** The places that hold most of the spending, leaving out cheap far-away ones such as a stopover, for the starting view. */
export function mainPlaces(totals: PlaceTotal[]) {
  const total = totals.reduce((sum, { value }) => sum + value, 0);
  let framed = totals, kept = total;
  while (framed.length > 1) {
    const centre = weightedCentre(framed);
    const outlier = framed.reduce((a, b) => distanceKm(centre, b.place) > distanceKm(centre, a.place) ? b : a);
    if (outlier.value > total * 0.05 || kept - outlier.value < total * 0.8) break;
    framed = framed.filter((place) => place !== outlier);
    kept -= outlier.value;
  }
  return framed;
}
