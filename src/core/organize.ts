import type { Annotation, Direction, Ledger, Payee, PayeeDefault, PlaceDefinition, Transaction } from "./model";
import { annotationValidator, directionOf, directions, isPerson, monthFor, normalizeLabel, transactionDescriptionLimit } from "./categories";
import { transactionDate } from "./dates";
import { newId, tidy } from "./identity";
import { otherNames } from "./people";
import { findPlace, placeKey } from "./gazetteer";

const tripName = (value: string) => {
  const name = tidy(value);
  if (!name || name.length > 100) throw new Error("Enter a trip name of up to 100 characters.");
  return name;
};

const tripNamed = (ledger: Ledger, name: string) =>
  Object.entries(ledger.trips).find(([, trip]) => normalizeLabel(trip) === normalizeLabel(name))?.[0];

/** A payment's label as its editor holds it: `trip` is a trip ID, "holiday" or "", and `month` is "" for the one its date implies. */
interface PaymentLabel extends PayeeDefault { description: string; trip: string; month: string }

export function labelPayment(ledger: Ledger, transaction: Transaction, { category, cadence, description, trip, month }: PaymentLabel): Ledger {
  if (!annotationValidator(ledger)({ category, cadence }, directionOf(transaction)))
    throw new Error("Choose a valid category and payment frequency.");
  description = description.trim();
  if (description.length > transactionDescriptionLimit)
    throw new Error(`Use at most ${transactionDescriptionLimit} characters for the description.`);
  const { payee } = ledger.annotations[transaction.id] ?? {};
  const label: Annotation = {
    category, cadence,
    ...(payee === undefined ? {} : { payee }),
    ...(trip === "holiday" ? { holiday: true } : trip ? { tripId: trip } : {}),
    ...(description ? { description } : {}),
    ...(cadence !== "once" && month && month !== monthFor(transactionDate(transaction), cadence) ? { month } : {}),
  };
  return { ...ledger, annotations: { ...ledger.annotations, [transaction.id]: label } };
}

/** Returns the trip with this name, adding it when none matches. */
export function ensureTrip(ledger: Ledger, value: string): [Ledger, string] {
  const name = tripName(value);
  const existing = tripNamed(ledger, name);
  if (existing) return [ledger, existing];
  const id = newId("trip", normalizeLabel(name), ledger.trips);
  return [{ ...ledger, trips: { ...ledger.trips, [id]: name } }, id];
}

export function renameTrip(ledger: Ledger, id: string, value: string): Ledger {
  const name = tripName(value);
  if (!ledger.trips[id]) throw new Error("Trip no longer exists.");
  if (![undefined, id].includes(tripNamed(ledger, name))) throw new Error("That trip already exists.");
  return { ...ledger, trips: { ...ledger.trips, [id]: name } };
}

/** Labels moved from a trip, or from "holiday", to another trip, to "holiday", or to no trip (""). */
export const moveTrip = (annotations: Ledger["annotations"], from: string, into: string): Ledger["annotations"] =>
  Object.fromEntries(Object.entries(annotations).map(([key, label]) => {
    const { holiday, tripId, ...rest } = label;
    if ((tripId ?? (holiday ? "holiday" : "")) !== from) return [key, label];
    return [key, { ...rest, ...(into === "holiday" ? { holiday: true } : into ? { tripId: into } : {}) }];
  }));

/**
 * Moves every payment of a trip, or of the unnamed "holiday" group, to another trip, to "holiday", or to no trip ("").
 * A named trip is deleted afterwards.
 */
