import { isRecord, isSourceId, isTransactionKey, type Annotation, type Ledger, type PayeeDefault } from "./model";
import { isDashboardLayouts, isWidgetOptions } from "./dashboard";
import { isDate } from "./dates";
import { allTransactions, editedKeys, transactionById } from "./ledger";
import { addStatements, isFormat, type Blob } from "./sources";
import { isBusinessLocation, isNamed, validateRepayments } from "./people";
import { internalTransactionIds, isTransferRule } from "./transfers";
import { annotationValidator, directions, isCategoryIcon, isDirection, isPerson, isSpendingGroup, permanentCategories, transactionDescriptionLimit } from "./categories";
import { ecbCurrencies } from "./fx";
import { recordSections } from "./memo";

const string = (value: unknown): value is string => typeof value === "string";
const currency = (value: unknown) => string(value) && /^[A-Z]{3}$/.test(value);
const money = (value: unknown) => isRecord(value) && Number.isSafeInteger(value.minor) && currency(value.currency);
const optional = (value: unknown, valid: (value: unknown) => boolean) => value === undefined || valid(value);
const oneOf = (...values: unknown[]) => (value: unknown) => values.includes(value);
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function validateLedger(data: unknown): Ledger {
  check(isRecord(data) && data.schemaVersion === 2 &&
    recordSections.every((section) => isRecord(data[section])) && optional(data.dashboard, isDashboardLayouts) && optional(data.dashboardOptions, isWidgetOptions), "Invalid ledger schema");
  const entries = (section: typeof recordSections[number]) => Object.entries(data[section] as Record<string, unknown>);
  check(entries("trips").every(([id, name]) => /^trip:[a-f0-9]{1,16}$/.test(id) && string(name) && name.trim() !== "" && name.length <= 100), "Invalid trips");
  check(entries("places").every(([id, place]) =>
    /^place:[a-f0-9]{1,16}$/.test(id) && isNamed(place) && string(place.country) && /^[A-Z]{2}$/.test(place.country) &&
    optional(place.region, (region) => string(region) && region.trim() !== "" && region.length <= 100) &&
    typeof place.lat === "number" && Math.abs(place.lat) <= 90 && typeof place.lon === "number" && Math.abs(place.lon) <= 180), "Invalid places");
  const sources = data.sources;
  check(isRecord(sources) && sources.version === 1 && isRecord(sources.accounts) && isRecord(sources.documents) &&
    isRecord(sources.observations) && isRecord(sources.balances) && isRecord(sources.aliases), "Invalid sources");
  const { accounts, documents, observations, balances, aliases } = sources;
  const exists = (record: Record<string, unknown>, key: unknown): key is string => string(key) && Object.hasOwn(record, key);
  for (const [id, account] of Object.entries(accounts))
    check(isRecord(account) && account.id === id && isSourceId(account.institution) && currency(account.currency) &&
      oneOf("current", "card", "wallet")(account.kind) && Array.isArray(account.identifiers) && account.identifiers.every(string), "Invalid account");
  for (const [id, doc] of Object.entries(documents))
    check(isRecord(doc) && doc.id === id && isFormat(doc.format) && string(doc.filename) && isDate(doc.generated) &&
      Array.isArray(doc.coverage) && doc.coverage.every((c) => isRecord(c) && exists(accounts, c.account) &&
        isDate(c.from) && isDate(c.to) && c.from <= c.to), "Invalid source document");
  for (const [key, o] of Object.entries(observations)) {
    const seen = isRecord(o) && o.seen;
    check(isRecord(o) && isTransactionKey(o.entry) && isFormat(o.format) && key === `${o.entry}|${o.format}` && exists(accounts, o.account) &&
      Number.isSafeInteger(o.amount) && oneOf("payment", "transfer", "exchange", "fee", "interest")(o.kind) && isRecord(o.dates) &&
      [o.dates.started, o.dates.booked, o.dates.value, o.dates.completed].some(string) &&
      Object.values(o.dates).every((date) => date === undefined || string(date) && isDate(date.slice(0, 10))) && string(o.description) &&
      Array.isArray(seen) && seen.length > 0 && seen.every((seen) => isRecord(seen) && exists(documents, seen.document) && string(seen.position)) &&
      optional(o.fieldSources, (fields) => isRecord(fields) && Object.values(fields).every((id) => seen.some((report) => report.document === id))) &&
      [o.merchant, o.counterparty, o.ids, o.extra].every((field) => optional(field, (record) => isRecord(record) && Object.values(record).every((value) => value === undefined || string(value)))) &&
      [o.details, o.related].every((field) => optional(field, (items) => Array.isArray(items) && items.every(string))) &&
      optional(o.balanceAfter, Number.isSafeInteger) && optional(o.fee, money) && optional(o.original, money), "Invalid source movement");
  }
  for (const [key, balance] of Object.entries(balances))
    check(exists(accounts, key.slice(0, -11)) && key.at(-11) === "|" && isDate(key.slice(-10)) &&
      isRecord(balance) && Number.isSafeInteger(balance.amount) && Array.isArray(balance.documents) && balance.documents.length > 0 &&
      balance.documents.every((id) => exists(documents, id)), "Invalid source balance");
  check(Object.entries(aliases).every(([from, to]) => isTransactionKey(from) && isTransactionKey(to)), "Invalid source alias");
  const { currencies, rates } = data;
  check(Array.isArray(currencies) && currencies.length > 0 && new Set(currencies).size === currencies.length &&
    currencies.every((code) => ecbCurrencies.includes(code)), "Invalid main currencies");
  check(isRecord(rates) && Object.values(rates).every((history) => isRecord(history) && isDate(history.from) && isRecord(history.values) &&
    Object.values(history.values).every((days) => Array.isArray(days) && days.every((rate) => typeof rate === "number" && rate > 0))), "Invalid exchange rates");
  for (const { currency } of Object.values(accounts as Ledger["sources"]["accounts"])) for (const main of currencies)
    check(main === currency || (rates as Ledger["rates"])[currency]?.values[main]?.length, `There are no exchange rates from ${currency} to ${main}.`);
  check(entries("transfers").every(([, pair]) => isRecord(pair) && isTransactionKey(pair.debitId) && isTransactionKey(pair.creditId) &&
    oneOf("confirmed", "rejected")(pair.decision)), "Invalid transfer");
  check(Array.isArray(data.transferRules) && data.transferRules.every(isTransferRule), "Invalid transfer rule");
  for (const [id, c] of entries("categories"))
    check(isRecord(c) && isDirection(c.direction) && /^(expense|income|custom):[a-z0-9-]{1,30}$/.test(id) && string(c.name) && c.name.trim() && c.name.length <= 60 &&
      isCategoryIcon(c.icon) && string(c.color) && /^#[a-f0-9]{6}$/.test(c.color) &&
      (c.direction === "expense" ? isSpendingGroup(c.spendingGroup) : c.spendingGroup === undefined), "Invalid category");
  const ledger = data as unknown as Ledger;
  check(permanentCategories.every((id) => id.startsWith(`${ledger.categories[id]?.direction}:`)), "A permanent category is missing");
  const valid = annotationValidator(ledger);
  for (const [id, payee] of entries("payees"))
    check(/^(person|business):[a-f0-9]{1,16}$/.test(id) && isNamed(payee) && optional(payee.location, (location) => !isPerson(id) && isBusinessLocation(location)) &&
      directions.every((direction) => optional(payee[direction], (label) => isRecord(label) && string(label.category) && valid(label as unknown as PayeeDefault, direction))), "Invalid person or business");
  for (const [key, a] of entries("annotations"))
    check(isTransactionKey(key) && isRecord(a) && optional(a.payee, (id) => id === "" || exists(ledger.payees, id)) &&
      (a.category === undefined ? Object.keys(a).join() === "payee" : string(a.category) && valid(a as unknown as PayeeDefault)) &&
      optional(a.holiday, (value) => typeof value === "boolean") && optional(a.tripId, (id) => exists(ledger.trips, id)) &&
      optional(a.month, (value) => a.cadence !== "once" && isDate(`${String(value)}-01`)) &&
      optional(a.description, (value) => string(value) && value.trim() !== "" && value.length <= transactionDescriptionLimit), "Invalid payment label");
  // Throws on an invalid transfer link or a payment in two linked transfers.
  internalTransactionIds(ledger);
  validateRepayments(ledger);
  return ledger;
}

