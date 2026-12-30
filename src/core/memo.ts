import type { Ledger, Transaction } from "./model";

/** The sections that are records of items by their ID, which are saved item by item. */
export const recordSections = ["categories", "payees", "trips", "places", "annotations", "repayments", "transfers"] as const satisfies (keyof Ledger)[];

// The fields reports read. Every change replaces the ledger, or at least the changed field, so their identities name a revision.
const fields = ["sources", "currencies", "rates", "transferRules", ...recordSections] as const;
const caches = new WeakMap<object, { revision: unknown[]; values: Map<string, unknown> }>();

/** Layout and card preference changes leave all the inputs to reports intact. */
export function reuseReports(previous: Ledger, next: Ledger) {
  const cache = caches.get(previous);
  if (cache && fields.every((field, index) => next[field] === cache.revision[index])) caches.set(next, cache);
}

/** A value derived from a ledger, computed once per revision of the fields reports read. */
export function derived<T>(ledger: Partial<Pick<Ledger, (typeof fields)[number]>>, name: string, make: () => T): T {
  let cache = caches.get(ledger);
  if (!cache || fields.some((field, index) => ledger[field] !== cache!.revision[index]))
    caches.set(ledger, cache = { revision: fields.map((field) => ledger[field]), values: new Map() });
  if (!cache.values.has(name)) cache.values.set(name, make());
  return cache.values.get(name) as T;
}

/** The value under a key, made and stored when the map has none. */
export function getOrAdd<K, V>(map: { get(key: K): V | undefined; set(key: K, value: V): unknown }, key: K, make: () => V): V {
  let value = map.get(key);
  if (value === undefined) map.set(key, value = make());
  return value;
}

/** A per-transaction value derived from a ledger revision. */
export const perTransaction = <T>(ledger: Parameters<typeof derived>[0], name: string, transaction: Transaction, make: () => T): T =>
  getOrAdd(derived(ledger, name, () => new WeakMap<Transaction, T>()), transaction, make);
