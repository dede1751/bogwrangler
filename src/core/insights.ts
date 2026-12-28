import type { Ledger, Money, SourceId, Transaction } from "./model";
import { cashFlows, expenseGroups, orderByAmount } from "./flows";
import { contributed, investmentHoldings } from "./investments";
import { allocate, subscriptionEnd } from "./subscriptions";
import { addMonths, advanceMonths, daysBetween, monthRange, shift, transactionDate } from "./dates";
import { balanceValueIn, transactionValueIn } from "./fx";
import { sumKnown } from "./money";
import { categoryIndex, hasHolidayLabel, normalizeLabel, reportedOn, resolveAnnotation } from "./categories";
import { accountIndex, allTransactions, balanceOn, coverage, inSource, transactionById } from "./ledger";
import { inPeriod, monthPeriod, reportingPeriod, type Period } from "./period";
import { hash } from "./identity";
import { getOrAdd } from "./memo";
import { expenseContributions, repaidPurchases, transactionLabel, tripExpenses, type personTotals } from "./people";

type FlowArgs = Parameters<typeof cashFlows>;

/** Whether statements cover part of a period or list a payment in it; a period with neither would read as no spending. */
function hasStatements(ledger: Ledger, source: SourceId | "", period: Period) {
  const fromSource = inSource(ledger, source);
  return coverage(ledger, source).some(({ from, to }) => from <= period.to && to >= period.from) ||
    allTransactions(ledger).some((transaction) => fromSource(transaction) && inPeriod(transactionDate(transaction), period));
}

/** The days a source's statements cover, earliest first, as `coverageThrough` reads them. */
export const sortedCoverage = (ledger: Ledger, source?: SourceId | "") => coverage(ledger, source).sort((a, b) => a.from.localeCompare(b.from));

/** The last day up to which statements cover a period without a gap, or the day before it when they miss its start. */
export function coverageThrough(period: Period, ranges: Period[]) {
  let last = shift(period.from, -1);
  for (const { from, to } of ranges) {
    if (to <= last) continue;
    if (from > shift(last, 1)) break;
    if (to >= period.to) return period.to;
    last = to;
  }
  return last;
}

/** Each month of the selected year, or the twelve months up to the latest statement, with its cash-flow totals; `lead` adds earlier months. */
export function dashboardMonths(
  ledger: Ledger, selection: string, latest: string, currency: string, source: SourceId | "", basis: FlowArgs[4], data: FlowArgs[5], lead = 0,
) {
  const year = selection.slice(0, 4);
  const last = year && latest.slice(0, 4) > year ? `${year}-12` : latest.slice(0, 7);
  if (!last || (year && !last.startsWith(year))) return [];
  return monthRange(addMonths(year ? `${year}-01` : addMonths(last, -11), -lead), last).map((key) => {
    const period = monthPeriod(key);
    const flows = cashFlows(ledger, period, currency, source, basis, data);
    return {
      key, covered: hasStatements(ledger, source, period), groups: expenseGroups(flows),
      expenses: flows.expenses, income: flows.income,
      expenseRates: !flows.missingExpenseRates, incomeRates: !flows.missingIncomeRates,
    };
  });
}
export type Month = ReturnType<typeof dashboardMonths>[number];

/** Daily expenses in a period; yearly bills spread across the days they cover when the basis allocates them. */
export function dailyExpenses(
  ledger: Ledger, period: Period, currency: string, source: FlowArgs[3], basis: FlowArgs[4], data: FlowArgs[5], category = "",
) {
  const daily: number[] = Array(daysBetween(period.from, period.to) + 1).fill(0);
  let missing = false;
  cashFlows(ledger, period, currency, source, basis, {
    ...data,
    onExpense(id, date, amount, slice) {
      if (category && id !== category) return;
      const start = date < period.from ? 0 : daysBetween(period.from, date);
      if (amount === undefined) missing = true;
      else if (!slice) daily[start] += amount;
      else for (let offset = slice.from; offset < slice.to; offset++)
        daily[start + offset - slice.from] += allocate(amount, { ...slice, from: offset, to: offset + 1 });
    },
  });
  return { daily, missing };
}

