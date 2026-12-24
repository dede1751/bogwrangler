import type { Ledger, Transaction } from "./model";
import { categoryIndex, mergeAnnotations, payeeFor, personFor, resolveAnnotation } from "./categories";
import { dayNumber, daysBetween, transactionDate } from "./dates";
import { fetchQuotes, mergeQuotes, transactionValueIn } from "./fx";
import { fold, hash } from "./identity";
import { allTransactions, transactionById } from "./ledger";
import { getOrAdd } from "./memo";
import { expenseContributions, isCommercialRefund, tripExpenses, unlinkedAmount, updateConnection } from "./people";
import { internalTransactionIds, linkTransfer, transferAmountsMatch } from "./transfers";

export type LinkType = "transfer" | "repayment" | "refund";
export const linkTypes: LinkType[] = ["transfer", "repayment", "refund"];
export const isLinkType = (value: string): value is LinkType => linkTypes.includes(value as LinkType);

export interface LinkMatch {
  transaction: Transaction;
  score: number;
  reasons: string[];
}

const day = (transaction: Transaction) => dayNumber(transactionDate(transaction));
const payee = (transaction: Transaction) => fold(transaction.counterparty ?? "").replace(/[^a-z0-9]/g, "");

/**
 * The type a new link most likely has. A receipt's category or person tells; a purchase is most often paid back,
 * unless it already has a repayment or a matching transfer leg. A receipt with links goes on with their type.
 */
export function suggestedLinkType(ledger: Ledger, transaction: Transaction): LinkType {
  const [link] = ledger.connections?.transactions[transaction.id]?.repayments ?? [];
  if (link) return link.person ? "repayment" : "refund";
  if (transaction.amount.minor > 0) return isCommercialRefund(ledger, transaction) ? "refund" : personFor(ledger, transaction) ? "repayment" : "transfer";
  if (expenseContributions(ledger).has(transaction.id)) return "repayment";
  return linkMatches(ledger, transaction.id, "transfer").length ? "transfer" : "repayment";
}

/** What the ledger's repayments say about sharing: how often each payee's purchases are paid back, and by whom. */
function sharing(ledger: Ledger) {
  const repaid = new Map<string, Set<string>>(); // payee → people who paid back one of its purchases
  const counts = new Map<string, [number, number]>(); // payee → [purchases paid back, purchases]
  const contributions = expenseContributions(ledger);
  for (const transaction of allTransactions(ledger)) {
    if (transaction.amount.minor >= 0) continue;
    const key = payeeFor(ledger, transaction);
    if (!key) continue;
    const people = contributions.get(transaction.id);
    const count = counts.get(key) ?? [0, 0];
    counts.set(key, [count[0] + (people ? 1 : 0), count[1] + 1]);
    for (const person of people?.keys() ?? []) if (person) getOrAdd(repaid, key, () => new Set()).add(person);
  }
  // Smoothed, so one shared purchase at a new place says little.
  const rate = (key: string) => { const [shared, all] = counts.get(key) ?? [0, 0]; return shared / (all + 2); };
  return { contributions, rate, repaidBy: (key: string, person: string) => repaid.get(key)?.has(person) ?? false };
}

/** Whether a receipt has money left for a repayment or refund link; all its links are of one type. */
const canLink = (ledger: Ledger, receipt: Transaction, type: "repayment" | "refund") => unlinkedAmount(ledger, receipt) > 0 &&
  (ledger.connections?.transactions[receipt.id]?.repayments ?? []).every(({ person }) => Boolean(person) === (type === "repayment"));

/**
 * Payments in the opposite direction that could form a link, best first. A repayment is usually a share of a purchase
 * made the same day or a few days before, often one others shared too or at a place shared before; a refund comes
 * from the same payee. Transfers look a week either way; repayments and refunds follow their purchase by up to four
 * months, or come a week early. One receipt can also pay back several purchases, such as an employer's expenses, so
 * purchases smaller than it are listed too, but rank low until one from the same payee is linked. With `allDates`,
 * every opposite payment is a candidate.
 */
