import { isRecord, type BusinessLocation, type Ledger, type Payee, type Repayment, type Transaction } from "./model";
import { businessFor, businessNamed, isPerson, paymentLabel, personByName, personFor, personNameKey, personNames, resolveAnnotation, startsPayeeText } from "./categories";
import { transactionValueIn } from "./fx";
import { fold, hash, newId, tidy } from "./identity";
import { getOrAdd, perTransaction } from "./memo";
import { allTransactions, isPayPalFunding, linksOf, transactionById } from "./ledger";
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
  const { description, payee } = ledger.annotations[transaction.id] ?? {};
  if (description) return description;
  // Names a matching person even where the payment does not count as theirs, such as a PayPal top-up.
  const known = ledger.payees[payee ?? personByName(ledger, transaction.counterparty ?? paymentLabel(transaction))] ?? ledger.payees[businessFor(ledger, transaction)];
  return known?.name ?? paymentLabel(transaction);
}

/** How a business's printed town is read when placing its payments. */
export const businessLocations: [BusinessLocation | "", string][] = [
  ["", "Where it was paid"],
  ["transit", "On the way: a toll or ticket"],
  ["office", "Head office printed: use the day's other payments"],
  ["remote", "No place: online or booked ahead"],
];
export const isBusinessLocation = (value: unknown): value is BusinessLocation => businessLocations.some(([id]) => id && id === value);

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
  const { payees } = ledger, id = existingId ?? newId("business", fold(name), payees);
  if (!name || name.length > 100 || aliases.some((alias) => alias.length > 100)) throw new Error("Enter a business name of up to 100 characters.");
  if ((existingId && !payees[id]) || businessNamed(ledger, name, id))
    throw new Error("Choose an existing business to edit, or enter a unique new name.");
  if (location && !isBusinessLocation(location)) throw new Error("Choose where this business's payments happen.");
  const { location: _, ...kept }: Partial<Payee> = payees[id] ?? {};
  const business = { ...kept, name, aliases: otherNames(name, aliases, kept.name, fold), ...(location ? { location: location as BusinessLocation } : {}) };
  return [{ ...ledger, payees: { ...payees, [id]: business } }, id];
}

/** Adds the name a payment prints to a business's other names, so later payments like it are recognized. */
export function rememberName(ledger: Ledger, id: string, transaction: Transaction, printed: string): Ledger {
  const { name, aliases, location } = ledger.payees[id];
  if (!startsPayeeText(transaction, printed)) throw new Error(`The name to recognize must be how “${paymentLabel(transaction)}” starts.`);
  const other = businessNamed(ledger, printed, id);
  if (other) throw new Error(`${ledger.payees[other].name} already goes by that name.`);
  return saveBusiness(ledger, name, [...aliases, tidy(printed)], id, location)[0];
}

/** Returns the business a name or other name refers to, adding a new business when none matches. */
export function ensureBusiness(ledger: Ledger, name: string): [Ledger, string] {
  const existing = businessNamed(ledger, name);
  return existing ? [ledger, existing] : saveBusiness(ledger, name);
}

