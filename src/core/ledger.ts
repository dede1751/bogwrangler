import { sourceLabels, type Account, type Ledger, type Money, type Repayment, type SourceId, type Transaction } from "./model";
import { accounts as namedAccounts, balances as endOfDay, bookedDate, collisions, coverageGaps, entries, reconcile, reportDate, type Blob, type Entry, type RawAccount } from "./sources";
import { derived, getOrAdd } from "./memo";
import { daysBetween, transactionDate } from "./dates";

// Holds released the same day and Revolut's move to a new legal entity cancel out and were never spending.
const neutral = /^(Blocco conto per autorizzazione aperta|Storno di blocco conto generico|Balance migration to another region or legal entity)$/;
const day = (date?: string) => date?.slice(0, 10);
type Balance = { date: string; minor: number };

function dailyBalances(sources: Blob, completed: Entry[]) {
  type Day = { printed?: number; movements: Entry[] };
  const accounts = new Map<string, Map<string, Day>>();
  const on = (account: string, date: string): Day =>
    getOrAdd(getOrAdd(accounts, account, () => new Map()), date, () => ({ movements: [] }));
  for (const [key, { amount }] of endOfDay(sources))
    on(key.slice(0, -11), key.slice(-10)).printed = amount;
  // Holds count too, since a hold and its release can fall on different days.
  for (const entry of completed) on(entry.account, bookedDate(entry)).movements.push(entry);

  const balances = new Map<string, Balance[]>();
  for (const [account, days] of accounts) {
    const history: Balance[] = [];
    let minor: number | undefined;
    for (const [date, { printed, movements }] of [...days].sort(([a], [b]) => a.localeCompare(b))) {
      if (printed !== undefined) minor = printed;
      else if (minor !== undefined) minor += movements.reduce((sum, entry) => sum + entry.amount, 0);
      else {
        // Before the first known balance, use the unique running balance no other movement that day starts from.
        // After that, a running balance can only agree with the accumulated movements or be ignored.
        const running = movements.filter(e => e.amount && e.balanceAfter !== undefined);
        const starts = new Set(running.map(e => e.balanceAfter! - e.amount));
        const last = running.filter(e => !starts.has(e.balanceAfter!));
        if (last.length === 1) minor = last[0].balanceAfter;
      }
      if (minor !== undefined) history.push({ date, minor });
    }
    balances.set(account, history);
  }
  return balances;
}

function transaction(e: Entry, account: RawAccount): Transaction {
  const money = (minor: number): Money => ({ minor, currency: account.currency });
  return {
    id: e.entry, accountId: e.account, amount: money(e.amount), kind: e.kind, seen: e.seen,
    bookedOn: bookedDate(e),
    valuedOn: day(e.dates.value), paidOn: day(e.dates.started), town: e.merchant?.town,
    description: [e.description, ...e.details ?? []].join("\n"),
    counterparty: e.counterparty?.name ?? e.merchant?.name, counterpartyType: e.counterparty?.type,
    counterpartyAccount: e.counterparty?.account, reference: e.reference ?? Object.values(e.ids ?? {})[0], relatedReference: e.related?.[0],
    balanceAfter: e.balanceAfter === undefined ? undefined : money(e.balanceAfter),
    originalAmount: e.original, exchangeRate: e.rate, fee: e.fee,
  };
}

interface LedgerView {
  accounts: Map<string, Account>;
  transactions: Transaction[]; // newest first
  byId: Map<string, Transaction>;
  /** End-of-day balances the statements print or imply, per account in date order. */
  balances: Map<string, Balance[]>;
  /** Per account, the days for which the statements list every movement. */
  coverage: { accountId: string; source: SourceId; from: string; to: string }[];
}
const views = new WeakMap<Blob, LedgerView>();

const ledgerView = ({ sources }: Pick<Ledger, "sources">) => getOrAdd(views, sources, () => buildView(sources));