export function removeTrip(ledger: Ledger, from: string, into = ""): Ledger {
  if (from !== "holiday" && !ledger.trips[from]) throw new Error("Trip no longer exists.");
  if (into === from || (into && into !== "holiday" && !ledger.trips[into])) throw new Error("Choose another trip.");
  // Repayments of the whole trip go with its payments; they can't belong to an unnamed holiday.
  if (!ledger.trips[into] && Object.values(ledger.repayments).some(({ trip }) => trip === from))
    throw new Error("Its repayments need a trip: move its payments to another trip, or unlink them first.");
  const repayments = Object.fromEntries(Object.entries(ledger.repayments).map(([id, link]) => [id, link.trip === from ? { ...link, trip: into } : link]));
  const { [from]: _, ...trips } = ledger.trips;
  return { ...ledger, trips, repayments, annotations: moveTrip(ledger.annotations, from, into) };
}

export function savePayeeDefaults(ledger: Ledger, id: string, defaults: Record<Direction, PayeeDefault>): Ledger {
  if (!ledger.payees[id]) throw new Error("Payee no longer exists.");
  const { expense: _, income: __, ...rest } = ledger.payees[id], payee: Payee = rest;
  const valid = annotationValidator(ledger);
  for (const direction of directions) {
    const { category, cadence } = defaults[direction];
    if (!valid(defaults[direction], direction)) throw new Error("Choose a valid category.");
    if (category || cadence !== "once") payee[direction] = { category, cadence };
  }
  return { ...ledger, payees: { ...ledger.payees, [id]: payee } };
}

/** Deletes a person or business, or merges them into another one, who takes over their names, payments and missing defaults. */
export function removePayee(ledger: Ledger, id: string, into = ""): Ledger {
  const { [id]: removed, ...payees } = ledger.payees;
  if (!removed) throw new Error(`${isPerson(id) ? "Person" : "Business"} no longer exists.`);
  if (into && (!payees[into] || isPerson(into) !== isPerson(id))) throw new Error(`Choose another ${isPerson(id) ? "person" : "business"}.`);
  if (!into && Object.values(ledger.repayments).some(({ type, receipt }) => type === "repayment" && ledger.annotations[receipt].payee === id))
    throw new Error(`Unlink ${removed.name}'s repayments first, or merge them into another person.`);
  if (into) {
    const { name, aliases, location: _, ...defaults } = removed;
    payees[into] = { ...defaults, ...payees[into], aliases: [...new Set([...payees[into].aliases, name, ...aliases])] };
  }
  const annotations = Object.fromEntries(Object.entries(ledger.annotations).flatMap(([key, label]) => {
    if (label.payee !== id) return [[key, label]];
    const { payee: _, ...rest } = label;
    return into ? [[key, { ...rest, payee: into }]] : Object.keys(rest).length ? [[key, rest]] : [];
  }));
  return { ...ledger, payees, annotations };
}

/** Adds or edits a place, returning its ID. A renamed place keeps its previous name as another name. */
export function savePlace(ledger: Ledger, definition: PlaceDefinition, existingId?: string): [Ledger, string] {
  const { places } = ledger;
  const name = tidy(definition.name);
  const country = definition.country.trim().toUpperCase();
  const region = definition.region?.trim();
  const { lat, lon } = definition;
  if (existingId && !places[existingId]) throw new Error("Place no longer exists.");
  if (!placeKey(name) || name.length > 100) throw new Error("Enter a place name of up to 100 characters.");
  if (!/^[A-Z]{2}$/.test(country)) throw new Error("Enter the country as a two-letter code, such as CH.");
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw new Error("Enter a latitude from −90 to 90 and a longitude from −180 to 180.");
  const id = existingId ?? newId("place", placeKey(name), places);
  const aliases = otherNames(name, definition.aliases, places[id]?.name, placeKey);
  const taken = [name, ...aliases].find((alias) => ![undefined, id].includes(findPlace(ledger, alias)?.id));
  if (taken) throw new Error(`Another place is already called ${taken}.`);
  const place: PlaceDefinition = { name, country, ...region ? { region } : {}, lat, lon, aliases };
  return [{ ...ledger, places: { ...places, [id]: place } }, id];
}

export function removePlace(ledger: Ledger, id: string): Ledger {
  const { [id]: removed, ...places } = ledger.places;
  if (!removed) throw new Error("Place no longer exists.");
  return { ...ledger, places };
}