/**
 * Category spending in a month compared with the average of up to three preceding months.
 * A month still in progress is compared with the same first days of the earlier months.
 */
export function categoryMovers(
  ledger: Ledger, month: string, through: string, currency: string, source: SourceId | "", basis: FlowArgs[4], data: FlowArgs[5],
) {
  const cutoff = through.startsWith(month) && through < monthPeriod(month).to ? Number(through.slice(-2)) : 31;
  const totals = (key: string) => {
    const { from, to } = monthPeriod(key);
    const end = `${key}-${String(Math.min(cutoff, Number(to.slice(-2)))).padStart(2, "0")}`;
    if (!hasStatements(ledger, source, { from, to: end })) return null;
    const flows = cashFlows(ledger, { from, to: end }, currency, source, basis, data);
    if (flows.missingExpenseRates) return;
    const result = new Map<string, { name: string; color: string; value: number }>();
    for (const { categoryId, name, color, value } of expenseGroups(flows).flatMap(({ leaves }) => leaves)) {
      getOrAdd(result, categoryId, () => ({ name, color, value: 0 })).value += value;
    }
    return result;
  };
  const current = totals(month);
  const history = [1, 2, 3].map((back) => totals(addMonths(month, -back))).filter((months) => months instanceof Map);
  if (current === null) return { issue: "No statement data for this month", rows: [] };
  if (!current) return { issue: "Exchange rates needed", rows: [] };
  if (!history.length) return { issue: "No earlier months to compare", rows: [] };
  const ids = new Set([...current.keys(), ...history.flatMap((months) => [...months.keys()])]);
  const rows = [...ids].map((id) => {
    const { name, color } = current.get(id) ?? history.find((months) => months.has(id))!.get(id)!;
    const value = current.get(id)?.value ?? 0;
    const average = Math.round(history.reduce((sum, months) => sum + (months.get(id)?.value ?? 0), 0) / history.length);
    return { id, name, color, value, average, delta: value - average };
  }).filter(({ delta }) => delta).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || a.name.localeCompare(b.name));
  return { rows, months: history.length, cutoff: cutoff < 31 ? cutoff : undefined };
}

/**
 * How many payments each category took in a period and what one cost on average, beside the same days of the year before
 * or of up to three earlier months that statements cover. Repeating bills and fees are left out, since how often they
 * are paid isn't a choice.
 */
export function categoryVisits(
  ledger: Ledger, selection: string, latest: string, currency: string, source: SourceId | "", basis: FlowArgs[4], data: FlowArgs[5],
) {
  const totals = (period: Period) => {
    const result = new Map<string, { count: number; value: number; transactionIds: string[] }>();
    let missing = false;
    cashFlows(ledger, period, currency, source, basis, {
      ...data,
      onExpense(category, _date, amount, _slice, { id }) {
        const { cadence = "once" } = resolveAnnotation(ledger, transactionById(ledger, id)!).annotation ?? {};
        if (category === "expense:fees" || cadence !== "once") return;
        if (amount === undefined) return void (missing = true);
        const total = getOrAdd(result, category, () => ({ count: 0, value: 0, transactionIds: [] }));
        total.count++;
        total.value += amount;
        total.transactionIds.push(id);
      },
    });
    return missing ? undefined : result;
  };
  const period = reportingPeriod(selection);
  const current = totals(period);
  if (!current) return { issue: "Exchange rates needed", rows: [], compared: 0 };
  const partial = latest !== "" && latest < period.to; // empty without statements
  const ranges = sortedCoverage(ledger, source);
  const earlier = (!selection ? [] : selection.length === 4 ? [12] : [1, 2, 3]).flatMap((back) => {
    const from = advanceMonths(period.from, -back);
    const to = partial ? advanceMonths(latest, -back) : shift(advanceMonths(shift(period.to, 1), -back), -1);
    return coverageThrough({ from, to }, ranges) === to ? totals({ from, to }) ?? [] : [];
  });
  const byId = categoryIndex(ledger);
  const rows = [...current].map(([category, { count, value, transactionIds }]) => {
    const { name, color } = byId.get(category)!;
    const before = earlier.map((months) => months.get(category)).filter((total) => total !== undefined);
    const payments = before.reduce((sum, { count }) => sum + count, 0);
    return {
      id: `visits:${category}`, categoryId: category, name, color, value, transactionIds, count, average: Math.round(value / count),
      countBefore: earlier.length ? payments / earlier.length : undefined,
      averageBefore: payments ? Math.round(before.reduce((sum, { value }) => sum + value, 0) / payments) : undefined,
    };
  }).sort((a, b) => b.count - a.count || orderByAmount(a, b));
  return { rows, compared: earlier.length, through: partial && selection ? latest : undefined };
}