function buildView(sources: Blob): LedgerView {
  const named = namedAccounts(sources);
  const accounts = new Map([...named.values()].map((a): [string, Account] =>
    [a.id, { id: a.id, source: a.institution, currency: a.currency, identifiers: a.identifiers, label: `${sourceLabels[a.institution]}${a.kind === "card" ? " card" : ""} ${a.currency}` }]));
  // Accounts that would share a label are told apart by the end of their number.
  const labels = [...accounts.values()].map(({ label }) => label);
  for (const account of accounts.values()) if (labels.indexOf(account.label) !== labels.lastIndexOf(account.label))
    account.label += ` ·${(account.identifiers[0] ?? account.id).replace(/\s/g, "").slice(-4)}`;
  const completed = entries(sources);
  // A movement of nothing, such as UBS's zero "Balance closing of service prices", is no transaction.
  const transactions = completed.filter((e) => e.amount !== 0 && !neutral.test(e.description)).map((e) => transaction(e, named.get(e.account)!))
    .sort((a, b) => b.bookedOn.localeCompare(a.bookedOn) || a.id.localeCompare(b.id));
  const balances = dailyBalances(sources, completed);
  const coverage = Object.values(sources.documents).flatMap((d) => d.coverage.map(({ account, from, to }) =>
    ({ accountId: account, source: named.get(account)!.institution, from, to })));
  return { accounts, coverage, balances, transactions, byId: new Map(transactions.map((t) => [t.id, t])) };
}

export const accountIndex = (ledger: Pick<Ledger, "sources">) => ledgerView(ledger).accounts;
/** An account's name, or its ID when no imported file names it. */
export const accountName = (ledger: Pick<Ledger, "sources">, id: string) => accountIndex(ledger).get(id)?.label ?? id;
export const allTransactions = (ledger: Pick<Ledger, "sources">) => ledgerView(ledger).transactions;
export function recentTransactions(ledger: Ledger) {
  return derived(ledger, "recentTransactions", () =>
    [...allTransactions(ledger)].sort((a, b) => transactionDate(b).localeCompare(transactionDate(a))));
}
export const transactionById = (ledger: Pick<Ledger, "sources">, id: string) => ledgerView(ledger).byId.get(id);

/** Whether a transaction belongs to an account of the source; every transaction does when no source is given. */
export function inSource(ledger: Pick<Ledger, "sources">, source?: SourceId | "") {
  const accounts = accountIndex(ledger);
  return (transaction: Transaction) => !source || accounts.get(transaction.accountId)?.source === source;
}

/** An account's balance at the end of a day: the latest printed balance by then plus the movements booked since. */
export function balanceOn(ledger: Pick<Ledger, "sources">, accountId: string, date: string): number | undefined {
  const history = ledgerView(ledger).balances.get(accountId) ?? [];
  let low = 0, high = history.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (history[mid].date <= date) low = mid + 1;
    else high = mid;
  }
  return history[low - 1]?.minor;
}

/** Each account's balance after its latest movement or printed balance. */
export function latestBalances(ledger: Pick<Ledger, "sources">) {
  const { accounts, balances } = ledgerView(ledger);
  return [...accounts.values()].flatMap((account) => {
    const last = balances.get(account.id)?.at(-1);
    return last ? [{ accountId: account.id, date: last.date, amount: { minor: last.minor, currency: account.currency } }] : [];
  });
}

/** The days the statements of a source, or of all sources, list completely. */
export const coverage = (ledger: Pick<Ledger, "sources">, source?: SourceId | "") =>
  ledgerView(ledger).coverage.filter((c) => !source || c.source === source);

/** The last day a source's statements or payments reach, or "" when it has none. */
export const latestDate = (ledger: Pick<Ledger, "sources">, source: SourceId | "" = "") =>
  [...coverage(ledger, source).map(({ to }) => to), ...allTransactions(ledger).filter(inSource(ledger, source)).map(transactionDate)].reduce((last, date) => date > last ? date : last, "");

/** Keys that hold an edit: a label, a person or business, either side of a repayment, or a transfer link or decision. */
export const editedKeys = (ledger: Ledger) => new Set([...Object.keys(ledger.annotations),
  ...Object.values(ledger.repayments).flatMap(({ receipt, expense }) => [receipt, ...expense ? [expense] : []]),
  ...Object.values(ledger.transfers).flatMap(({ debitId, creditId }) => [debitId, creditId])]);

/**
 * What the Sources page asks you to look at. A movement one format lacks is paired with the only movement of the same
 * account and amount within a week that the other format lacks, usually the same one under two IDs; `keep` is the ID
 * that holds edits, else the one seen first.
 */
