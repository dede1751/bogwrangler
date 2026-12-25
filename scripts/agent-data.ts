// What agents read from a ledger, built from the same reports as the app. Tools show money in major units; the SQL tables
// keep minor units, so sums stay exact.
import {
  assignedCategory, businessFor, categoryIndex, directionOf, hasHolidayLabel, normalizeLabel, payeeDefault, payeeDefaultKey, payeeDirections, payeeFor, paymentLabel, personFor, reportedCategory,
  reportedOn, resolveAnnotation, ruleKey,
} from "../src/core/categories";
import { daysBetween, isDate, monthRange, transactionDate } from "../src/core/dates";
import { cashFlows, countedMinor, expenseGroups, flowColumns, linksInto, orderByAmount, topPayees } from "../src/core/flows";
import { balanceValueIn, reportingCurrencies, transactionValueIn, type ReportingCurrency as Currency } from "../src/core/fx";
import { fold } from "../src/core/identity";
import { balanceHistory, categoryMovers, categoryVisits, dashboardMonths, holidayTrips, peopleList, recurringPayments, sharedRows } from "../src/core/insights";
import { contributed, investmentHoldings, isContribution } from "../src/core/investments";
import { accountIndex, allTransactions, coverage, inSource, latestBalances, latestDate, recentTransactions, sourceIssues, transactionById } from "../src/core/ledger";
import { derived, getOrAdd } from "../src/core/memo";
import { sourceLabels, type Ledger, type Repayment, type SourceId, type Transaction } from "../src/core/model";
import { personTotals, repaidPurchases, transactionLabel } from "../src/core/people";
import { inPeriod, monthPeriod, reportingPeriod } from "../src/core/period";
import { groupTotals, paymentPlaces, placeDays, placeGroups, placeOrder, placeTotals, type PlaceLevel } from "../src/core/places";
import { reportDate, type Entry } from "../src/core/sources";
import { spendingPace, spentBy, yearlyPace } from "../src/core/spending-pace";
import { statementPlan } from "../src/core/statements";
import { allocate, subscriptionEnd, subscriptionSlice } from "../src/core/subscriptions";
import { internalTransactionIds, ledgerTransfers, transferDecision, transferTransactionIds } from "../src/core/transfers";

/** An amount in major units, or null while an exchange rate is missing. */
export const major = (minor: number | undefined) => minor === undefined ? null : minor / 100;
export const today = () => new Date().toLocaleDateString("sv-SE");

const places = (ledger: Ledger) => derived(ledger, "agent:places", () => paymentPlaces(ledger, allTransactions(ledger), internalTransactionIds(ledger)));

