import { isRecord, isTransactionKey, type Business, type BusinessLocation, type Ledger, type Repayment, type Transaction, type TransactionConnection } from "./model";
import { businessFor, businessNamed, paymentLabel, personByName, personFor, personNameKey, personNames, resolveAnnotation, startsPayeeText } from "./categories";
import { reportingCurrencies, transactionValueIn } from "./fx";
import { fold, hash, tidy } from "./identity";
import { derived, getOrAdd, perTransaction } from "./memo";
import { sumKnown } from "./money";
import { allTransactions, isPayPalFunding, transactionById } from "./ledger";
import { internalTransactionIds } from "./transfers";

export function formatPersonName(name: string): string {
  return tidy(name).replace(/\p{L}[\p{L}\p{M}]*/gu, (word) =>
    word === word.toUpperCase() || word === word.toLowerCase()
      ? word[0].toUpperCase() + word.slice(1).toLowerCase()
      : word);
}

export const transactionLabel = (ledger: Ledger, transaction: Transaction): string =>
  perTransaction(ledger, "label", transaction, () => labelFor(ledger, transaction));
function labelFor(ledger: Ledger, transaction: Transaction): string {
  if (isPayPalFunding(transaction)) return transaction.description === "Versamento generico con carta" ? "PayPal card funding" : "PayPal bank funding";
  const description = ledger.annotations?.transactions[transaction.id]?.description;
  if (description) return description;
  // Names a matching person even where the payment does not count as theirs, such as a PayPal top-up.
  const person = ledger.connections?.transactions[transaction.id]?.personId ?? personByName(ledger, transaction.counterparty ?? paymentLabel(transaction));
  return ledger.connections?.people[person]?.name ?? ledger.connections?.businesses?.[businessFor(ledger, transaction)]?.name ?? paymentLabel(transaction);
}

/** How a business's printed town is read when placing its payments. */
export const businessLocations: [BusinessLocation | "", string][] = [
  ["", "Where it was paid"],
  ["transit", "On the way: a toll or ticket"],
  ["office", "Head office printed: use the day's other payments"],
  ["remote", "No place: online or booked ahead"],
];
const isBusinessLocation = (value: unknown): value is BusinessLocation => businessLocations.some(([id]) => id && id === value);

/** A new ID from the name, or a random one when a renamed entry already holds that name's ID. */
export const newId = (prefix: string, key: string, taken: Record<string, unknown>) =>
  `${prefix}:${hash(Object.hasOwn(taken, `${prefix}:${hash(key)}`) ? crypto.randomUUID() : key)}`;

/** The other names to keep: trimmed, without repeats or the name itself, and with the previous name once it changes. */
export function otherNames(name: string, aliases: string[], previous: string | undefined, key: (value: string) => string) {
  const names = [...aliases, previous ?? ""].map((alias) => alias.trim()).filter((alias) => alias && key(alias) !== key(name));
  return names.filter((alias, index) => names.findIndex((other) => key(other) === key(alias)) === index);
}

const isName = (value: unknown) => typeof value === "string" && value.trim() !== "" && value.length <= 100;
export const isNamed = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) && isName(value.name) && Array.isArray(value.aliases) && value.aliases.every(isName);

/** Adds or edits a business, returning its ID; its names are matched as whole words at the start of payee text. */
export function saveBusiness(ledger: Ledger, name: string, aliases: string[] = [], existingId?: string, location = ""): [Ledger, string] {
  name = tidy(name);
  const connections = ledger.connections ?? { people: {}, transactions: {} };
  const businesses = connections.businesses ?? {};
  const id = existingId ?? newId("business", fold(name), businesses);
  if (!name || name.length > 100 || aliases.some((alias) => alias.length > 100)) throw new Error("Enter a business name of up to 100 characters.");
  if ((existingId && !businesses[id]) || businessNamed(ledger, name, id))
    throw new Error("Choose an existing business to edit, or enter a unique new name.");
  if (location && !isBusinessLocation(location)) throw new Error("Choose where this business's payments happen.");
  const { location: _, ...kept }: Partial<Business> = businesses[id] ?? {};
  const business = { ...kept, name, aliases: otherNames(name, aliases, kept.name, fold), ...(location ? { location: location as BusinessLocation } : {}) };
  return [{ ...ledger, connections: { ...connections, businesses: { ...businesses, [id]: business } } }, id];
}

