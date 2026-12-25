import { repaidPurchases, transactionLabel } from "./people";
import type { Ledger, SourceId, Transaction } from "./model";
import { accountIndex, allTransactions, cashFlowAmount, inSource, isPayPalFunding, principal, transactionById } from "./ledger";
import { confirmedTransactionIds, confirmedTransfers, transferTransactionIds } from "./transfers";
import { transactionValueIn } from "./fx";
import { hash } from "./identity";
import { derived, getOrAdd } from "./memo";
import { isContribution } from "./investments";
import { inPeriod, type Period } from "./period";
import { categoryIndex, groupStyle, hasHolidayLabel, normalizeLabel, reportedCategory, reportedOn, resolveAnnotation } from "./categories";
import { allocate, subscriptionSlice } from "./subscriptions";
import { shift } from "./dates";

/** The Sankey's columns, from payers on the left to payees on the right. */
export const flowColumns = { payer: 0, income: 1, account: 2, group: 3, expense: 4, payee: 5 } as const;
interface FlowNode {
  id: string;
  label: string;
  icon?: string;
  column: number;
  color?: string;
}
export interface FlowLink {
  id: string;
  from: string;
  to: string;
  value: number;
  /** Investments are savings moved to an account the statements don't cover, so they count apart from expenses. */
  kind: "income" | "expense" | "investment";
  transactionIds: string[];
  color: string;
}
export interface CashFlows {
  nodes: FlowNode[];
  links: FlowLink[];
  income: number;
  expenses: number;
  transfers: number;
  missingRates: number;
  missingExpenseRates: number;
  missingIncomeRates: number;
  missingInvestmentRates: number;
  missingTransferRates: boolean;
  /** What a payment counts for, where that isn't its whole amount: a yearly bill's share, a transfer's fee, or what repayments left. */
  allocations: Map<string, number>;
}

type ExpenseListener = (category: string, date: string, converted: number | undefined, slice: ReturnType<typeof subscriptionSlice>,
  detail: { id: string; group: string; label: string }) => void;
type FlowData = {
  /** Linked repayments and refunds reduce their purchase, on its date, instead of counting as income. */
  netRepayments?: boolean;
  onExpense?: ExpenseListener;
};

/** What a payment adds to income, or to expenses when negative. A transfer or investment counts only for its fee; `net` takes off linked repayments. */
export function countedMinor(transaction: Transaction, isInternal: boolean, net?: ReturnType<typeof repaidPurchases>) {
  const { minor } = cashFlowAmount(transaction, isInternal);
  if (!net || isInternal) return minor;
  return minor > 0 ? minor - (net.receipts.get(transaction.id) ?? 0) : Math.min(0, minor + (net.repaid.get(transaction.id) ?? 0));
}

/**
 * Cash flows of a period, kept for each ledger revision: the dashboard asks for the same months on every render.
 * The result is shared, so callers must not change it. A cached result replays its expenses to `onExpense`.
 */
export function cashFlows(
  ledger: Ledger,
  period: Period,
  currency: string,
  source: SourceId | "" = "",
  basis: "allocated" | "booked" = "allocated",
  data: FlowData = {},
): CashFlows {
  const cache = derived(ledger, "cash flows", () => new Map<string, { flows: CashFlows; expenses: Parameters<ExpenseListener>[] }>());
  const id = JSON.stringify([period.from, period.to, currency, source, basis, Boolean(data.netRepayments)]);
  const { flows, expenses } = getOrAdd(cache, id, () => {
    const expenses: Parameters<ExpenseListener>[] = [];
    return { flows: computeFlows(ledger, period, currency, source, basis, { ...data, onExpense: (...call) => expenses.push(call) }), expenses };
  });
  if (data.onExpense) for (const call of expenses) data.onExpense(...call);
  return flows;
}