/** Month-end balance of every account, using statement balances and the latest exchange rate of each month. */
export function balanceHistory(ledger: Ledger, months: string[], currency: string, source: SourceId | "") {
  let missing = 0;
  const accounts = [...accountIndex(ledger).values()];
  // Each keeps its place among all accounts, so a chart can give it the same colour whichever of them it shows.
  const series = accounts.map((account, order) => ({ ...account, order })).filter((account) => !source || account.source === source)
    .map(({ order, ...account }) => {
      const values = months.map((month) => {
        const end = monthPeriod(month).to;
        const minor = balanceOn(ledger, account.id, end);
        if (minor === undefined) return;
        const value = balanceValueIn({ minor, currency: account.currency }, end, currency, ledger.quotes);
        if (value === undefined) missing++;
        return value;
      });
      return { id: account.id, label: account.label, order, values };
    }).filter(({ values }) => values.some((value) => value !== undefined));
  // Investment accounts without statements count what was paid into them by each month end.
  for (const [index, holding] of investmentHoldings(ledger).entries()) {
    const values = months.map((month) => contributed(ledger, holding, currency, monthPeriod(month).to, source));
    missing += values.filter((value) => value === undefined).length;
    if (values.some((value) => value)) series.push({ id: holding.id, label: holding.label, order: accounts.length + index, values });
  }
  return { months, series, missing };
}

interface TripTotal {
  id: string;
  name?: string;
  from: string;
  to: string;
  transport: number;
  other: number;
  value: number;
  missing: boolean;
  transactionIds: string[];
}

/** Trips with what they cost after linked repayments and refunds, since the list shows no income to set them against. */
export function holidayTrips(ledger: Ledger, transactions: Transaction[], internal: Set<string>, currency: string, period: Period, source: SourceId | "" = "") {
  const { repaid } = repaidPurchases(ledger);
  const fromSource = inSource(ledger, source);
  const named = new Map<string, TripTotal>();
  const inferred: TripTotal[] = [];
  const rows = transactions.filter((transaction) => transaction.amount.minor < 0 && !internal.has(transaction.id))
    .sort((a, b) => transactionDate(a).localeCompare(transactionDate(b)));
  const create = (id: string, date: string, name?: string): TripTotal =>
    ({ id, name, from: date, to: date, transport: 0, other: 0, value: 0, missing: false, transactionIds: [] });
  for (const transaction of rows) {
    const date = transactionDate(transaction);
    const { annotation } = resolveAnnotation(ledger, transaction);
    const tripId = annotation?.tripId;
    const name = tripId && ledger.trips?.[tripId];
    let trip: TripTotal;
    if (name) {
      trip = getOrAdd(named, tripId, () => create(tripId, date, name));
      trip.to = date;
      if (!fromSource(transaction)) continue;
    } else {
      if (!fromSource(transaction) || !inPeriod(date, period) || !hasHolidayLabel(annotation)) continue;
      const previous = inferred.at(-1);
      if (previous && daysBetween(previous.to, date) <= 4) trip = previous;
      else inferred.push(trip = create(hash(`trip:${transaction.id}`), date));
      trip.to = date;
    }

    const value = transactionValueIn(transaction, currency, ledger.quotes, Math.max(0, -transaction.amount.minor - (repaid.get(transaction.id) ?? 0)));
    trip.transactionIds.push(transaction.id);
    if (value === undefined) trip.missing = true;
    else if (annotation?.category === "expense:transport" || annotation?.category === "expense:fuel") trip.transport += value;
    else trip.other += value;
    trip.value = trip.transport + trip.other;
  }
  return [...named.values(), ...inferred].filter(trip => trip.transactionIds.length && inPeriod(trip.to, period))
    .sort((a, b) => b.to.localeCompare(a.to));
}