/** Adds the name a payment prints to a business's other names, so later payments like it are recognized. */
export function rememberName(ledger: Ledger, id: string, transaction: Transaction, printed: string): Ledger {
  const { name, aliases, location } = ledger.connections!.businesses![id];
  if (!startsPayeeText(transaction, printed)) throw new Error(`The name to recognize must be how “${paymentLabel(transaction)}” starts.`);
  const other = businessNamed(ledger, printed, id);
  if (other) throw new Error(`${ledger.connections!.businesses![other].name} already goes by that name.`);
  return saveBusiness(ledger, name, [...aliases, tidy(printed)], id, location)[0];
}

/** Returns the business a name or other name refers to, adding a new business when none matches. */
export function ensureBusiness(ledger: Ledger, name: string): [Ledger, string] {
  const existing = businessNamed(ledger, name);
  return existing ? [ledger, existing] : saveBusiness(ledger, name);
}

/** Adds or edits a person, returning their ID. */
export function savePerson(ledger: Ledger, name: string, aliases: string[] = [], existingId?: string): [Ledger, string] {
  const connections = ledger.connections ?? { people: {}, transactions: {} };
  const id = existingId ?? newId("person", personNameKey(name), connections.people);
  if (existingId && !connections.people[id]) throw new Error("Choose an existing person to edit, or enter a unique new name.");
  name = formatPersonName(name);
  if (!personNameKey(name) || name.length > 100 || aliases.some((alias) => alias.length > 100) || ![undefined, id].includes(personNames(ledger).get(personNameKey(name))))
    throw new Error("Enter a unique person name of up to 100 characters.");
  const person = { name, aliases: otherNames(name, aliases, connections.people[id]?.name, personNameKey) };
  return [{ ...ledger, connections: { ...connections, people: { ...connections.people, [id]: person } } }, id];
}
/** Returns the person a name or alias refers to, adding a new person when none matches. */
export function ensurePerson(ledger: Ledger, name: string): [Ledger, string] {
  const existing = personByName(ledger, name);
  if (existing) return [ledger, existing];
  if (!personNameKey(name)) throw new Error("Enter the new person's name.");
  return savePerson(ledger, name);
}
export function identifyPeople(ledger: Ledger): Ledger {
  let next = ledger;
  for (const transaction of allTransactions(ledger)) {
    const name = transaction.counterparty;
    if (transaction.counterpartyType !== "person" || !name || personNameKey(name).split(" ").length < 2) continue;
    if (/\b(srl|spa|ltd|gmbh|limited|inc|paypal|store|shop)\b/i.test(name)) continue;
    if (personNames(next).has(personNameKey(name))) continue;
    [next] = savePerson(next, name);
  }
  const internal = internalTransactionIds(next);
  const connections = next.connections;
  if (!connections) return next;
  const transactions = { ...connections.transactions };
  for (const transaction of allTransactions(ledger)) {
    const { id } = transaction;
    if (transactions[id]?.personId !== undefined || internal.has(id)) continue;
    const personId = personFor(next, transaction);
    if (personId) transactions[id] = { ...transactions[id], personId };
  }
  return { ...next, connections: { ...connections, transactions } };
}
export function updateConnection(ledger: Ledger, key: string, change: (current: TransactionConnection) => TransactionConnection): Ledger {
  if (!transactionById(ledger, key)) throw new Error("Transaction no longer exists.");
  const connections = ledger.connections ?? { people: {}, transactions: {} };
  const next = { ...ledger, connections: { ...connections, transactions: { ...connections.transactions, [key]: change(structuredClone(connections.transactions[key] ?? {})) } } };
  validateConnections(next);
  return next;
}
/** What an incoming payment has left to link: its amount without its repayments and refunds. */
export const unlinkedAmount = (ledger: Ledger, { id, amount }: Transaction) =>
  (ledger.connections?.transactions[id]?.repayments ?? []).reduce((left, repayment) => left - repayment.amount, amount.minor);
/** Removes one of a receipt's repayment or refund links. */
export const removeRepayment = (ledger: Ledger, receipt: string, link: string) => updateConnection(ledger, receipt, (detail) =>
  ({ ...detail, repayments: (detail.repayments ?? []).filter(({ id }) => id !== link) }));