function computeFlows(ledger: Ledger, period: Period, currency: string, source: SourceId | "", basis: "allocated" | "booked", data: FlowData): CashFlows {
  const transactions = allTransactions(ledger);
  const accounts = accountIndex(ledger);
  const paired = confirmedTransactionIds(ledger);
  const moved = transferTransactionIds(ledger);
  const fromSource = inSource(ledger, source);
  const selected = (transaction: Transaction) => fromSource(transaction) && inPeriod(reportedOn(ledger, transaction), period);
  const allocations = new Map<string, number>();
  const byCategory = categoryIndex(ledger);
  const nodes = new Map<string, FlowNode>();
  const links = new Map<string, FlowLink>();
  const missing = new Set<string>();
  let missingExpenseRates = 0;
  let missingIncomeRates = 0;
  let missingInvestmentRates = 0;
  let missingTransferRates = false;
  const totals = { income: 0, expense: 0, transfer: 0 };
  const net = data.netRepayments ? repaidPurchases(ledger) : undefined;
  const accountNode = (id: string): FlowNode => ({ id: `account:${id}`, label: accounts.get(id)!.label, column: flowColumns.account });

  function add(from: FlowNode, to: FlowNode, value: number, kind: FlowLink["kind"], transactionId: string, color: string) {
    if (value <= 0) return;
    nodes.set(from.id, from);
    nodes.set(to.id, to);
    const path = JSON.stringify([from.id, to.id, kind]);
    const link = getOrAdd(links, path, () => ({ id: hash(path), from: from.id, to: to.id, kind, value: 0, transactionIds: [], color }));
    link.value += value;
    link.transactionIds.push(transactionId);
  }

  function addTransfer(leg: Transaction, ids: string[], amount = Math.abs(principal(leg))) {
    const value = transactionValueIn(leg, currency, ledger.quotes, amount);
    if (value === undefined) {
      missingTransferRates = true;
      for (const id of ids) missing.add(id);
    } else totals.transfer += value;
    return value;
  }

  for (const candidate of confirmedTransfers(ledger)) {
    const debit = transactionById(ledger, candidate.debitId)!, credit = transactionById(ledger, candidate.creditId)!;
    const datedLeg = fromSource(debit) ? debit : credit;
    // A payment returned to the same account is internal but moves nothing.
    if (!selected(datedLeg) || debit.accountId === credit.accountId) continue;
    const leg = [debit, credit].find(({ amount }) => amount.currency === currency) ?? datedLeg;
    addTransfer(leg, [debit.id, credit.id]);
  }
  for (const transaction of transactions) {
    if (!isPayPalFunding(transaction) && !moved.has(transaction.id) || paired.has(transaction.id) || !selected(transaction)) continue;
    addTransfer(transaction, [transaction.id], isPayPalFunding(transaction) ? transaction.amount.minor : undefined);
  }
  // Nothing dated after the period counts, and a yearly bill spreads over at most the year after its date.
  const earliest = period.from > "0001" ? shift(period.from, -366) : "";
  for (const transaction of transactions) {
    const date = reportedOn(ledger, transaction);
    if (date > period.to || date < earliest || !fromSource(transaction)) continue;
    const { annotation } = resolveAnnotation(ledger, transaction);
    const marked = byCategory.get(annotation?.category ?? "");
    const investment = isContribution(transaction, marked?.id, moved);
    if (investment && inPeriod(date, period)) {
      // Drawn as one spending group, as savings leaving the account, so its few large payments don't crowd the categories.
      const value = addTransfer(transaction, [transaction.id], Math.max(0, -principal(transaction) - (net?.repaid.get(transaction.id) ?? 0)));
      if (value === undefined) missingInvestmentRates++;
      const { color } = byCategory.get("expense:investments")!;
      const group: FlowNode = { id: "spending:investments", label: "Investments", column: flowColumns.group, color };
      add(accountNode(transaction.accountId), group, value ?? 0, "investment", transaction.id, color);
    }
    const isInternal = investment || moved.has(transaction.id);
    const minor = countedMinor(transaction, isInternal, net);
    if (!minor) continue;
    const kind = minor > 0 ? "income" : "expense";
    const spread = basis === "allocated" && kind === "expense" && !isInternal && annotation?.cadence === "yearly";
    const slice = spread ? subscriptionSlice(date, period) : undefined;
    if (spread ? !slice : !inPeriod(date, period)) continue;

    const converted = transactionValueIn(transaction, currency, ledger.quotes, Math.abs(minor));
    const category = reportedCategory(byCategory, transaction, isInternal ? "expense:fees" : annotation?.category, kind);
    const label = isInternal ? "Transfer fees" : transactionLabel(ledger, transaction);
    const group = kind === "income" ? "" : !isInternal && hasHolidayLabel(annotation) ? "holiday" : category.spendingGroup!;
    if (kind === "expense") data.onExpense?.(category.id, date, converted, slice, { id: transaction.id, group, label });
    if (converted === undefined) {
      missing.add(transaction.id);
      if (kind === "expense") missingExpenseRates++;
      else missingIncomeRates++;
      continue;
    }
    const value = slice ? allocate(converted, slice) : converted;
    if (slice || !investment && minor !== transaction.amount.minor) allocations.set(transaction.id, value);
    const { color } = category;
    const categoryNode: FlowNode = { id: category.id, label: category.name, icon: category.icon, column: flowColumns[kind], color };
    const payee: FlowNode = { id: `${category.id}:payee:${normalizeLabel(label)}`, label, column: kind === "income" ? flowColumns.payer : flowColumns.payee };
    const account = accountNode(transaction.accountId);
    if (kind === "income") {
      add(payee, categoryNode, value, kind, transaction.id, color);
      add(categoryNode, account, value, kind, transaction.id, color);
    } else {
      const style = groupStyle(group);
      const spendingGroup: FlowNode = { id: `spending:${group}`, label: style.name, column: flowColumns.group, color: style.color };
      add(account, spendingGroup, value, kind, transaction.id, style.color);
      add(spendingGroup, categoryNode, value, kind, transaction.id, color);
      add(categoryNode, payee, value, kind, transaction.id, color);
    }
    totals[kind] += value;
  }

  return {
    nodes: [...nodes.values()], links: [...links.values()],
    income: totals.income, expenses: totals.expense, transfers: totals.transfer,
    missingRates: missing.size, missingExpenseRates, missingIncomeRates, missingInvestmentRates, missingTransferRates,
    allocations,
  };
}