/** What a payee charged, in its own currency. PayPal's original amount is the balance it was taken from instead. */
const chargedPrice = (ledger: Ledger, { accountId, amount, originalAmount }: Transaction): Money => {
  const { minor, currency } = originalAmount && accountIndex(ledger).get(accountId)?.source !== "paypal" ? originalAmount : amount;
  return { minor: Math.abs(minor), currency };
};

/** Payments marked monthly or yearly, as a monthly cost from each payee's latest charge; a year's installments, set to one month, add up. */
export function recurringPayments(ledger: Ledger, transactions: Transaction[], internal: Set<string>, currency: string, reference: string) {
  // A monthly payment lists its last four months of charges, a yearly one those until a little after its renewal.
  const monthlyFrom = monthPeriod(addMonths(reference.slice(0, 7), -4)).from;
  const payees = new Map<string, { name: string; cadence: "monthly" | "yearly"; date: string; accountId: string; value: number | undefined; price?: Money; transactionIds: string[] }>();
  for (const transaction of transactions) {
    const paid = transactionDate(transaction);
    const marked = resolveAnnotation(ledger, transaction).annotation?.cadence;
    const cadence = marked === "advance" ? "monthly" : marked;
    const date = cadence === "yearly" ? reportedOn(ledger, transaction) : paid;
    if (transaction.amount.minor >= 0 || !cadence || cadence === "once" || internal.has(transaction.id) || paid > reference ||
      (cadence === "monthly" ? date < monthlyFrom : daysBetween(date, reference) > 380)) continue;
    const name = transactionLabel(ledger, transaction);
    const label = `${cadence}:${normalizeLabel(name)}`;
    const payee = getOrAdd(payees, label, () => ({ name, cadence, date: "", accountId: "", value: undefined, transactionIds: [] }));
    payee.transactionIds.push(transaction.id);
    const value = transactionValueIn(transaction, currency, ledger.quotes, -transaction.amount.minor);
    const installment = cadence === "yearly" && date.slice(0, 7) === payee.date.slice(0, 7);
    let price: Money | undefined = chargedPrice(ledger, transaction);
    if (installment) price = payee.price?.currency === price.currency ? { ...price, minor: payee.price.minor + price.minor } : undefined;
    if (installment || date > payee.date)
      Object.assign(payee, { name, price, accountId: transaction.accountId, date: date > payee.date ? date : payee.date, value: installment ? sumKnown([payee.value, value]) : value });
  }
  // A monthly payment ended once its next charge is over a month late, as far as its account's statements reach.
  const covered = new Map<string, string>();
  for (const { accountId, to } of coverage(ledger)) if (to > (covered.get(accountId) ?? "")) covered.set(accountId, to);
  for (const [label, { cadence, date, accountId }] of payees)
    if (cadence === "monthly" && [covered.get(accountId) ?? reference, reference].sort()[0] > advanceMonths(date, 2)) payees.delete(label);
  const rows = [...payees].flatMap(([label, { name, cadence, date, value, price, transactionIds }]) => value === undefined ? [] : [{
    id: hash(`recurring:${label}`), name, cadence: cadence === "monthly" ? "Monthly" : "Yearly",
    next: cadence === "monthly" ? advanceMonths(date, 1) : subscriptionEnd(date),
    amount: value, price, value: cadence === "monthly" ? value : Math.round(value / 12), transactionIds,
  }]).sort(orderByAmount);
  // A payee whose latest charge has no exchange rate is left out and counted.
  return { rows, total: rows.reduce((sum, { value }) => sum + value, 0), missing: payees.size - rows.length };
}

/** People ranked by money exchanged, with what you paid them and what they paid you. */
export function peopleList(ledger: Ledger, totals: ReturnType<typeof personTotals>) {
  return [...totals].map(([id, { paid, received, transactionIds }]) => ({
    id, name: ledger.connections!.people[id].name, paid: paid === undefined ? undefined : -paid, received, transactionIds,
    value: paid === undefined || received === undefined ? 0 : -paid + received,
  })).filter(({ transactionIds }) => transactionIds.length).sort(orderByAmount);
}