/** Sets a payment's person or business, or neither with ""; choosing one clears the other. A repayment follows its person. */
export const setPayee = (ledger: Ledger, key: string, payee: string) => updateConnection(ledger, key, ({ repayments, ...detail }) => {
  const isPerson = payee.startsWith("person:");
  if (!isPerson && repayments?.some(({ person }) => person)) throw new Error("Unlink the repayment before removing its person.");
  return {
    ...detail, personId: isPerson ? payee : "", businessId: isPerson ? "" : payee,
    ...(repayments && { repayments: repayments.map((repayment) => repayment.person ? { ...repayment, person: payee } : repayment) }),
  };
});
export function expenseContributions(ledger: Ledger) {
  const contributions = new Map<string, Map<string, number>>();
  for (const { repayments } of Object.values(ledger.connections?.transactions ?? {})) {
    for (const { expense, person = "", settled } of repayments ?? []) {
      if (!expense) continue;
      const paid = getOrAdd(contributions, expense, () => new Map());
      paid.set(person, (paid.get(person) ?? 0) + settled);
    }
  }
  return contributions;
}

/** The repayments and refunds linked to each purchase or trip, by its ID, with the receipt each is part of. */
export const linkedReceipts = (ledger: Ledger) => derived(ledger, "linked receipts", () => {
  const receipts = new Map<string, { receipt: string; repayment: Repayment }[]>();
  for (const [receipt, { repayments }] of Object.entries(ledger.connections?.transactions ?? {}))
    for (const repayment of repayments ?? []) getOrAdd(receipts, (repayment.expense ?? repayment.trip)!, () => []).push({ receipt, repayment });
  return receipts;
});

/** Each named trip's outgoing payments, without transfers between your own accounts. */
export function tripExpenses(ledger: Ledger) {
  const trips = new Map<string, Transaction[]>();
  const internal = internalTransactionIds(ledger);
  for (const transaction of allTransactions(ledger)) {
    if (transaction.amount.minor >= 0 || internal.has(transaction.id)) continue;
    const trip = resolveAnnotation(ledger, transaction).annotation?.tripId;
    if (trip && ledger.trips?.[trip]) getOrAdd(trips, trip, () => []).push(transaction);
  }
  return trips;
}

/**
 * Linked repayments and refunds: what each purchase got back, in its own currency, and the linked portion of each receipt.
 * A repayment linked to a trip pays back the same share of each of the trip's purchases.
 */
export function repaidPurchases(ledger: Ledger) {
  const repaid = new Map<string, number>();
  const receipts = new Map<string, number>();
  const add = (totals: Map<string, number>, id: string, minor: number) => totals.set(id, (totals.get(id) ?? 0) + minor);
  const pooled: { receipt: string; trip: string; amount: number }[] = [];
  for (const [receipt, { repayments }] of Object.entries(ledger.connections?.transactions ?? {}))
    for (const { expense, trip, amount, settled } of repayments ?? []) {
      if (expense) {
        add(repaid, expense, settled);
        add(receipts, receipt, amount);
      } else if (trip) pooled.push({ receipt, trip, amount });
    }
  // A trip repayment shares what its purchases still cost after their own repayments, and counts only up to that.
  let trips: ReturnType<typeof tripExpenses> | undefined;
  for (const { receipt, trip, amount } of pooled) {
    const incoming = transactionById(ledger, receipt);
    if (!incoming) continue;
    const owed = ((trips ??= tripExpenses(ledger)).get(trip) ?? []).map((transaction) =>
      ({ transaction, minor: Math.max(0, -transaction.amount.minor - (repaid.get(transaction.id) ?? 0)) }));
    // Compared in the first currency that has a rate for all of them; rates are only loaded into the reporting currencies.
    for (const currency of [incoming.amount.currency, ...reportingCurrencies]) {
      const back = transactionValueIn(incoming, currency, ledger.quotes, amount);
      const total = owed.reduce((sum, { transaction, minor }) => sum + (transactionValueIn(transaction, currency, ledger.quotes, minor) ?? NaN), 0);
      if (back === undefined || !(total > 0)) continue;
      const share = Math.min(1, back / total);
      for (const { transaction, minor } of owed) add(repaid, transaction.id, Math.round(minor * share));
      add(receipts, receipt, Math.round(amount * Math.min(1, total / back)));
      break;
    }
  }
  return { repaid, receipts };
}