/** Every payment with its resolved labels, newest first, and its values in each reporting currency. The SQL table has the same columns, with the values in one currency. */
export const payments = (ledger: Ledger) => derived(ledger, "agent:payments", () => {
  const accounts = accountIndex(ledger), internal = internalTransactionIds(ledger), moved = transferTransactionIds(ledger);
  const byCategory = categoryIndex(ledger), net = repaidPurchases(ledger), placed = places(ledger);
  return recentTransactions(ledger).map((t) => {
    const { annotation, automatic } = resolveAnnotation(ledger, t);
    const category = assignedCategory(ledger, t), account = accounts.get(t.accountId)!, place = placed.get(t.id)?.place;
    const own = internal.has(t.id), person = own ? "" : personFor(ledger, t), business = own ? "" : businessFor(ledger, t);
    const group = own || t.amount.minor > 0 ? null : isContribution(t, category?.id, moved) ? "investment" : hasHolidayLabel(annotation) ? "holiday"
      : reportedCategory(byCategory, t, annotation?.category, "expense").spendingGroup!;
    const counted = countedMinor(t, own || group === "investment", net);
    const valuesIn = (currency: Currency) => {
      const net = transactionValueIn(t, currency, ledger.quotes, Math.abs(counted));
      return { value_minor: transactionValueIn(t, currency, ledger.quotes) ?? null, net_minor: net === undefined ? null : counted < 0 ? -net : net };
    };
    return {
      id: t.id, date: transactionDate(t), reported_on: reportedOn(ledger, t), booked_on: t.bookedOn, account_id: t.accountId, account: account.label, source: account.source as string,
      direction: directionOf(t) as string, kind: t.kind as string, internal: Number(own), amount_minor: t.amount.minor, currency: t.amount.currency,
      values: Object.fromEntries(reportingCurrencies.map((currency) => [currency, valuesIn(currency)])) as Record<Currency, ReturnType<typeof valuesIn>>,
      fee_minor: t.fee?.minor ?? null, fee_currency: t.fee?.currency ?? null, original_minor: t.originalAmount?.minor ?? null, original_currency: t.originalAmount?.currency ?? null,
      linked_minor: (t.amount.minor < 0 ? net.repaid : net.receipts).get(t.id) ?? 0,
      label: transactionLabel(ledger, t), statement_text: t.description, counterparty: t.counterparty ?? null, reference: t.reference ?? null,
      category_id: category?.id ?? null, category: category?.name ?? null, category_from: !category ? null : automatic ? "default" : annotation ? "payment" : "bank fee", spending_group: group as string | null,
      repeats: annotation?.cadence ?? "once" as string, month: annotation?.month ?? null, holiday: Number(hasHolidayLabel(annotation)),
      trip_id: annotation?.tripId ?? null, trip: ledger.trips?.[annotation?.tripId ?? ""] ?? null,
      person_id: person || null, person: ledger.connections?.people[person]?.name ?? null,
      business_id: business || null, business: ledger.connections?.businesses?.[business]?.name ?? null,
      payee: own ? null : (ledger.connections?.people[person] ?? ledger.connections?.businesses?.[business])?.name ?? paymentLabel(t),
      place: place?.name ?? null, region: place?.region ?? null, country: place?.country ?? null,
    };
  });
});
export type Payment = ReturnType<typeof payments>[number];
const paymentIndex = (ledger: Ledger) => derived(ledger, "agent:payment index", () => new Map(payments(ledger).map((p) => [p.id, p])));
export function paymentOf(ledger: Ledger, id: string) {
  const payment = paymentIndex(ledger).get(id);
  if (!payment) throw new Error(`No payment has the ID ${id}.`);
  return payment;
}

const valueOf = (p: Payment, currency: Currency) => p.values[currency].value_minor;

/** A payment as tools list it, leaving out what is empty or usual. */
export const shown = (p: Payment, currency: Currency) => ({
  id: p.id, date: p.date, reported_on: p.reported_on === p.date ? undefined : p.reported_on, account: p.account,
  amount: p.amount_minor / 100, currency: p.currency, [`amount_${currency.toLowerCase()}`]: p.currency === currency ? undefined : major(valueOf(p, currency) ?? undefined),
  label: p.label, statement_text: p.statement_text, category: p.category, category_from: p.category_from ?? undefined,
  repeats: p.repeats === "once" ? undefined : p.repeats, month: p.month ?? undefined, trip: p.trip ?? undefined, holiday: p.holiday && !p.trip ? true : undefined,
  person: p.person ?? undefined, business: p.business ?? undefined, place: p.place ?? undefined, internal_transfer: p.internal ? true : undefined,
  [p.amount_minor < 0 ? "repaid" : "linked_as_repayment"]: p.linked_minor ? p.linked_minor / 100 : undefined,
});

/** Reads "2026", "2026-05", "2026-05-01..2026-06-15", or "" for everything. */
export function parsePeriod(text: string) {
  const [from, to] = text.split("..");
  if (to !== undefined) {
    if (!isDate(from) || !isDate(to) || from > to) throw new Error("Write a range as 2026-05-01..2026-06-15.");
    return { from, to };
  }
  if (text && !/^\d{4}(-(0[1-9]|1[0-2]))?$/.test(text)) throw new Error("Write a period as 2026, 2026-05 or 2026-05-01..2026-06-15, or leave it out for everything.");
  return reportingPeriod(text);
}