/** Adds or edits a person, returning their ID. */
export function savePerson(ledger: Ledger, name: string, aliases: string[] = [], existingId?: string): [Ledger, string] {
  const { payees } = ledger, id = existingId ?? newId("person", personNameKey(name), payees);
  if (existingId && !payees[id]) throw new Error("Choose an existing person to edit, or enter a unique new name.");
  name = formatPersonName(name);
  if (!personNameKey(name) || name.length > 100 || aliases.some((alias) => alias.length > 100) ||
    [name, ...aliases].some((name) => ![undefined, id].includes(personNames(ledger).get(personNameKey(name)))))
    throw new Error("Enter unique names of up to 100 characters. Two people can't share one.");
  const person = { ...payees[id], name, aliases: otherNames(name, aliases, payees[id]?.name, personNameKey) };
  return [{ ...ledger, payees: { ...payees, [id]: person } }, id];
}
/** Returns the person a name or alias refers to, adding a new person when none matches. */
export function ensurePerson(ledger: Ledger, name: string): [Ledger, string] {
  const existing = personByName(ledger, name);
  if (existing) return [ledger, existing];
  if (!personNameKey(name)) throw new Error("Enter the new person's name.");
  return savePerson(ledger, name);
}
/** Adds the people that statements name in full. */
export function identifyPeople(ledger: Ledger): Ledger {
  let next = ledger;
  for (const transaction of allTransactions(ledger)) {
    const name = transaction.counterparty;
    if (transaction.counterpartyType !== "person" || !name || personNameKey(name).split(" ").length < 2) continue;
    if (/\b(srl|spa|ltd|gmbh|limited|inc|paypal|store|shop)\b/i.test(name)) continue;
    if (personNames(next).has(personNameKey(name))) continue;
    [next] = savePerson(next, name);
  }
  return next;
}

/** Links a receipt to the purchase or trip it pays back. A repayment stores its person, so later name changes don't move it. */
export function addRepayment(ledger: Ledger, link: Repayment): Ledger {
  const { type, receipt, expense, trip } = link;
  if (linksOf(ledger, receipt).some((other) => other.expense === expense && other.trip === trip)) throw new Error("These payments are already linked. Unlink them first to change the amount.");
  // A link moved here from a deleted trip can have this ID.
  const id = hash(`${receipt}:${expense ?? trip}`);
  const paid = type === "repayment" ? setPayee(ledger, receipt, personFor(ledger, transactionById(ledger, receipt)!)) : ledger;
  const next = { ...paid, repayments: { ...ledger.repayments, [Object.hasOwn(ledger.repayments, id) ? hash(crypto.randomUUID()) : id]: link } };
  validateRepayments(next);
  return next;
}
export function removeRepayment(ledger: Ledger, id: string): Ledger {
  const { [id]: removed, ...repayments } = ledger.repayments;
  if (!removed) throw new Error("That link no longer exists.");
  return { ...ledger, repayments };
}
/** What an incoming payment has left to link: its amount without its repayments and refunds. */
export const unlinkedAmount = (ledger: Ledger, { id, amount }: Transaction) => linksOf(ledger, id).reduce((left, link) => left - link.amount, amount.minor);

/** Sets a payment's person or business, or neither with "". */
export function setPayee(ledger: Ledger, key: string, payee: string): Ledger {
  if (!isPerson(payee) && linksOf(ledger, key).some(({ type, receipt }) => type === "repayment" && receipt === key))
    throw new Error("Unlink the repayment before removing its person.");
  return { ...ledger, annotations: { ...ledger.annotations, [key]: { ...ledger.annotations[key], payee } } };
}

/** Who paid back each purchase and how much, in its currency; "" stands for refunds. */
export function expenseContributions(ledger: Ledger) {
  const contributions = new Map<string, Map<string, number>>();
  for (const { type, receipt, expense, settled } of Object.values(ledger.repayments)) {
    if (!expense) continue;
    const person = type === "repayment" ? ledger.annotations[receipt].payee! : "";
    const paid = getOrAdd(contributions, expense, () => new Map());
    paid.set(person, (paid.get(person) ?? 0) + settled);
  }
  return contributions;
}