/** Purchases someone repaid part of, a trip repaid as a whole as one row, each with the payments that make it up. */
export function sharedRows(ledger: Ledger, transactions: Transaction[], currency: string, internal: Set<string>) {
  const contributions = expenseContributions(ledger);
  const receiptId = (id: string) => transactionById(ledger, id) ? [id] : [];
  const receipts = new Map<string, string[]>();
  const tripRepayments = new Map<string, { receipt: string; amount: number; person: string }[]>();
  for (const [receipt, { repayments }] of Object.entries(ledger.connections?.transactions ?? {}))
    for (const { expense, trip, amount, person = "" } of repayments ?? []) {
      if (expense) getOrAdd(receipts, expense, () => []).push(...receiptId(receipt));
      if (trip) getOrAdd(tripRepayments, trip, () => []).push({ receipt, amount, person });
    }
  const withReceipts = (ids: string[]) => [...new Set([...ids, ...ids.flatMap((id) => receipts.get(id) ?? [])])];
  const names = (ids: Iterable<string>) => [...new Set(ids)].map((id) => ledger.connections?.people[id]?.name).filter(Boolean).join(", ");
  const trips = tripRepayments.size ? tripExpenses(ledger) : new Map<string, Transaction[]>();
  const pooled = new Set([...tripRepayments.keys()].flatMap((trip) => (trips.get(trip) ?? []).map(({ id }) => id)));
  const shown = new Set(transactions.map(({ id }) => id));
  const tripRows = [...tripRepayments].flatMap(([trip, received]) => {
    const expenses = trips.get(trip) ?? [];
    if (!expenses.some(({ id }) => shown.has(id))) return [];
    const value = (transaction: Transaction, minor: number) => transactionValueIn(transaction, currency, ledger.quotes, minor);
    const paid = sumKnown(expenses.map((expense) => value(expense, -expense.amount.minor)));
    const refund = sumKnown(expenses.map((expense) => value(expense, contributions.get(expense.id)?.get("") ?? 0)));
    const repaid = sumKnown([
      ...expenses.map((expense) => value(expense, [...contributions.get(expense.id) ?? []].reduce((total, [id, settled]) => total + (id ? settled : 0), 0))),
      ...received.map(({ receipt, amount }) => { const transaction = transactionById(ledger, receipt); return transaction && value(transaction, amount); }),
    ]);
    return [{
      key: `trip:${trip}`, date: expenses.map(transactionDate).sort().at(-1)!, label: ledger.trips![trip],
      transactionIds: withReceipts([...expenses.map(({ id }) => id), ...received.flatMap(({ receipt }) => receiptId(receipt))]),
      contributors: names([...received.map(({ person }) => person), ...expenses.flatMap(({ id }) => [...contributions.get(id)?.keys() ?? []].filter(Boolean))]),
      paid, afterRefund: paid === undefined || refund === undefined ? undefined : paid - refund,
      cost: paid === undefined || refund === undefined || repaid === undefined ? undefined : Math.max(0, paid - refund - repaid),
    }];
  });
  const rows = [...tripRows, ...transactions.flatMap((transaction) => {
    const key = transaction.id;
    const payments = contributions.get(key);
    const people = [...(payments ?? [])].filter(([id]) => id);
    // Purchases count as shared once someone has repaid part of them.
    if (!people.length || internal.has(key) || pooled.has(key)) return [];
    const refund = payments?.get("") ?? 0;
    const repaid = people.reduce((sum, [, settled]) => sum + settled, 0);
    const convert = (amount: number) => transactionValueIn(transaction, currency, ledger.quotes, amount);
    const original = -transaction.amount.minor;
    return [{
      key, date: transactionDate(transaction),
      label: transactionLabel(ledger, transaction),
      transactionIds: withReceipts([key]),
      contributors: names(people.map(([id]) => id)),
      paid: convert(original), afterRefund: convert(original - refund), cost: convert(original - refund - repaid),
    }];
  })].sort((a, b) => b.date.localeCompare(a.date));
  return rows.map((row) => ({ ...row, id: row.key, name: row.label, value: row.cost }));
}