export interface Search {
  text?: string; period?: string; source?: SourceId; account?: string; direction?: "income" | "expense"; category?: string; payee?: string; trip?: string;
  min?: number; max?: number; repeats?: string; transfers?: "exclude" | "include" | "only"; sort?: "date" | "amount"; currency: Currency; limit: number; offset: number;
}
/** Finds payments; `category`, `payee` and `trip` are IDs, or "none" for payments without one. */
export function searchPayments(ledger: Ledger, { text = "", period = "", source, account, direction, category, payee, trip, min, max, repeats, transfers = "exclude", sort, currency, limit, offset }: Search) {
  const days = parsePeriod(period), query = fold(text.trim());
  const is = (filter: string | undefined, ...ids: (string | null)[]) => !filter || (filter === "none" ? ids.every((id) => !id) : ids.includes(filter));
  const found = payments(ledger).filter((p) => (transfers === "include" || Boolean(p.internal) === (transfers === "only")) && inPeriod(p.reported_on, days) &&
    (!source || p.source === source) && is(account, p.account_id) && (!direction || p.direction === direction) && is(category, p.category_id) &&
    is(payee, p.person_id, p.business_id) && (trip === "holiday" ? p.holiday && !p.trip_id : is(trip, p.trip_id)) && (!repeats || p.repeats === repeats) &&
    Math.abs(p.amount_minor) >= (min ?? 0) * 100 && Math.abs(p.amount_minor) <= (max ?? Infinity) * 100 &&
    (!query || fold(`${p.label} ${p.statement_text} ${p.counterparty ?? ""} ${(p.amount_minor / 100).toFixed(2)}`).includes(query)));
  if (sort === "amount") found.sort((a, b) => Math.abs(valueOf(b, currency) ?? 0) - Math.abs(valueOf(a, currency) ?? 0));
  const counted = found.filter(({ internal }) => !internal);
  const sum = (sign: number) => counted.reduce((total, p) => total + (p.amount_minor * sign > 0 ? valueOf(p, currency) ?? 0 : 0), 0) / 100;
  return {
    count: found.length, currency, received: sum(1), paid: sum(-1), missing_rates: counted.filter((p) => valueOf(p, currency) === null).length || undefined,
    next_offset: offset + limit < found.length ? offset + limit : undefined,
    payments: found.slice(offset, offset + limit).map((p) => shown(p, currency)),
  };
}

const personName = (ledger: Ledger, id = "") => ledger.connections?.people[id]?.name;
/** A repayment or refund link, from the side of the payment that shows it. */
const linkOf = (ledger: Ledger, receipt: string, { id, expense, trip, person, amount, settled }: Repayment) => ({
  link: id, type: person ? "repayment" : "refund", receipt, expense, trip: trip && ledger.trips?.[trip], person: personName(ledger, person), amount: amount / 100, settled: settled / 100,
});

export function transfers(ledger: Ledger, currency: Currency) {
  const index = paymentIndex(ledger);
  return ledgerTransfers(ledger).map((pair) => ({
    transfer: pair.id, status: transferDecision(pair, ledger.transferDecisions) ?? "needs review", linked_by_hand: pair.link ? true : undefined, confidence: pair.confidence, reasons: pair.reasons,
    from: shown(index.get(pair.debitId)!, currency), to: shown(index.get(pair.creditId)!, currency),
  }));
}

/** Everything about one payment, with each statement's own fields. */
export function paymentDetails(ledger: Ledger, id: string, currency: Currency) {
  const payment = paymentOf(ledger, id), { observations, documents, aliases } = ledger.sources;
  const connections = Object.entries(ledger.connections?.transactions ?? {});
  return {
    ...shown(payment, currency), booked_on: payment.booked_on, kind: payment.kind, category_id: payment.category_id, trip_id: payment.trip_id ?? undefined,
    person_id: payment.person_id ?? undefined, business_id: payment.business_id ?? undefined, counterparty: payment.counterparty ?? undefined,
    links: connections.flatMap(([receipt, { repayments = [] }]) => repayments.filter(({ expense }) => receipt === id || expense === id).map((link) => linkOf(ledger, receipt, link))),
    transfers: transfers(ledger, currency).filter(({ from, to }) => from.id === id || to.id === id),
    statements: Object.values(observations).filter(({ entry }) => (aliases[entry] ?? entry) === id).map(({ entry: _, seen, fieldSources: __, amount, balanceAfter, fee, original, ...fields }) => ({
      ...fields, amount: amount / 100, balance_after: balanceAfter === undefined ? undefined : balanceAfter / 100,
      fee: fee && { amount: fee.minor / 100, currency: fee.currency }, original: original && { amount: original.minor / 100, currency: original.currency },
      files: seen.map(({ document, position }) => `${documents[document].filename}, ${position}`),
    })),
  };
}

