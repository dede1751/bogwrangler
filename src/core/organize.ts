import type { Annotation, Direction, Ledger, Person, PlaceDefinition, Transaction, TransactionAnnotation } from "./model";
import {
  annotationValidator, directionOf, mergeAnnotations, monthFor, normalizeLabel, payeeDefault, payeeDefaultKey, payeeDirections, resolveAnnotation, transactionDescriptionLimit,
} from "./categories";
import { transactionDate } from "./dates";
import { tidy } from "./identity";
import { allTransactions } from "./ledger";
import { newId, otherNames, validateConnections } from "./people";
import { findPlace, placeKey } from "./gazetteer";

const tripName = (value: string) => {
  const name = tidy(value);
  if (!name || name.length > 100) throw new Error("Enter a trip name of up to 100 characters.");
  return name;
};

const tripNamed = (ledger: Ledger, name: string) =>
  Object.entries(ledger.trips ?? {}).find(([, trip]) => normalizeLabel(trip) === normalizeLabel(name))?.[0];

/** A payment's label as its editor holds it: `trip` is a trip ID, "holiday" or "", and `month` is "" for the one its date implies. */
export interface PaymentLabel extends Annotation { description: string; trip: string; month: string }

/** Labels a payment in `previous`, the ledger's annotations or an import's draft. */
export function labelPayment(ledger: Ledger, transaction: Transaction, { category, cadence, description, trip, month }: PaymentLabel, previous = ledger.annotations): Ledger {
  if (!annotationValidator(ledger)({ category, cadence }, directionOf(transaction)))
    throw new Error("Choose a valid category and payment frequency.");
  description = description.trim();
  if (description.length > transactionDescriptionLimit)
    throw new Error(`Use at most ${transactionDescriptionLimit} characters for the description.`);
  const annotations = mergeAnnotations(previous);
  annotations.transactions[transaction.id] = {
    category, cadence,
    ...(trip === "holiday" ? { holiday: true } : trip ? { tripId: trip } : {}),
    ...(description ? { description } : {}),
    ...(cadence !== "once" && month && month !== monthFor(transactionDate(transaction), cadence) ? { month } : {}),
  };
  return { ...ledger, annotations };
}

/** Returns the trip with this name, adding it when none matches. */
export function ensureTrip(ledger: Ledger, value: string): [Ledger, string] {
  const name = tripName(value);
  const existing = tripNamed(ledger, name);
  if (existing) return [ledger, existing];
  const id = newId("trip", normalizeLabel(name), ledger.trips ?? {});
  return [{ ...ledger, trips: { ...ledger.trips, [id]: name } }, id];
}

export function renameTrip(ledger: Ledger, id: string, value: string): Ledger {
  const name = tripName(value);
  if (!ledger.trips?.[id]) throw new Error("Trip no longer exists.");
  if (![undefined, id].includes(tripNamed(ledger, name))) throw new Error("That trip already exists.");
  return { ...ledger, trips: { ...ledger.trips, [id]: name } };
}

/** A label moved from a trip, or from "holiday", to another trip, to "holiday", or to no trip (""). */
export function moveTrip(annotation: TransactionAnnotation, from: string, into: string): TransactionAnnotation {
  const { holiday, tripId, ...rest } = annotation;
  if ((tripId ?? (holiday ? "holiday" : "")) !== from) return annotation;
  return { ...rest, ...(into === "holiday" ? { holiday: true } : into ? { tripId: into } : {}) };
}

/**
 * Moves every payment of a trip, or of the unnamed "holiday" group, to another trip, to "holiday", or to no trip ("").
 * A named trip is deleted afterwards.
 */
export function removeTrip(ledger: Ledger, from: string, into = ""): Ledger {
  if (from !== "holiday" && !ledger.trips?.[from]) throw new Error("Trip no longer exists.");
  if (into === from || (into && into !== "holiday" && !ledger.trips?.[into])) throw new Error("Choose another trip.");
  const annotations = mergeAnnotations(ledger.annotations);
  // Labels whose payment has left the statements move too.
  const labels = new Map<string, TransactionAnnotation | undefined>(Object.entries(annotations.transactions));
  for (const transaction of allTransactions(ledger)) labels.set(transaction.id, resolveAnnotation(ledger, transaction).annotation);
  for (const [key, annotation] of labels) {
    const moved = annotation && moveTrip(annotation, from, into);
    if (moved && moved !== annotation) annotations.transactions[key] = moved;
  }
  // Repayments of the whole trip go with its payments; they can't belong to an unnamed holiday.
  const transactions = structuredClone(ledger.connections?.transactions ?? {});
  for (const detail of Object.values(transactions)) for (const repayment of detail.repayments ?? []) {
    if (repayment.trip !== from) continue;
    if (!into || into === "holiday") throw new Error("Its repayments need a trip: move its payments to another trip, or unlink them first.");
    repayment.trip = into;
  }
  const { [from]: _, ...trips } = ledger.trips ?? {};
  return { ...ledger, annotations, trips, ...(ledger.connections && { connections: { ...ledger.connections, transactions } }) };
}