export function linkMatches(ledger: Ledger, key: string, type: LinkType, allDates = false): LinkMatch[] {
  const self = transactionById(ledger, key);
  if (!self || !self.amount.minor) return [];
  const outgoing = self.amount.minor < 0;
  const connections = ledger.connections?.transactions ?? {};
  const shared = sharing(ledger);
  const linked = (key: string) => shared.contributions.has(key) || connections[key]?.repayments?.length;
  if (type === "transfer" && linked(key)) return [];
  const internal = internalTransactionIds(ledger);
  const matches: LinkMatch[] = [];
  for (const transaction of allTransactions(ledger)) {
    const other = transaction.id;
    if (other === key || internal.has(other) || Math.sign(transaction.amount.minor) !== -Math.sign(self.amount.minor)) continue;
    const [receipt, expense] = outgoing ? [transaction, self] : [self, transaction];
    // Days from the purchase to the money coming back, or between transfer legs.
    const gap = day(receipt) - day(expense);
    if (!allDates && (type === "transfer" ? Math.abs(gap) > 7 : gap < -7 || gap > 120)) continue;
    if (type === "transfer" && (linked(other) || !transferAmountsMatch(self, transaction))) continue;
    // A receipt linked in full cannot pay back another purchase, and a repayment needs its person.
    if (type !== "transfer" && (!canLink(ledger, receipt, type) ||
      type === "repayment" && (!personFor(ledger, receipt) || outgoing && isCommercialRefund(ledger, receipt)))) continue;

    const reasons: string[] = [];
    let score = 0;
    const add = (points: number, reason: string) => { score += points; reasons.push(reason); };
    const days = Math.abs(gap);
    const spent = Math.abs(expense.amount.minor);
    const back = transactionValueIn(receipt, expense.amount.currency, ledger.quotes, unlinkedAmount(ledger, receipt));
    const others = type === "transfer" ? undefined : shared.contributions.get(expense.id);
    const left = [...others?.values() ?? []].reduce((sum, value) => sum - value, spent);
    if (type !== "transfer" && left <= 0) continue;
    const bundled = type !== "transfer" && back !== undefined && back > left;
    add((bundled ? 1 : 3) * 0.5 ** (days / (type === "transfer" ? 1 : 3)), days === 0 ? "same day" : `${days} ${days === 1 ? "day" : "days"} ${day(transaction) < day(self) ? "earlier" : "later"}`);

    const place = payeeFor(ledger, expense);
    if (type !== "transfer" && place && connections[receipt.id]?.repayments?.some((link) => {
      const purchase = link.expense && link.expense !== expense.id && transactionById(ledger, link.expense);
      return purchase && payeeFor(ledger, purchase) === place;
    })) add(3, "like another it pays back");
    if (bundled) {
      matches.push({ transaction, score, reasons });
      continue;
    }
    if (back !== undefined) {
      const parts = type === "repayment" ? 12 : 1;
      const split = Array.from({ length: parts }, (_, index) => index + 1).find((part) => Math.abs(back * part - spent) <= spent * 0.02 + part);
      if (split === 1) add(3, "same amount");
      else if (split) add(2, split === 2 ? "half the amount" : `a 1/${split} share`);
    }

    const person = personFor(ledger, receipt);
    if (others) {
      add(3, "others paid back a share");
      if (back !== undefined && [...others.values()].some((value) => Math.abs(value - back) <= back * 0.03 + 1)) add(1, "the same share as another");
    }
    if (type === "repayment" && place) {
      if (person && shared.repaidBy(place, person)) add(2, "they paid back here before");
      else if (shared.rate(place) > 0) add(2 * shared.rate(place), "often shared here");
    }
    if (type !== "repayment" && (payeeFor(ledger, self) && payeeFor(ledger, self) === payeeFor(ledger, transaction) ||
      payee(self).length > 3 && payee(self).slice(0, 8) === payee(transaction).slice(0, 8))) add(2, "same payee");
    if (type === "transfer" && transaction.accountId !== self.accountId && transaction.amount.currency !== self.amount.currency) score += 0.5;
    matches.push({ transaction, score, reasons });
  }
  return matches.sort((a, b) => b.score - a.score || Math.abs(day(a.transaction) - day(self)) - Math.abs(day(b.transaction) - day(self)));
}

/** A receipt that can be linked to what it pays back, and for a repayment the person repaying; throws when it can't be linked. */
function linkableReceipt(ledger: Ledger, key: string, type: "repayment" | "refund") {
  const receipt = transactionById(ledger, key);
  if (!receipt) throw new Error("Transaction no longer exists.");
  if (receipt.amount.minor <= 0) throw new Error("Choose an incoming payment.");
  if (type === "repayment" && isCommercialRefund(ledger, receipt)) throw new Error("Change the receipt's Commercial refund category before linking it as a repayment.");
  if (!canLink(ledger, receipt, type)) throw new Error("Unlink the existing repayment before choosing another expense.");
  const person = type === "repayment" ? personFor(ledger, receipt) : "";
  if (type === "repayment" && !person) throw new Error("Save a person on this incoming payment before linking it.");
  return { incoming: receipt, person };
}