/** Each named trip's outgoing payments, without transfers between your own accounts. */
export function tripExpenses(ledger: Ledger) {
  const trips = new Map<string, Transaction[]>();
  const internal = internalTransactionIds(ledger);
  for (const transaction of allTransactions(ledger)) {
    if (transaction.amount.minor >= 0 || internal.has(transaction.id)) continue;
    const trip = resolveAnnotation(ledger, transaction).annotation?.tripId;
    if (trip) getOrAdd(trips, trip, () => []).push(transaction);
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
  for (const { receipt, expense, trip, amount, settled } of Object.values(ledger.repayments)) {
    if (expense) {
      add(repaid, expense, settled);
      add(receipts, receipt, amount);
    } else if (trip) pooled.push({ receipt, trip, amount });
  }
  // A trip repayment shares what its purchases still cost after their own repayments, and counts only up to that.
  let trips: ReturnType<typeof tripExpenses> | undefined;
  for (const { receipt, trip, amount } of pooled) {
    const incoming = transactionById(ledger, receipt)!;
    const owed = ((trips ??= tripExpenses(ledger)).get(trip) ?? []).map((transaction) =>
      ({ transaction, minor: Math.max(0, -transaction.amount.minor - (repaid.get(transaction.id) ?? 0)) }));
    const total = owed.reduce((sum, { transaction, minor }) => sum + transactionValueIn(ledger, transaction, incoming.amount.currency, minor), 0);
    if (!total) continue;
    for (const { transaction, minor } of owed) add(repaid, transaction.id, Math.round(minor * Math.min(1, amount / total)));
    add(receipts, receipt, Math.min(amount, total));
  }
  return { repaid, receipts };
}

export function personTotals(ledger: Ledger, currency: string, transactions: Transaction[], internal: Set<string>) {
  const totals = new Map<string, { paid: number; received: number; transactionIds: string[] }>();
  for (const transaction of transactions) {
    if (internal.has(transaction.id)) continue;
    const person = personFor(ledger, transaction);
    if (!person) continue;
    const direction = transaction.amount.minor < 0 ? "paid" : "received";
    const sum = getOrAdd(totals, person, () => ({ paid: 0, received: 0, transactionIds: [] }));
    sum[direction] += transactionValueIn(ledger, transaction, currency);
    sum.transactionIds.push(transaction.id);
  }
  return totals;
}

export function isCommercialRefund(ledger: Ledger, transaction: Transaction) {
  return resolveAnnotation(ledger, transaction).annotation?.category === "income:commercial-refund";
}

export function validateRepayments(ledger: Ledger) {
  const internal = internalTransactionIds(ledger);
  const positive = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0;
  const received = new Map<string, number>(), returned = new Map<string, number>();
  const add = (totals: Map<string, number>, id: string, minor: number) => {
    totals.set(id, (totals.get(id) ?? 0) + minor);
    return totals.get(id)!;
  };
  for (const [id, link] of Object.entries(ledger.repayments)) {
    if (!/^[a-f0-9]{1,16}$/.test(id) || !isRecord(link) || link.type !== "repayment" && link.type !== "refund" ||
      (link.trip === undefined) === (link.expense === undefined) || !positive(link.amount) || !positive(link.settled)) throw new Error("Invalid repayment.");
    const { type, amount, settled } = link;
    const receipt = transactionById(ledger, link.receipt);
    if (!receipt || internal.has(receipt.id)) throw new Error("Repayments must reference existing external transactions. Remove their links first.");
    if (receipt.amount.minor <= 0) throw new Error("Only incoming payments can repay an expense.");
    if (type === "repayment" && !isPerson(ledger.annotations[receipt.id]?.payee ?? "")) throw new Error("A repayment needs a person on its incoming payment. Choose one, or unlink the repayment.");
    if (add(received, receipt.id, amount) > receipt.amount.minor) throw new Error("Allocated repayments exceed the incoming payment.");
    if (link.trip !== undefined) {
      if (!Object.hasOwn(ledger.trips, link.trip)) throw new Error("Repayment must reference an existing trip.");
      if (type !== "repayment" || amount !== settled) throw new Error("Invalid trip repayment.");
      continue;
    }
    const expense = transactionById(ledger, link.expense!);
    if (!expense || expense.amount.minor >= 0 || internal.has(expense.id)) throw new Error("Choose an existing external outgoing payment.");
    if (expense.amount.currency === receipt.amount.currency && amount !== settled) throw new Error("Same-currency repayment amounts must agree.");
    if (add(returned, expense.id, settled) > -expense.amount.minor) throw new Error("Repayments exceed the purchase amount.");
  }
}