export function personTotals(ledger: Ledger, currency: string, transactions: Transaction[], internal: Set<string>) {
  const totals = new Map<string, { paid: number | undefined; received: number | undefined; transactionIds: string[] }>();
  for (const transaction of transactions) {
    if (internal.has(transaction.id)) continue;
    const person = personFor(ledger, transaction);
    if (!person) continue;
    const direction = transaction.amount.minor < 0 ? "paid" : "received";
    const amount = transactionValueIn(transaction, currency, ledger.quotes);
    const sum = getOrAdd(totals, person, () => ({ paid: 0, received: 0, transactionIds: [] }));
    sum[direction] = sumKnown([sum[direction], amount]);
    sum.transactionIds.push(transaction.id);
  }
  return totals;
}

export function isCommercialRefund(ledger: Ledger, transaction: Transaction) {
  return resolveAnnotation(ledger, transaction).annotation?.category === "income:commercial-refund";
}

export function validateConnections(ledger: Ledger) {
  const connections = ledger.connections;
  if (connections === undefined) return;
  const optionalId = (id: unknown, records: object) => id === undefined || id === "" || typeof id === "string" && Object.hasOwn(records, id);
  const positive = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
  if (!isRecord(connections) || !isRecord(connections.people) || !isRecord(connections.transactions)) throw new Error("Invalid people or connections.");
  const businesses = connections.businesses ?? {};
  if (!isRecord(businesses) || Object.entries(businesses).some(([id, business]) => !/^business:[a-f0-9]{1,16}$/.test(id) || !isNamed(business) ||
    (business.location !== undefined && !isBusinessLocation(business.location)))) throw new Error("Invalid business.");
  if (Object.entries(connections.people).some(([id, person]) => !/^person:[a-f0-9]{1,16}$/.test(id) || !isNamed(person))) throw new Error("Invalid person.");
  const internal = internalTransactionIds(ledger);
  const totals = new Map<string, number>();
  for (const [key, detail] of Object.entries(connections.transactions)) {
    if (!isTransactionKey(key) || !isRecord(detail) || !optionalId(detail.personId, connections.people)) throw new Error("Invalid transaction person.");
    if (!optionalId(detail.businessId, businesses)) throw new Error("Invalid transaction business.");
    if (detail.repayments !== undefined && !Array.isArray(detail.repayments)) throw new Error("Invalid repayment allocations.");
    if (!detail.repayments?.length) continue;
    const transaction = transactionById(ledger, key);
    if (!transaction || internal.has(transaction.id)) throw new Error("Repayments must reference existing external transactions. Remove their links first.");
    if (transaction.amount.minor <= 0) throw new Error("Only incoming payments can repay an expense.");
    let allocated = 0;
    const ids = new Set<string>();
    for (const repayment of detail.repayments) {
      if (!isRecord(repayment) || typeof repayment.id !== "string" || !/^[a-f0-9]{1,16}$/.test(repayment.id) || ids.has(repayment.id) ||
        (repayment.trip === undefined) === (repayment.expense === undefined) ||
        !positive(repayment.amount) || !positive(repayment.settled)) throw new Error("Invalid repayment allocation.");
      ids.add(repayment.id);
      if (repayment.person !== undefined && (typeof repayment.person !== "string" || !Object.hasOwn(connections.people, repayment.person))) {
        throw new Error("Repayment must reference an existing person.");
      }
      if (repayment.trip !== undefined) {
        if (typeof repayment.trip !== "string" || !Object.hasOwn(ledger.trips ?? {}, repayment.trip)) throw new Error("Repayment must reference an existing trip.");
        if (repayment.person === undefined || repayment.amount !== repayment.settled) throw new Error("Invalid trip repayment.");
        allocated += repayment.amount;
        continue;
      }
      if (typeof repayment.expense !== "string") throw new Error("Invalid repayment allocation.");
      const expense = transactionById(ledger, repayment.expense);
      if (!expense || expense.amount.minor >= 0 || internal.has(expense.id)) throw new Error("Choose an existing external outgoing payment.");
      if (expense.amount.currency === transaction.amount.currency && repayment.amount !== repayment.settled) throw new Error("Same-currency repayment amounts must agree.");
      allocated += repayment.amount;
      const total = (totals.get(repayment.expense) ?? 0) + repayment.settled;
      if (!Number.isSafeInteger(total) || total > -expense.amount.minor) throw new Error("Repayments exceed the purchase amount.");
      totals.set(repayment.expense, total);
    }
    if (!Number.isSafeInteger(allocated) || allocated > transaction.amount.minor) throw new Error("Allocated repayments exceed the incoming payment.");
  }
}