function accountBalances(ledger: Ledger, currency: Currency, source: SourceId | "") {
  const accounts = accountIndex(ledger);
  return [
    ...latestBalances(ledger).filter(({ accountId }) => !source || accounts.get(accountId)!.source === source).map(({ accountId, amount, date }) => ({
      account_id: accountId, account: accounts.get(accountId)!.label, balance: amount.minor / 100, currency: amount.currency, on: date,
      [`balance_${currency.toLowerCase()}`]: major(balanceValueIn(amount, date, currency, ledger.quotes)),
    })),
    // Investment accounts have no statements, so this is what was paid in and not their value.
    ...investmentHoldings(ledger).map((holding) => ({ account_id: holding.id, account: holding.label, paid_in: major(contributed(ledger, holding, currency, undefined, source)), currency })),
  ];
}

export const breakdownGroups = ["month", "year", "category", "country", "payee"] as const;
export const reports = ["summary", "breakdown", "months", "movers", "visits", "pace", "balances", "trips", "recurring", "people", "shared", "places", "days"] as const;
export interface ReportOptions {
  report: typeof reports[number]; period: string; currency: Currency; source: SourceId | ""; spread_yearly: boolean; net_repayments: boolean; category?: string; level: PlaceLevel; limit: number;
  group_by: typeof breakdownGroups[number][]; country?: string; exclude_trips: boolean;
}
/** One of the dashboard's cards as data. */
export function report(ledger: Ledger, { report, period: selection, currency, source, spread_yearly, net_repayments, category = "", level, limit, group_by, country, exclude_trips }: ReportOptions) {
  const period = parsePeriod(selection), basis = spread_yearly ? "allocated" : "booked", data = { netRepayments: net_repayments };
  const all = allTransactions(ledger), internal = internalTransactionIds(ledger), latest = latestDate(ledger, source);
  const fromSource = inSource(ledger, source), selected = (t: Transaction) => inPeriod(reportedOn(ledger, t), period) && fromSource(t);
  const reference = [period.to, latest].sort()[0], month = selection.length === 7 ? selection : reference.slice(0, 7);
  // Monthly series cover a year, as the dashboard's do.
  const year = selection.includes("..") ? "" : selection.slice(0, 4);
  if (!latest) throw new Error("The ledger has no payments yet.");
  const head = { report, currency, period: selection || "everything", source: source || undefined };
  const build = {
    summary() {
      const flows = cashFlows(ledger, period, currency, source, basis, data);
      const income = new Map<string, { id: string; name: string; value: number }>();
      for (const { link, to } of linksInto(flows, flowColumns.income)) income.set(to.id, { id: to.id, name: to.label, value: (income.get(to.id)?.value ?? 0) + link.value });
      return {
        income: flows.income / 100, expenses: flows.expenses / 100, net: (flows.income - flows.expenses) / 100, internal_transfers: flows.transfers / 100,
        investments: flows.links.reduce((sum, { kind, value }) => sum + (kind === "investment" ? value : 0), 0) / 100, payments_missing_rates: flows.missingRates || undefined,
        income_by_category: [...income.values()].sort(orderByAmount).map(({ id, name, value }) => ({ category_id: id, category: name, amount: value / 100 })),
        expenses_by_group: expenseGroups(flows).map(({ name, value, leaves }) => ({ group: name, amount: value / 100,
          categories: leaves.sort(orderByAmount).map(({ categoryId, name, value }) => ({ category_id: categoryId, category: name, amount: value / 100 })) })),
        top_payees: topPayees(flows, limit).map(({ name, value, transactionIds }) => ({ payee: name, amount: value / 100, payments: transactionIds.length })),
      };
    },
    breakdown() {
      const index = paymentIndex(ledger), byCategory = categoryIndex(ledger), missing = new Set<string>();
      const groups = new Map<string, { fields: Record<string, string | null>; value: number; payments: Set<string> }>();
      cashFlows(ledger, period, currency, source, basis, { ...data, onExpense(category_id, date, converted, slice, { id, label }) {
        const p = index.get(id)!;
        if (category && category_id !== category || country && (p.country ?? "none") !== country || exclude_trips && p.holiday) return;
        if (converted === undefined) return void missing.add(id);
        const add = (month: string, value: number) => {
          const all = { month: { month }, year: { year: month.slice(0, 4) }, category: { category_id, category: byCategory.get(category_id)!.name }, country: { country: p.country }, payee: { payee: p.payee ?? label } };
          const fields = Object.assign({}, ...group_by.map((by) => all[by]));
          const group = getOrAdd(groups, normalizeLabel(JSON.stringify(fields)), () => ({ fields, value: 0, payments: new Set<string>() }));
          group.value += value;
          group.payments.add(id);
        };
        if (!slice) return add(date.slice(0, 7), converted);
        // A yearly bill counts in each month it covers.
        const from = [date, period.from].sort()[1], to = [subscriptionEnd(date), period.to].sort()[0];
        for (const month of monthRange(from.slice(0, 7), to.slice(0, 7))) {
          const days = monthPeriod(month), part = subscriptionSlice(date, { from: [days.from, from].sort()[1], to: [days.to, to].sort()[0] });
          if (part) add(month, allocate(converted, part));
        }
      } });
      const time = ({ fields }: { fields: Record<string, string | null> }) => fields.month ?? fields.year ?? "";
      const rows = [...groups.values()].sort((a, b) => time(a).localeCompare(time(b)) || b.value - a.value);
      return { total: rows.reduce((sum, { value }) => sum + value, 0) / 100, payments_missing_rates: missing.size || undefined, rows_left_out: Math.max(0, rows.length - limit) || undefined,
        rows: rows.slice(0, limit).map(({ fields, value, payments }) => ({ ...fields, amount: value / 100, payments: payments.size })) };
    },
    months: () => dashboardMonths(ledger, year, latest, currency, source, basis, data).map(({ key, covered, groups, income, expenses, incomeRates, expenseRates }) => ({
      month: key, income: income / 100, expenses: expenses / 100, savings_rate: income > 0 ? Math.round(100 * (income - expenses) / income) : null,
      groups: Object.fromEntries(groups.map(({ name, value }) => [name, value / 100])), no_statements: !covered || undefined, missing_rates: !incomeRates || !expenseRates || undefined,
    })),
    movers() {
      const { issue, rows, months, cutoff } = categoryMovers(ledger, month, latest, currency, source, basis, data);
      return { month, issue, compared_with_months: months, first_days_only: cutoff,
        categories: rows.map(({ id, name, value, average, delta }) => ({ category_id: id, category: name, spent: value / 100, average: average / 100, change: delta / 100 })) };
    },
    visits() {
      const { issue, rows, compared, through } = categoryVisits(ledger, selection.includes("..") ? month : selection, latest, currency, source, basis, data);
      return { month_or_year: selection.includes("..") ? month : undefined, issue, compared_with: !compared ? undefined : year && selection.length === 4 ? String(Number(year) - 1) : `${compared} earlier months`, through,
        categories: rows.map(({ categoryId, name, value, count, average, countBefore, averageBefore }) => ({ category_id: categoryId, category: name, spent: value / 100,
          payments: count, average_price: average / 100, payments_before: countBefore === undefined ? undefined : Math.round(countBefore * 10) / 10, average_price_before: major(averageBefore) })) };
    },
    pace() {
      if (selection.length === 4) {
        const { selected, earlier, missing } = yearlyPace(selection, category, today(), ledger, currency, source, basis, data);
        return { year: selection, from: selected?.from, through: selected?.through, spent: major(selected?.values.at(-1)), issue: selected ? undefined : missing.includes(selection) ? "Exchange rates needed" : "No statement coverage",
          earlier_years: earlier.map((line) => ({ year: line.year, by_then: selected && major(spentBy(line, selected.through)), total: major(line.values.at(-1)) })), years_missing_rates: missing.length ? missing : undefined,
          month_ends: selected && monthRange(`${selection}-01`, selected.through.slice(0, 7)).map((key) => ({ month: key, spent: major(spentBy(selected, [monthPeriod(key).to, selected.through].sort()[0])) })) };
      }
      const { days, selected, previous, average } = spendingPace(month, category, today(), ledger, currency, source, basis, data);
      const through = selected.values ? selected.values.length - 1 : undefined;
      const at = (values: number[] | undefined) => values?.length && through !== undefined ? values[Math.min(through, values.length - 1)] / 100 : undefined;
      return { month, days, through_day: through, spent: at(selected.values), issue: selected.issue, previous_month_by_then: at(previous.values), previous_month_total: major(previous.values?.at(-1)),
        average_by_then: at(average), average_total: major(average.at(-1)), daily_cumulative: selected.values?.slice(1).map((value) => value / 100) };
    },
    balances() {
      const first = coverage(ledger, source).map(({ from }) => from).sort()[0]?.slice(0, 7) ?? latest.slice(0, 7);
      const from = [first, period.from.slice(0, 7)].sort()[1], to = reference.slice(0, 7);
      const { months, series } = balanceHistory(ledger, from > to ? [] : monthRange(from, to), currency, source);
      return { latest: accountBalances(ledger, currency, source), month_ends: { months, accounts: series.map(({ label, values }) => ({ account: label, balances: values.map(major) })) } };
    },
    trips: () => holidayTrips(ledger, all, internal, currency, period, source).map(({ id, name, from, to, transport, other, value, missing, transactionIds }) => ({
      trip_id: name ? id : undefined, trip: name ?? "unnamed holiday", from, to, days: daysBetween(from, to) + 1, transport: transport / 100, other: other / 100, cost: value / 100,
      missing_rates: missing || undefined, payments: transactionIds.length,
    })),
    recurring() {
      const { rows, total, missing } = recurringPayments(ledger, all.filter(fromSource), internal, currency, reference);
      return { monthly_cost: total / 100, missing_rates: missing || undefined, payments: rows.map(({ name, cadence, next, amount, price, value }) => ({
        payee: name, repeats: cadence, last_charge: amount / 100, price: price && price.currency !== currency ? { amount: price.minor / 100, currency: price.currency } : undefined, monthly_cost: value / 100, next })) };
    },
    people: () => peopleList(ledger, personTotals(ledger, currency, all.filter(selected), internal)).map(({ id, name, paid, received, transactionIds }) =>
      ({ person_id: id, person: name, paid: major(paid), received: major(received), payments: transactionIds.length })),
    shared: () => sharedRows(ledger, all.filter(selected), currency, internal).map(({ key, date, label, contributors, paid, afterRefund, cost }) =>
      ({ [key.startsWith("trip:") ? "trip_id" : "payment"]: key.replace(/^trip:(?=trip:)/, ""), date, label, repaid_by: contributors, paid: major(paid), after_refund: major(afterRefund), your_cost: major(cost) })),
    places() {
      const placed = places(ledger), totals = placeTotals(ledger, all, placed, currency, selected);
      return { level, missing_rates: totals.missing || undefined, places: groupTotals(totals.places, level, placeGroups(placeOrder(placed), level)).slice(0, limit)
        .map(({ name, place, value, trip, transactionIds, members }) => ({ place: name, country: place.country, spent: value / 100, on_trips: trip / 100, payments: transactionIds.length, towns: members })) };
    },
    days: () => [...placeDays(ledger, all.filter(fromSource), places(ledger), period, currency)].sort(([a], [b]) => b.localeCompare(a)).slice(0, limit)
      .map(([date, spots]) => ({ date, places: spots.map(({ place, value }) => ({ place: place.name, country: place.country, spent: major(value) })) })),
  }[report]();
  return Array.isArray(build) ? { ...head, rows: build } : { ...head, ...build };
}