/** The ledger with imported statement blobs merged in, and the transactions they add. */
export function previewImport(ledger: Ledger, blobs: Blob[]) {
  const next = { ...ledger, sources: addStatements(ledger.sources, blobs, editedKeys(ledger)) };
  return { ledger: next, newTransactions: allTransactions(next).filter(({ id }) => !transactionById(ledger, id)) };
}

/** Applies labels drafted during import review to their transactions; labels saved meanwhile win. */
export function applyImportDraft(ledger: Ledger, draft: Ledger["annotations"] = {}, trips: Ledger["trips"] = {}) {
  const added: [string, Annotation][] = [], usedTrips = { ...ledger.trips };
  for (const [key, annotation] of Object.entries(draft)) {
    if (!transactionById(ledger, key) || ledger.annotations[key]?.category !== undefined) continue;
    // Another device may have deleted the category or the trip.
    const { tripId, category = "", ...rest } = annotation, label = { ...ledger.annotations[key], ...rest, category: ledger.categories[category] ? category : "" };
    if (tripId && trips[tripId]) usedTrips[tripId] ??= trips[tripId];
    added.push([key, !tripId ? label : usedTrips[tripId] ? { ...label, tripId } : { ...label, holiday: true }]);
  }
  return {
    ledger: { ...ledger, trips: usedTrips, annotations: { ...ledger.annotations, ...Object.fromEntries(added) } },
    skipped: Object.keys(draft).length - added.length,
  };
}