export const orderByAmount = (a: { name: string; value: number }, b: { name: string; value: number }) => b.value - a.value || a.name.localeCompare(b.name);
export const groupOrder = ["spending:essential", "spending:non-essential", "spending:holiday"];
export const byGroup = (a: { id: string }, b: { id: string }) => groupOrder.indexOf(a.id) - groupOrder.indexOf(b.id);

/** The links that end in a column, with the nodes at both ends. */
export function linksInto({ nodes, links }: CashFlows, column: number) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return links.flatMap((link) => byId.get(link.to)!.column === column ? [{ link, from: byId.get(link.from)!, to: byId.get(link.to)! }] : []);
}

/**
 * The same flows with at most `limit` payers and `limit` payees, for a chart that draws each of them: past that, the
 * smallest of each category share one node, whose link still holds their payments.
 */
export function groupSmallParties(flows: CashFlows, limit = 60): CashFlows {
  const added: FlowNode[] = [], grouped = new Map<FlowLink, FlowLink | undefined>();
  for (const [column, party, category, name] of [
    [flowColumns.payer, "from", "to", "payers"], [flowColumns.payee, "to", "from", "payees"],
  ] as const) {
    const ids = new Set(flows.nodes.filter((node) => node.column === column).map(({ id }) => id));
    // Every payer and payee belongs to one category, so each has one link.
    const parties = flows.links.filter((link) => ids.has(link[party])).sort((a, b) => b.value - a.value);
    if (parties.length <= limit) continue;
    const rest = new Map<string, FlowLink[]>();
    const kept = Math.max(0, limit - new Set(parties.map((link) => link[category])).size);
    for (const link of parties.slice(kept)) getOrAdd(rest, link[category], () => []).push(link);
    for (const [id, links] of rest) {
      if (links.length < 2) continue;
      const node = { id: `${id}:other ${name}`, label: `${links.length} other ${name}`, column };
      added.push(node);
      links.forEach((link, index) => grouped.set(link, index ? undefined : { ...link, id: hash(node.id), [party]: node.id,
        value: links.reduce((sum, { value }) => sum + value, 0), transactionIds: links.flatMap(({ transactionIds }) => transactionIds) }));
    }
  }
  if (!added.length) return flows;
  const links = flows.links.flatMap((link) => grouped.has(link) ? grouped.get(link) ?? [] : [link]);
  const used = new Set(links.flatMap(({ from, to }) => [from, to]));
  return { ...flows, links, nodes: [...flows.nodes, ...added].filter(({ id }) => used.has(id)) };
}

export type Item = { id: string; name: string; color: string; value: number };
type ExpenseGroup = Item & { leaves: (Item & { categoryId: string })[] };

/** Spending groups in the order they are drawn, each with its expense categories. */
export function expenseGroups(flows: CashFlows): ExpenseGroup[] {
  const groups = new Map<string, ExpenseGroup>();
  for (const { link, from: group, to: category } of linksInto(flows, flowColumns.expense)) {
    const entry = getOrAdd(groups, group.id, () => ({ id: group.id, name: group.label, color: group.color!, value: 0, leaves: [] }));
    entry.value += link.value;
    entry.leaves.push({ id: link.id, categoryId: category.id, name: category.label, color: category.color!, value: link.value });
  }
  return [...groups.values()].sort(byGroup);
}

/** The payees paid most, across categories. */
export function topPayees(flows: CashFlows, count = 6) {
  const payees = new Map<string, { id: string; name: string; value: number; transactionIds: string[] }>();
  for (const { link, to } of linksInto(flows, flowColumns.payee)) {
    const label = normalizeLabel(to.label);
    const payee = getOrAdd(payees, label, () => ({ id: hash(label), name: to.label, value: 0, transactionIds: [] }));
    payee.value += link.value;
    payee.transactionIds.push(...link.transactionIds);
  }
  return [...payees.values()].sort(orderByAmount).slice(0, count);
}