export const itemKinds = ["categories", "people", "businesses", "trips", "places", "statement_defaults", "transfer_rules"] as const;
/** What Organize lists, with the number of payments and what each payment gets by default. */
export function items(ledger: Ledger, kind: typeof itemKinds[number], text = "") {
  const byCategory = categoryIndex(ledger), rules = ledger.annotations?.rules ?? {};
  const counts = new Map<string, number>();
  const count = (id: string | null) => { if (id) counts.set(id, (counts.get(id) ?? 0) + 1); };
  for (const p of payments(ledger)) if (!p.internal) {
    if (kind === "places") count(places(ledger).get(p.id)?.place.id ?? null);
    else for (const id of kind === "categories" ? [p.category_id] : kind === "trips" ? [p.trip_id] : [payeeFor(ledger, transactionById(ledger, p.id)!)]) count(id);
  }
  const defaults = (id: string) => Object.fromEntries(payeeDirections.flatMap((direction) => {
    const rule = payeeDefault(ledger, id, direction);
    return rule ? [[`${direction}_default`, { category: byCategory.get(rule.category)?.name, repeats: rule.cadence }]] : [];
  }));
  const rows: { id: string; name: string; [field: string]: unknown }[] = {
    categories: () => [...byCategory.values()].map(({ id, name, direction, spendingGroup, icon }) => ({ id, name, direction, spending_group: spendingGroup, icon })),
    people: () => Object.entries(ledger.connections?.people ?? {}).map(([id, { name, aliases }]) => ({ id, name, other_names: aliases, ...defaults(id) })),
    businesses: () => Object.entries(ledger.connections?.businesses ?? {}).map(([id, { name, aliases, location }]) => ({ id, name, other_names: aliases, location, ...defaults(id) })),
    trips: () => Object.entries(ledger.trips ?? {}).map(([id, name]) => ({ id, name })),
    places: () => Object.entries(ledger.places ?? {}).map(([id, { aliases, ...place }]) => ({ id, ...place, other_names: aliases })),
    statement_defaults: () => {
      const payees = Object.keys({ ...ledger.connections?.people, ...ledger.connections?.businesses });
      const known = new Set(payees.flatMap((id) => payeeDirections.map((direction) => payeeDefaultKey(id, direction))));
      const names = new Map(allTransactions(ledger).map((t) => [ruleKey(t), paymentLabel(t)]));
      return Object.entries(rules).filter(([id]) => !known.has(id)).map(([id, { category, cadence }]) => ({ id, name: names.get(id) ?? "no matching payment", category: byCategory.get(category)?.name, repeats: cadence }));
    },
    transfer_rules: () => (ledger.transferRules ?? []).map((rule) => ({ id: JSON.stringify(rule), name: rule.text, from: rule.from, to: rule.to, since: rule.since })),
  }[kind]();
  const query = fold(text.trim());
  return rows.filter((row) => !query || fold(JSON.stringify(row)).includes(query))
    .map((row) => kind === "statement_defaults" || kind === "transfer_rules" ? row : { ...row, payments: counts.get(row.id) ?? 0 });
}

