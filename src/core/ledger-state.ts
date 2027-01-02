import { isRecord, isSourceId, isTransactionKey, type Annotation, type Ledger, type PayeeDefault } from "./model";
import { isDashboardLayouts, isWidgetOptions } from "./dashboard";
import { isDate, transactionDate } from "./dates";
import { accountIndex, allTransactions, editedKeys, transactionById } from "./ledger";
import { addStatements, collisions, isFormat, removeLastImport, updates, type Blob, type RawAccount } from "./sources";
import { isBusinessLocation, isNamed, transactionLabel, validateRepayments } from "./people";
import { internalTransactionIds, isTransferRule } from "./transfers";
import { annotationValidator, assignedCategory, directions, isCategoryIcon, isDirection, isPerson, isSpendingGroup, permanentCategories, transactionDescriptionLimit } from "./categories";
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
  check(isRecord(sources) && isRecord(sources.documents) && isRecord(sources.aliases) && Array.isArray(sources.imports), "Invalid sources");
  const { documents, aliases, imports } = sources;
  const exists = (record: Record<string, unknown>, key: unknown): key is string => string(key) && Object.hasOwn(record, key);
  const checkDocument = (doc: unknown) => {
    check(isRecord(doc) && Array.isArray(doc.accounts) && doc.accounts.every((account) => isRecord(account) && string(account.id) && isSourceId(account.institution) &&
      currency(account.currency) && oneOf("current", "card", "wallet")(account.kind) && Array.isArray(account.identifiers) && account.identifiers.every(string)), "Invalid account");
    const listed = (id: unknown): boolean => (doc.accounts as RawAccount[]).some((account) => account.id === id);
    check( string(doc.id) && isFormat(doc.format) && string(doc.filename) && isDate(doc.generated) &&
      Array.isArray(doc.coverage) && doc.coverage.every((c) => isRecord(c) && listed(c.account) &&
        isDate(c.from) && isDate(c.to) && c.from <= c.to) && Array.isArray(doc.observations) && isRecord(doc.balances), "Invalid source document");
    for (const o of doc.observations)
      check(isRecord(o) && isTransactionKey(o.entry) && string(o.position) && listed(o.account) &&
        Number.isSafeInteger(o.amount) && oneOf("payment", "transfer", "exchange", "fee", "interest")(o.kind) && isRecord(o.dates) &&
        [o.dates.started, o.dates.booked, o.dates.value, o.dates.completed].some(string) &&
        Object.values(o.dates).every((date) => date === undefined || string(date) && isDate(date.slice(0, 10))) && string(o.description) &&
        [o.merchant, o.counterparty, o.ids, o.extra].every((field) => optional(field, (record) => isRecord(record) && Object.values(record).every((value) => value === undefined || string(value)))) &&
        [o.details, o.related].every((field) => optional(field, (items) => Array.isArray(items) && items.every(string))) &&
        optional(o.balanceAfter, Number.isSafeInteger) && optional(o.fee, money) && optional(o.original, money), "Invalid source movement");
    check(Object.entries(doc.balances).every(([key, amount]) => listed(key.slice(0, -11)) && key.at(-11) === "|" && isDate(key.slice(-10)) &&
      Number.isSafeInteger(amount)), "Invalid source balance");
  };
  for (const [id, doc] of Object.entries(documents)) {
    checkDocument(doc);
    check((doc as { id: string }).id === id, "Invalid source document");
  }
  for (const item of imports) {
    check(isRecord(item) && Array.isArray(item.added) && item.added.every(string) && Array.isArray(item.replaced), "Invalid source import");
    item.replaced.forEach(checkDocument);
  }
  check(Object.entries(aliases).every(([from, to]) => isTransactionKey(from) && isTransactionKey(to)), "Invalid source alias");
  const { currencies, rates } = data;
  check(Array.isArray(currencies) && currencies.length > 0 && new Set(currencies).size === currencies.length &&
    currencies.every((code) => ecbCurrencies.includes(code)), "Invalid main currencies");
  check(isRecord(rates) && Object.values(rates).every((history) => isRecord(history) && isDate(history.from) && isRecord(history.values) &&
    Object.values(history.values).every((days) => Array.isArray(days) && days.every((rate) => typeof rate === "number" && rate > 0))), "Invalid exchange rates");
  for (const { currency } of accountIndex(data as unknown as Ledger).values()) for (const main of currencies)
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

/**
 * What imported blobs add and change, to look at before they are saved. Of the known payments they update, `changed`
 * lists those whose category changes, or whose name or date a file contradicts, but no internal transfers.
 */
export function reviewImport(ledger: Ledger, blobs: Blob[]) {
  const preview = previewImport(ledger, blobs), next = preview.ledger, { sources } = next;
  const updated = updates(ledger.sources, sources), internal = internalTransactionIds(next);
  const shown = (of: Ledger, id: string) => {
    const transaction = transactionById(of, id)!;
    return { name: transactionLabel(of, transaction), date: transactionDate(transaction), category: assignedCategory(of, transaction)?.name ?? "Uncategorized" };
  };
  const changed = updated.filter(({ id }) => !internal.has(id)).map(({ id, sameFormats }) => {
    const was = shown(ledger, id), now = shown(next, id);
    return { id, values: (["name", "date", "category"] as const).filter((field) => was[field] !== now[field] && (sameFormats || field === "category"))
      .map((field) => ({ field, from: was[field], to: now[field] })) };
  }).filter(({ values }) => values.length);
  return { ...preview, updated: updated.length, changed, twins: collisions(sources).length - collisions(ledger.sources).length };
}

/** The ledger without its last import, which must still be the one that added the files in `shown`. Labels stay. */
export function undoImport(ledger: Ledger, shown?: string[]): Ledger {
  const last = ledger.sources.imports.at(-1);
  if (!last) throw new Error("There is no import to undo.");
  if (shown && shown.join() !== last.added.join()) throw new Error("Another device changed the imports. Try again.");
  try {
    return validateLedger({ ...ledger, sources: removeLastImport(ledger.sources) });
  } catch (cause) {
    throw new Error(`Undoing the last import would break edits on its payments: ${(cause as Error).message}`, { cause });
  }
}

/** Labels drafted during import review, and the trips made for them. */
export type ImportDraft = Partial<Pick<Ledger, "annotations" | "trips">>;
/** Applies drafted labels to their transactions; labels saved meanwhile win. */
export function applyImportDraft(ledger: Ledger, { annotations: draft = {}, trips = {} }: ImportDraft) {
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
