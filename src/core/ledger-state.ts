import { isRecord, isSourceId, isTransactionKey, type Ledger } from "./model";
import { isDashboardLayouts, isWidgetOptions } from "./dashboard";
import { isDate } from "./dates";
import { allTransactions, editedKeys, transactionById } from "./ledger";
import { addStatements, isFormat, type Blob } from "./sources";
import { isNamed, validateConnections } from "./people";
import { internalTransactionIds, isTransferRule } from "./transfers";
import { annotationValidator, isCategoryId, isCategoryIcon, isDirection, isSpendingGroup, mergeAnnotations, transactionDescriptionLimit } from "./categories";
import { ecbCurrencies } from "./fx";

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
    isRecord(data.transferDecisions) && optional(data.dashboard, isDashboardLayouts) && optional(data.dashboardOptions, isWidgetOptions), "Invalid ledger schema");
  check(optional(data.trips, (trips) => isRecord(trips) && Object.entries(trips).every(([id, name]) =>
    /^trip:[a-f0-9]{1,16}$/.test(id) && string(name) && name.trim() !== "" && name.length <= 100)), "Invalid trips");
  check(optional(data.places, (places) => isRecord(places) && Object.entries(places).every(([id, place]) =>
    /^place:[a-f0-9]{1,16}$/.test(id) && isNamed(place) && string(place.country) && /^[A-Z]{2}$/.test(place.country) &&
    optional(place.region, (region) => string(region) && region.trim() !== "" && region.length <= 100) &&
    typeof place.lat === "number" && Math.abs(place.lat) <= 90 && typeof place.lon === "number" && Math.abs(place.lon) <= 180)), "Invalid places");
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
  check(Object.values(data.transferDecisions).every(oneOf("confirmed", "rejected")), "Invalid transfer decision");
  check(optional(data.transferLinks, (links) => isRecord(links) && Object.entries(links).every(([debit, credit]) =>
    isTransactionKey(debit) && isTransactionKey(credit))), "Invalid transfer link");
  check(optional(data.transferRules, (rules) => Array.isArray(rules) && rules.every(isTransferRule)), "Invalid transfer rule");
  const ledger = data as unknown as Ledger;
  const annotations = data.annotations;
  if (annotations !== undefined) {
    check(isRecord(annotations) && isRecord(annotations.categories) && isRecord(annotations.transactions) &&
      isRecord(annotations.rules), "Invalid annotations");
    for (const [id, c] of Object.entries(annotations.categories))
      check(isRecord(c) && isDirection(c.direction) && string(c.name) && c.name.trim() && c.name.length <= 60 &&
        optional(c.spendingGroup, (group) => c.direction === "expense" && isSpendingGroup(group)) &&
        isCategoryId(id, c.direction) && optional(c.icon, isCategoryIcon) &&
        optional(c.deleted, (value) => typeof value === "boolean"), "Invalid category");
    const valid = annotationValidator(ledger);
    for (const entries of [annotations.transactions, annotations.rules])
      for (const [key, a] of Object.entries(entries))
        check(isTransactionKey(key) && isRecord(a) && string(a.category) && valid({ category: a.category, cadence: a.cadence }) &&
          optional(a.holiday, (value) => typeof value === "boolean") &&
          optional(a.tripId, (value) => entries === annotations.transactions && string(value) && Object.hasOwn(ledger.trips ?? {}, value)) &&
          optional(a.month, (value) => entries === annotations.transactions && a.cadence !== "once" && isDate(`${String(value)}-01`)) &&
          optional(a.description, (value) => entries === annotations.transactions && string(value) && value.trim() !== "" &&
            value.length <= transactionDescriptionLimit), "Invalid transaction annotation");
  }
  // Throws on an invalid transfer link or a transaction confirmed in two pairs.
  internalTransactionIds(ledger);
  validateConnections(ledger);
  return ledger;
}

/** The ledger with imported statement blobs merged in, and the transactions they add. */
export function previewImport(ledger: Ledger, blobs: Blob[]) {
  const next = { ...ledger, sources: addStatements(ledger.sources, blobs, editedKeys(ledger)) };
  return { ledger: next, newTransactions: allTransactions(next).filter(({ id }) => !transactionById(ledger, id)) };
}

/** Applies labels drafted during import review to their transactions; labels saved meanwhile win. */
export function applyImportDraft(ledger: Ledger, draft?: Ledger["annotations"], trips?: Ledger["trips"]) {
  if (!draft) return { ledger, skipped: 0 };
  const transactions: NonNullable<Ledger["annotations"]>["transactions"] = {};
  const usedTrips = { ...ledger.trips };
  const annotations = mergeAnnotations(ledger.annotations);
  for (const [key, annotation] of Object.entries(draft.transactions)) {
    if (!transactionById(ledger, key) || ledger.annotations?.transactions[key]) continue;
    const { tripId, ...label } = annotation;
    if (tripId && trips?.[tripId]) usedTrips[tripId] ??= trips[tripId];
    transactions[key] = !tripId || usedTrips[tripId] ? annotation : { ...label, holiday: true };
  }
  return {
    ledger: {
      ...ledger,
      trips: Object.keys(usedTrips).length ? usedTrips : ledger.trips,
      annotations: mergeAnnotations({ ...annotations, transactions: { ...annotations.transactions, ...transactions } }),
    },
    skipped: Object.keys(draft.transactions).length - Object.keys(transactions).length,
  };
}