export function savePayeeDefaults(ledger: Ledger, id: string, defaults: Record<Direction, Annotation>): Ledger {
  if (!ledger.connections?.people[id] && !ledger.connections?.businesses?.[id]) throw new Error("Payee no longer exists.");
  const annotations = mergeAnnotations(ledger.annotations);
  const valid = annotationValidator(ledger);
  for (const direction of payeeDirections) {
    const { category, cadence } = defaults[direction];
    if (!valid(defaults[direction], direction)) throw new Error("Choose a valid category.");
    const key = payeeDefaultKey(id, direction);
    if (category || cadence !== "once") annotations.rules[key] = { category, cadence };
    else delete annotations.rules[key];
  }
  return { ...ledger, annotations };
}

function movePayeeDefaults(ledger: Ledger, id: string, into: string) {
  const annotations = mergeAnnotations(ledger.annotations);
  for (const direction of payeeDirections) {
    const prior = payeeDefault(ledger, id, direction);
    if (into && prior && !payeeDefault(ledger, into, direction))
      annotations.rules[payeeDefaultKey(into, direction)] = prior;
    delete annotations.rules[payeeDefaultKey(id, direction)];
  }
  return annotations;
}

/** A person or business that also takes over the names of one merged into it. */
const withNames = <T extends Person>(target: T, { name, aliases }: Person): T =>
  ({ ...target, aliases: [...new Set([...target.aliases, name, ...aliases])] });

/** Deletes a person, or merges them into another one, who also takes over their names and repayments. */
export function removePerson(ledger: Ledger, id: string, into = ""): Ledger {
  const connections = ledger.connections;
  const person = connections?.people[id];
  if (!connections || !person) throw new Error("Person no longer exists.");
  if (into === id || (into && !connections.people[into])) throw new Error("Choose another person.");
  const transactions = structuredClone(connections.transactions);
  for (const detail of Object.values(transactions)) {
    if (detail.personId === id) {
      if (into) detail.personId = into;
      else delete detail.personId;
    }
    for (const repayment of detail.repayments ?? []) {
      if (repayment.person !== id) continue;
      if (!into) throw new Error(`Unlink ${person.name}'s repayments first, or merge them into another person.`);
      repayment.person = into;
    }
  }
  const { [id]: _, ...people } = connections.people;
  if (into) people[into] = withNames(people[into], person);
  const next = { ...ledger, annotations: movePayeeDefaults(ledger, id, into), connections: { ...connections, people, transactions } };
  validateConnections(next);
  return next;
}

export function saveRule(ledger: Ledger, rule: string, change: Annotation | undefined): Ledger {
  const annotations = mergeAnnotations(ledger.annotations);
  if (!annotations.rules[rule]) throw new Error("Payee rule no longer exists.");
  if (!change) delete annotations.rules[rule];
  else {
    if (!annotationValidator(ledger)(change)) throw new Error("Choose a valid category.");
    annotations.rules[rule] = { ...annotations.rules[rule], ...change };
  }
  return { ...ledger, annotations };
}

/** Deletes a business, or merges it into another one, which takes over its names and assigned payments. */
export function removeBusiness(ledger: Ledger, id: string, into = ""): Ledger {
  const connections = ledger.connections;
  const business = connections?.businesses?.[id];
  if (!connections?.businesses || !business) throw new Error("Business no longer exists.");
  if (into === id || (into && !connections.businesses[into])) throw new Error("Choose another business.");
  const transactions = Object.fromEntries(Object.entries(connections.transactions).map(([key, detail]) => {
    if (detail.businessId !== id) return [key, detail];
    const { businessId: _, ...rest } = detail;
    return [key, into ? { ...rest, businessId: into } : rest];
  }));
  const { [id]: _, ...businesses } = connections.businesses;
  if (into) businesses[into] = withNames(businesses[into], business);
  return { ...ledger, annotations: movePayeeDefaults(ledger, id, into), connections: { ...connections, businesses, transactions } };
}

/** Adds or edits a place, returning its ID. A renamed place keeps its previous name as another name. */
export function savePlace(ledger: Ledger, definition: PlaceDefinition, existingId?: string): [Ledger, string] {
  const places = ledger.places ?? {};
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
  const { [id]: removed, ...places } = ledger.places ?? {};
  if (!removed) throw new Error("Place no longer exists.");
  return { ...ledger, places };
}