const movement = (ledger: Ledger) => (e: Entry) => ({ payment: e.entry, date: reportDate(e), account: accountIndex(ledger).get(e.account)?.label ?? e.account, amount: e.amount / 100, text: e.description, formats: e.formats });
/** Imported files, what is due, and what the Sources page asks to look at. */
export function sourcesStatus(ledger: Ledger) {
  const issues = sourceIssues(ledger), accounts = accountIndex(ledger), show = movement(ledger);
  const label = (id: string) => accounts.get(id)?.label ?? id;
  return {
    due: (Object.keys(sourceLabels) as SourceId[]).flatMap((source) => {
      const plan = statementPlan(ledger, source, today());
      return plan ? [{ source, ...plan }] : [];
    }),
    files: Object.values(ledger.sources.documents).map(({ id, filename, format, generated, coverage }) => ({ id, filename, format, generated, covers: coverage.map(({ account, from, to }) => ({ account: label(account), from, to })) })),
    needs_a_look: {
      equal_payments_sharing_an_id: issues.collisions.map(({ entry, account, amount, description }) => ({ payment: entry, account: label(account), amount: amount / 100, text: description })),
      in_one_format_only: issues.gaps.map(({ entry, match, keep }) => ({ ...show(entry), possibly_the_same_as: match && show(match), join: keep && match && { keep, other: keep === entry.entry ? match.entry : entry.entry } })),
      balance_mismatches: issues.balances.map(({ account, difference, ...days }) => ({ account: label(account), ...days, off_by: difference / 100 })),
      edits_without_a_payment: issues.orphans,
    },
  };
}