/**
 * Links two opposite payments; a refund also labels the incoming one as a commercial refund. The link takes what the
 * receipt has left, up to what the purchase has left to pay back, so the rest can pay back other purchases.
 */
export async function linkPayments(ledger: Ledger, key: string, other: string, type: LinkType): Promise<Ledger> {
  if (type === "transfer") return linkTransfer(ledger, key, other);
  const [receipt, expense] = (transactionById(ledger, key)?.amount.minor ?? 0) > 0 ? [key, other] : [other, key];
  const { incoming, person } = linkableReceipt(ledger, receipt, type);
  const outgoing = transactionById(ledger, expense);
  if (!outgoing) throw new Error("Transaction no longer exists.");
  if (outgoing.amount.minor >= 0) throw new Error("Choose an outgoing payment.");

  const currency = outgoing.amount.currency;
  const left = [...expenseContributions(ledger).get(expense)?.values() ?? []].reduce((sum, value) => sum - value, -outgoing.amount.minor);
  if (left <= 0) throw new Error("This purchase is already paid back in full.");
  if (ledger.connections?.transactions[receipt]?.repayments?.some((link) => link.expense === expense)) throw new Error("These payments are already linked. Unlink them first to change the amount.");
  let amount = unlinkedAmount(ledger, incoming);
  let { quotes } = ledger;
  let settled = transactionValueIn(incoming, currency, quotes, amount);
  if (settled === undefined) {
    quotes = mergeQuotes(quotes, await fetchQuotes(ledger, currency, [incoming]));
    settled = transactionValueIn(incoming, currency, quotes, amount);
    if (settled === undefined) throw new Error(`No ${incoming.amount.currency} to ${currency} rate was found for ${incoming.bookedOn}.`);
  }

  if (settled > left) {
    amount = currency === incoming.amount.currency ? left : Math.max(1, Math.round(amount * left / settled));
    settled = left;
  }

  let next = { ...ledger, quotes };
  if (type === "refund" && !isCommercialRefund(ledger, incoming) && categoryIndex(ledger).has("income:commercial-refund")) {
    const annotations = mergeAnnotations(ledger.annotations);
    const { annotation } = resolveAnnotation(ledger, incoming);
    annotations.transactions[receipt] = { ...annotation, category: "income:commercial-refund", cadence: "once" };
    next = { ...next, annotations };
  }
  const id = hash(`${receipt}:${expense}:${person}`);
  return updateConnection(next, receipt, (detail) => ({
    ...detail, repayments: [...detail.repayments ?? [], { id, expense, ...(person ? { person } : {}), amount, settled }],
  }));
}

interface TripMatch { id: string; name: string; from: string; to: string; count: number }

/**
 * Named trips an incoming payment could pay back a share of, latest first: those that ended in the four months
 * before it, or every trip with `allDates`.
 */
export function tripMatches(ledger: Ledger, key: string, allDates = false): TripMatch[] {
  const self = transactionById(ledger, key);
  if (!self || self.amount.minor <= 0) return [];
  const received = transactionDate(self);
  return [...tripExpenses(ledger)].map(([id, expenses]) => {
    const dates = expenses.map(transactionDate).sort();
    return { id, name: ledger.trips![id], from: dates[0], to: dates.at(-1)!, count: expenses.length };
  }).filter(({ from, to }) => allDates || (daysBetween(received, from) <= 7 && daysBetween(to, received) <= 120))
    .sort((a, b) => b.to.localeCompare(a.to));
}

/** Links a personal repayment to a whole trip, which it pays back a share of instead of one purchase. */
export function linkTrip(ledger: Ledger, receipt: string, trip: string): Ledger {
  if (!ledger.trips?.[trip]) throw new Error("Trip no longer exists.");
  const { incoming, person } = linkableReceipt(ledger, receipt, "repayment");
  const amount = unlinkedAmount(ledger, incoming);
  return updateConnection(ledger, receipt, (detail) => ({
    ...detail, repayments: [...detail.repayments ?? [], { id: hash(`${receipt}:trip:${trip}:${person}`), trip, person, amount, settled: amount }],
  }));
}