export const sourceIssues = (ledger: Ledger) => derived(ledger, "sourceIssues", () => findSourceIssues(ledger));

function findSourceIssues(ledger: Ledger) {
  const { sources } = ledger;
  const { byId: shown } = ledgerView(ledger);
  const edited = editedKeys(ledger);
  const gaps = coverageGaps(sources).filter((e) => shown.has(e.entry));
  const firstSeen = (e: Entry) => e.seen.map(({ document }) => sources.documents[document].generated).sort()[0];
  const near = (a: Entry, b: Entry) => Math.abs(daysBetween(reportDate(a), reportDate(b))) <= 7;
  const alternatives = gaps.map((entry) => gaps.filter((other) => other.account === entry.account && other.amount === entry.amount &&
    !other.formats.some((format) => entry.formats.includes(format)) && near(entry, other)));
  const pairs = gaps.flatMap((entry, i) => {
    const [other] = alternatives[i];
    const match = alternatives[i].length === 1 && alternatives[gaps.indexOf(other)].length === 1 ? other : undefined;
    if (match && entry.entry > match.entry) return [];
    const keep = !match || edited.has(entry.entry) && edited.has(match.entry) ? undefined
      : edited.has(entry.entry) ? entry : edited.has(match.entry) ? match
        : firstSeen(entry) <= firstSeen(match) ? entry : match;
    return [{ entry, match, keep: keep?.entry }];
  });
  return {
    collisions: collisions(sources), gaps: pairs,
    balances: reconcile(sources).problems,
    orphans: [...edited].filter((key) => !shown.has(key)),
  };
}

/** Records that two entry IDs are one movement, so edits on `keep` cover it. */
export function joinMovements(ledger: Ledger, keep: string, other: string): Ledger {
  if (!sourceIssues(ledger).gaps.some(({ entry, match, keep: preferred }) =>
    preferred === keep && match && [entry.entry, match.entry].includes(other) && keep !== other))
    throw new Error("These movements or their edits changed. Review the match again.");
  return { ...ledger, sources: { ...ledger.sources, aliases: { ...ledger.sources.aliases, [other]: keep } } };
}

/**
 * Deletes the labels and transfer decisions of payments that no longer exist. A valid ledger has no repayment with a
 * missing payment, so those cannot be orphaned.
 */
export function removeOrphanedEdits(ledger: Ledger, keys: string[]): Ledger {
  const drop = new Set(keys);
  return {
    ...ledger,
    annotations: Object.fromEntries(Object.entries(ledger.annotations).filter(([key]) => !drop.has(key))),
    transfers: Object.fromEntries(Object.entries(ledger.transfers).filter(([, { debitId, creditId }]) => !drop.has(debitId) && !drop.has(creditId))),
  };
}

export function isPayPalFunding(transaction: Transaction): boolean {
  return transaction.accountId.startsWith("paypal:") && transaction.amount.minor > 0 &&
    /^(Bonifico bancario sul conto PayPal|Versamento generico con carta)$/.test(transaction.description);
}

/** The amount before a same-currency fee: a posted debit includes the fee, and a credit is net of it. */
export const principal = ({ amount, fee }: Transaction) => amount.minor + (fee?.currency === amount.currency ? fee.minor : 0);

/** Confirmed transfer principal is neutral; an explicitly included bank fee remains an expense. */
export function cashFlowAmount(transaction: Transaction, internal: boolean) {
  if (!internal && !isPayPalFunding(transaction)) return transaction.amount;
  return { minor: internal ? transaction.amount.minor - principal(transaction) : 0, currency: transaction.amount.currency };
}

/** The repayments and refunds linked to each receipt, purchase or trip, by its ID. */
const linkIndex = (ledger: Ledger) => derived(ledger, "links", () => {
  const links = new Map<string, (Repayment & { id: string })[]>();
  for (const [id, link] of Object.entries(ledger.repayments))
    for (const end of [link.receipt, (link.expense ?? link.trip)!]) getOrAdd(links, end, () => []).push({ id, ...link });
  return links;
});
export const linksOf = (ledger: Ledger, id: string) => linkIndex(ledger).get(id) ?? [];