export function overview(ledger: Ledger, currency: Currency) {
  const all = payments(ledger).filter(({ internal }) => !internal), { needs_a_look, due } = sourcesStatus(ledger);
  const dates = all.map(({ date }) => date).sort();
  return {
    today: today(), payments: all.length, first_payment: dates[0], last_payment: dates.at(-1), accounts: accountBalances(ledger, currency, ""),
    uncategorized_payments: all.filter(({ category_id }) => !category_id).length,
    transfers_to_review: ledgerTransfers(ledger).filter((pair) => !transferDecision(pair, ledger.transferDecisions)).length,
    payments_missing_rates: all.filter((p) => reportingCurrencies.some((currency) => valueOf(p, currency) === null)).length,
    statements_due: due.filter((plan) => plan.due), needs_a_look: Object.fromEntries(Object.entries(needs_a_look).map(([issue, rows]) => [issue, rows.length])),
    items: { categories: categoryIndex(ledger).size, people: Object.keys(ledger.connections?.people ?? {}).length, businesses: Object.keys(ledger.connections?.businesses ?? {}).length,
      trips: Object.keys(ledger.trips ?? {}).length, places: Object.keys(ledger.places ?? {}).length },
  };
}

type Table = { columns: string[]; rows: (string | number | null)[][] };
const table = <T extends Record<string, string | number | null>>(columns: (keyof T & string)[], rows: T[]): Table => ({ columns, rows: rows.map((row) => columns.map((column) => row[column])) });
const paymentColumns = [
  "id", "date", "reported_on", "booked_on", "account_id", "account", "source", "direction", "kind", "internal", "amount_minor", "currency", "value_minor", "net_minor", "fee_minor", "fee_currency",
  "original_minor", "original_currency", "linked_minor", "label", "statement_text", "counterparty", "reference", "category_id", "category", "category_from", "spending_group", "repeats", "month",
  "holiday", "trip_id", "trip", "person_id", "person", "business_id", "business", "payee", "place", "region", "country",
] as const;

/** The tables `query` can read, with payments valued in one currency. None holds bank keys, sessions or passwords. */
export const sqlTables = (ledger: Ledger, currency: Currency): Record<string, Table> => derived(ledger, `agent:tables ${currency}`, () => ({
  payments: table([...paymentColumns], payments(ledger).map(({ values, ...p }) => ({ ...p, ...values[currency] }))),
  balances: table(["account_id", "account", "source", "currency", "balance_minor", "date"], latestBalances(ledger).map(({ accountId, amount, date }) => {
    const { label, source } = accountIndex(ledger).get(accountId)!;
    return { account_id: accountId, account: label, source, currency: amount.currency, balance_minor: amount.minor, date };
  })),
  coverage: table(["account_id", "source", "first_day", "last_day"], coverage(ledger).map(({ accountId, source, from, to }) => ({ account_id: accountId, source, first_day: from, last_day: to }))),
  transfers: table(["id", "from_payment", "to_payment", "status", "confidence"], ledgerTransfers(ledger).map((pair) =>
    ({ id: pair.id, from_payment: pair.debitId, to_payment: pair.creditId, status: transferDecision(pair, ledger.transferDecisions) ?? "needs review", confidence: pair.confidence }))),
  repayments: table(["receipt", "expense", "trip_id", "person_id", "amount_minor", "settled_minor"], Object.entries(ledger.connections?.transactions ?? {}).flatMap(([receipt, { repayments = [] }]) =>
    repayments.map(({ expense, trip, person, amount, settled }) => ({ receipt, expense: expense ?? null, trip_id: trip ?? null, person_id: person ?? null, amount_minor: amount, settled_minor: settled })))),
}));
export const sqlSchema = `payments(${paymentColumns.join(", ")}); balances(account_id, account, source, currency, balance_minor, date); coverage(account_id, source, first_day, last_day); transfers(id, from_payment, to_payment, status, confidence); repayments(receipt, expense, trip_id, person_id, amount_minor, settled_minor)`;
