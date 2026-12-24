import { updateConnection } from "../src/core/people";
import { test } from "node:test";
import assert from "node:assert/strict";
import { allTransactions, transactionById } from "../src/core/ledger";
import { cashFlows, expenseGroups, groupSmallParties } from "../src/core/flows";
import { contributed, investmentHoldings } from "../src/core/investments";
import { holidayTrips, recurringPayments } from "../src/core/insights";
import { addTransferRule, confirmedTransactionIds, findTransfers, internalTransactionIds, removeTransferRule } from "../src/core/transfers";
import { merge } from "../src/core/sources";
import { validateLedger } from "../src/core/ledger-state";
import { inPeriod, monthPeriod, reportingPeriod } from "../src/core/period";
import { categories, categoryId, isPermanentCategory, removeCategory, reportedOn, resolveAnnotation, ruleKey } from "../src/core/categories";
import { subscriptionEnd } from "../src/core/subscriptions";
import { spendingPace } from "../src/core/spending-pace";
import { labelPayPal } from "../src/core/imports";
import { blob, ledger, movement, statement, fxQuote, labels } from "./fixtures";

test("high confidence transfers merge automatically and explicit separation survives validation", () => {
  const debit = movement("out", "a", -10000),
    credit = movement("in", "b", 10000);
  debit.counterpartyAccount = "CH001234567890b";
  const data = ledger([statement("debit", [debit]), statement("credit", [credit])]);
  const candidates = findTransfers(data);
  assert.equal(candidates[0].confidence, "high");
  assert.equal(confirmedTransactionIds(data).size, 2);
  const restored = validateLedger({ ...data, transferDecisions: { [candidates[0].id]: "rejected" } });
  assert.equal(confirmedTransactionIds(restored).size, 0);
});

test("a fee on the incoming transfer leg stays an expense after removing Bank fees", () => {
  const debit = { ...movement("sent", "bank", -1000), counterpartyAccount: "CH001234567890wallet" };
  const credit = { ...movement("received", "wallet", 975), fee: { minor: 25, currency: "CHF" } };
  const data = removeCategory(ledger([statement("bank", [debit]), statement("wallet", [credit])]), "expense:fees");
  const flows = cashFlows(data, monthPeriod("2026-01"), "CHF");
  assert.deepEqual([flows.transfers, flows.expenses, flows.income], [1000, 25, 0]);
  assert.deepEqual(expenseGroups(flows).map(({ id, leaves }) => [id, leaves[0].categoryId]), [["spending:non-essential", "expense:other"]]);
});
test("cash flows count a transfer once and preserve income, expenses, and embedded fees", () => {
  const debit = movement("transfer", "a", -10100),
    credit = movement("credit", "b", 10000);
  debit.fee = { minor: 100, currency: "CHF" };
  debit.counterpartyAccount = "CH001234567890b";
  const salary = movement("Salary", "a", 20000),
    purchase = movement("Shop", "b", -5000);
  purchase.kind = "payment";
  const data = ledger([
    statement("first", [salary, debit]),
    statement("second", [credit, purchase]),
  ]);
  const flows = cashFlows(data, monthPeriod("2026-01"), "CHF");
  assert.equal(flows.income, 20000);
  assert.equal(flows.expenses, 5100);
  assert.equal(flows.transfers, 10000);
  const pace = spendingPace("2026-01", "expense:fees", "2026-01-31", data, "CHF", "", "booked", {});
  assert.equal(pace.selected.values?.at(-1), 100);
  assert.equal(flows.links.reduce((sum, link) => sum + link.value, 0), 2 * flows.income + 3 * flows.expenses);
  const candidate = findTransfers(data)[0];
  const separate = cashFlows({ ...data, transferDecisions: { [candidate.id]: "rejected" } }, monthPeriod("2026-01"), "CHF");
  assert.equal(separate.income, 30000);
  assert.equal(separate.expenses, 15100);
  assert.equal(separate.transfers, 0);
});
test("investment principal transfers on the value date while its fees remain expenses", () => {
  const deposit = { ...movement("deposit", "a", -102), valuedOn: "2026-02-01", fee: { minor: 1, currency: "CHF" } };
  const fee = { ...movement("fee", "a", -12, "CHF", "fee"), valuedOn: "2026-02-01" };
  const data = ledger([statement("bank", [deposit, fee])]);
  data.annotations = labels(Object.fromEntries(allTransactions(data).map(({ id }) => [id, { category: "expense:investments", cadence: "once" }])));
  data.quotes = [fxQuote("CHF", "EUR", "0.5")];

  const flows = cashFlows(data, monthPeriod("2026-02"), "EUR");
  assert.deepEqual([flows.expenses, flows.transfers], [7, 51]);
  assert.ok(flows.nodes.some(node => node.id === "expense:fees"));
  assert.ok(!flows.nodes.some(node => node.id === "expense:investments"));
  // The principal is drawn as its own spending group, apart from expenses.
  assert.deepEqual(flows.links.filter(link => link.kind === "investment").map(({ to, value }) => [to, value]), [["spending:investments", 51]]);
  const holding = investmentHoldings(data)[0];
  assert.deepEqual([holding.contributions.map(({ id }) => id), contributed(data, holding, "EUR"), contributed(data, holding, "EUR", "2026-01-31")], [["deposit"], 51, 0]);
  assert.equal(cashFlows(data, monthPeriod("2026-01"), "EUR").transfers, 0);
  assert.equal(cashFlows(data, monthPeriod("2026-02"), "EUR", "wise").transfers, 0);
});

test("an already paired investment payment is counted once", () => {
  const deposit = { ...movement("deposit", "a", -1000), counterpartyAccount: "CH001234567890b" };
  const receipt = movement("receipt", "b", 1000);
  const data = ledger([statement("bank", [deposit]), statement("broker", [receipt])]);
  data.annotations = labels({ deposit: { category: "expense:investments", cadence: "once" } });

  const flows = cashFlows(data, monthPeriod("2026-01"), "CHF");
  assert.deepEqual([flows.income, flows.expenses, flows.transfers], [0, 0, 1000]);
});

test("cash flows respect inclusive dates, source selection, and missing conversion rates", () => {
  const row = movement("payment", "a", -100, "EUR");
  row.kind = "payment";
  const data = ledger([statement("eur", [row], { source: "intesa" })]);
  assert.equal(cashFlows(data, { from: "2026-01-06", to: "2026-01-31" }, "EUR").expenses, 0);
  assert.equal(cashFlows(data, { from: "2026-01-05", to: "2026-01-05" }, "EUR").expenses, 100);
  assert.equal(cashFlows(data, monthPeriod("2026-01"), "EUR", "ubs").expenses, 0);
  assert.equal(cashFlows(data, monthPeriod("2026-01"), "CHF").missingRates, 1);
});
test("cross-month transfers appear once across all accounts and use the selected account's date", () => {
  const debit = movement("out", "a", -10000, "EUR"),
    credit = movement("in", "b", 9400);
  debit.kind = credit.kind = "exchange";
  debit.originalAmount = { minor: 9400, currency: "CHF" };
  credit.bookedOn = "2026-02-01";
  debit.bookedOn = "2026-01-31";
  const data = ledger([
    statement("debit", [debit], { source: "revolut" }),
    statement("credit", [credit], { month: "2026-02" }),
  ]);
  assert.equal(cashFlows(data, monthPeriod("2026-01"), "CHF").transfers, 9400);
  const february = cashFlows(data, monthPeriod("2026-02"), "CHF");
  assert.equal(february.transfers, 0);
  assert.equal(february.income, 0);
  assert.equal(cashFlows(data, monthPeriod("2026-02"), "CHF", "ubs").transfers, 9400);
  assert.equal(cashFlows(data, monthPeriod("2026-02"), "EUR", "ubs").transfers, 10000);
  assert.equal(cashFlows(data, monthPeriod("2026-01"), "CHF", "ubs").transfers, 0);
  transactionById(data, credit.id)!.valuedOn = "2026-01-31";
  const revalued = { ...data };
  assert.equal(cashFlows(revalued, monthPeriod("2026-01"), "CHF").transfers, 9400);
  assert.equal(cashFlows(revalued, monthPeriod("2026-02"), "CHF").transfers, 0);
});

test("a transfer fee deducted from the credit is booked once in either reporting currency", () => {
  const debit = { ...movement("out", "a", -15000, "EUR", "exchange"), originalAmount: { minor: 14250, currency: "CHF" } };
  const credit = {
    ...movement("in", "b", 14100, "CHF", "exchange"),
    originalAmount: { minor: 15000, currency: "EUR" }, fee: { minor: 150, currency: "CHF" },
  };
  const data = ledger([statement("sold", [debit]), statement("bought", [credit])]);
  const period = monthPeriod("2026-01");
  const chf = cashFlows(data, period, "CHF");
  const eur = cashFlows(data, period, "EUR");
  assert.deepEqual([chf.income, chf.expenses, chf.transfers, chf.missingRates], [0, 150, 14250, 0]);
  assert.deepEqual([eur.income, eur.expenses, eur.transfers, eur.missingRates], [0, 158, 15000, 0]);

  const sameCurrency = ledger([
    statement("debit", [{ ...movement("debit", "a", -14250), counterpartyAccount: "CH001234567890b" }]),
    statement("credit", [{ ...movement("credit", "b", 14100), fee: credit.fee }]),
  ]);
  const same = cashFlows(sameCurrency, period, "CHF");
  assert.deepEqual([same.income, same.expenses, same.transfers], [0, 150, 14250]);
});
test("expense categories retain all individual payees and their drilldown IDs", () => {
  const rows = Array.from({ length: 20 }, (_, index) => movement(`Shop ${index}`, "a", -100 - index, "CHF", "payment"));
  const flows = cashFlows(ledger([statement("many", rows)]), monthPeriod("2026-01"), "CHF");
  const breakdown = flows.links.filter((link) => link.from === "expense:other");
  assert.equal(breakdown.length, 20);
  assert.equal(flows.expenses, rows.reduce((sum, row) => sum - row.amount.minor, 0));
  assert.equal(breakdown.flatMap((link) => link.transactionIds).length, 20);
  assert.equal(breakdown.reduce((sum, link) => sum + link.value, 0), flows.expenses);
  assert.ok(flows.nodes.some((node) => node.id === "expense:other" && node.column === 4));
});

test("periods cover months, leap years, complete years and all time", () => {
  assert.equal(monthPeriod("2024-02").to, "2024-02-29");
  assert.deepEqual(reportingPeriod("2024"), { from: "2024-01-01", to: "2024-12-31" });
  assert.deepEqual([inPeriod("2025-01-01", reportingPeriod("2024")), inPeriod("2027-12-31", reportingPeriod(""))], [false, true]);
  assert.throws(() => reportingPeriod("2024-13"));
});
test("converted transfer principal and fee each report once", () => {
  const debit = movement("out", "a", -101),
    credit = movement("in", "b", 100);
  debit.fee = { minor: 1, currency: "CHF" };
  debit.counterpartyAccount = "CH001234567890b";
  const data = ledger([statement("first", [debit]), statement("second", [credit])]);
  data.quotes = [
    {
      base: "CHF",
      quote: "EUR",
      requestedDate: "2026-01-05",
      rateDate: "2026-01-05",
      rate: "0.5",
      provider: "ECB",
    },
  ];
  const flows = cashFlows(data, monthPeriod("2026-01"), "EUR");
  assert.equal(flows.transfers, 50);
  assert.equal(flows.expenses, 1);
});

test("a manual edit overrides the payee rule, and rules key on direction, kind and a meaningful label", () => {
  const first = { ...movement("first", "a", -1000), kind: "payment" as const, description: "A Shop" };
  const repeat = { ...first, id: "repeat", bookedOn: "2026-01-06", description: "  A  SHOP  " };
  const data = ledger([statement("original", [first, repeat])]);
  const custom = categoryId("expense", "Software");
  data.annotations = labels({});
  data.annotations.categories[custom] = { name: "Software", direction: "expense" };
  data.annotations.transactions.first = { category: "expense:shopping", cadence: "once" };
  data.annotations.rules[ruleKey(first)!] = { category: custom, cadence: "yearly" };
  assert.deepEqual(allTransactions(data).map((transaction) => resolveAnnotation(data, transaction)), [
    { annotation: { category: custom, cadence: "yearly" }, automatic: true },
    { annotation: { category: "expense:shopping", cadence: "once" }, automatic: false },
  ]);
  assert.equal(ruleKey({ ...first, description: "Card payment" }), undefined);
  assert.ok(ruleKey({ ...first, kind: "transfer", description: "Transfer from Employer" }));
  assert.equal(ruleKey({ ...first, kind: "transfer", description: "Transfer from Revolut user" }), undefined);
  assert.notEqual(ruleKey(first), ruleKey({ ...first, amount: { ...first.amount, minor: 1000 } }));
});

test("payments and yearly subscriptions start on the value date", () => {
  const monthly = { ...movement("monthly", "a", -101), bookedOn: "2026-02-02", valuedOn: "2026-01-31", kind: "payment" as const };
  const yearly = { ...movement("yearly", "b", -10100), bookedOn: "2024-03-02", valuedOn: "2024-02-29", kind: "payment" as const };
  const data = ledger([statement("monthly", [monthly]), statement("yearly", [yearly])]);
  data.annotations = labels({});
  data.annotations.transactions.monthly = { category: "expense:subscriptions", cadence: "once" };
  data.annotations.transactions.yearly = { category: "expense:subscriptions", cadence: "yearly" };
  const expenses = (period: string, basis?: "booked") => cashFlows(data, reportingPeriod(period), "CHF", "", basis).expenses;
  assert.equal(subscriptionEnd(yearly.valuedOn), "2025-02-28");
  assert.deepEqual([expenses("2026-01"), expenses("2026-02"), expenses("2026-01", "booked"), expenses("2026-02", "booked")], [101, 0, 101, 0]);
  // A yearly bill spreads over the twelve months it covers, leap day included, and adds up to the whole bill.
  assert.ok(expenses("2024-02") > 0);
  assert.equal(expenses("2024") + expenses("2025"), 10100);
  assert.deepEqual([expenses(""), expenses("", "booked")], [10201, 10201]);
});

test("a recurring payment made in another month counts in the month it is for", () => {
  const rents = ["2026-07-27", "2026-09-01", "2026-09-28"].map((bookedOn) => ({ ...movement(bookedOn, "a", -1000), bookedOn }));
  const data = ledger([statement("rent", rents, { period: { from: "2026-07-01", to: "2026-09-30" } })]);
  const rent = { category: "expense:rent", cadence: "monthly" as const };
  data.annotations = labels(Object.fromEntries(rents.map(({ id }) => [id, rent])));
  data.annotations.transactions["2026-09-01"] = { ...rent, month: "2026-08" };
  validateLedger(data);
  const expenses = (month: string) => cashFlows(data, monthPeriod(month), "CHF").expenses;
  assert.deepEqual(["2026-07", "2026-08", "2026-09"].map(expenses), [1000, 1000, 1000]);
  assert.deepEqual(allTransactions(data).map((transaction) => reportedOn(data, transaction)), ["2026-09-28", "2026-08-31", "2026-07-27"]);
  const invalid = (annotation: object) => ({ ...data, annotations: labels({ "2026-09-01": { ...rent, ...annotation } }) });
  assert.throws(() => validateLedger(invalid({ month: "2026-13" })), /annotation/);
  assert.throws(() => validateLedger(invalid({ month: "2026-08", cadence: "once" })), /annotation/);
});

test("rent paid in advance counts in the month whose first day is nearest", () => {
  const paid = ["2026-06-24", "2026-07-31", "2026-09-01", "2026-09-28", "2026-12-26"];
  const data = ledger([statement("rent", paid.map((bookedOn) => ({ ...movement(bookedOn, "a", -1000), bookedOn, description: "Rent" })),
    { period: { from: "2026-06-01", to: "2026-12-31" } })]);
  const rent = { category: "expense:rent", cadence: "advance" as const };
  data.annotations = labels(Object.fromEntries(paid.map((id) => [id, rent])));
  data.annotations.transactions["2026-07-31"] = { ...rent, month: "2026-07" };
  validateLedger(data);
  assert.deepEqual(allTransactions(data).map((transaction) => reportedOn(data, transaction)).sort(),
    ["2026-07-01", "2026-07-31", "2026-09-01", "2026-10-01", "2027-01-01"]);
  const [row] = recurringPayments(data, allTransactions(data), new Set(), "CHF", "2026-12-31").rows;
  assert.deepEqual([row.cadence, row.next], ["Monthly", "2027-01-26"]);
});

test("a recurring payment shows the price its payee charges, which exchange rates don't move", () => {
  const paid = (id: string, bookedOn: string, minor: number, more = {}) => ({ ...movement(id, "a", minor, "EUR"), bookedOn, description: "Chat", ...more });
  const data = ledger([statement("chat", [paid("a", "2026-10-20", -2000), paid("b", "2026-11-20", -2000),
    paid("c", "2026-11-21", -1500, { description: "Tool", originalAmount: { minor: -1600, currency: "USD" } })], { period: { from: "2026-10-01", to: "2026-11-30" } })]);
  data.annotations = labels(Object.fromEntries(["a", "b", "c"].map((id) => [id, { category: "expense:subscriptions", cadence: "monthly" as const }])));
  data.quotes = [fxQuote("EUR", "CHF", "0.93", "2026-10-20"), fxQuote("EUR", "CHF", "0.92", "2026-11-20"), fxQuote("EUR", "CHF", "0.92", "2026-11-21")];
  const { rows } = recurringPayments(data, allTransactions(data), new Set(), "CHF", "2026-11-30");
  assert.deepEqual(rows.map(({ name, amount, price }) => [name, amount, price]),
    [["Chat", 1840, { minor: 2000, currency: "EUR" }], ["Tool", 1380, { minor: 1600, currency: "USD" }]]);
});

test("a monthly payment ends once its next charge is over a month late, as far as its statements reach", () => {
  const magazine = { ...movement("charge", "a", -900), bookedOn: "2026-03-02", description: "Magazine" };
  const refund = { ...movement("refund", "a", 400), bookedOn: "2026-05-04", description: "Magazine" };
  const listed = (to: string, reference: string) => {
    const data = ledger([statement("magazine", [magazine, refund].filter(({ bookedOn }) => bookedOn <= to), { period: { from: "2026-03-01", to } })]);
    data.annotations = labels({ charge: { category: "expense:subscriptions", cadence: "monthly" } });
    return recurringPayments(data, allTransactions(data), new Set(), "CHF", reference).rows.length;
  };
  assert.equal(listed("2026-05-31", "2026-04-30"), 1);
  assert.equal(listed("2026-05-31", "2026-05-02"), 1);
  assert.equal(listed("2026-05-31", "2026-05-31"), 0);
  // The statement that would show the next charge isn't imported yet.
  assert.equal(listed("2026-04-10", "2026-05-31"), 1);
});

test("installments of a yearly bill spread and renew together", () => {
  const installments = [["2026-01-10", -60000], ["2026-06-15", -30000]] as const;
  const data = ledger([statement("gym", installments.map(([bookedOn, minor]) => ({ ...movement(bookedOn, "a", minor), bookedOn, description: "Gym" })),
    { period: { from: "2026-01-01", to: "2026-12-31" } })]);
  const gym = { category: "expense:sports", cadence: "yearly" as const };
  data.annotations = labels({ "2026-01-10": gym, "2026-06-15": { ...gym, month: "2026-01" } });
  const expenses = (period: string, basis?: "booked") => cashFlows(data, reportingPeriod(period), "CHF", "", basis).expenses;
  assert.deepEqual([expenses("2026-01", "booked"), expenses("2026-06", "booked")], [90000, 0]);
  assert.equal(expenses("2026") + expenses("2027"), 90000);
  assert.ok(Math.abs(expenses("2026-03") - 90000 * 31 / 365) < 2);
  const [row] = recurringPayments(data, allTransactions(data), new Set(), "CHF", "2026-12-20").rows;
  assert.deepEqual([row.amount, row.next.slice(0, 7), row.transactionIds.length], [90000, "2027-01", 2]);
});

test("a spending group collects a category across accounts and preserves its drilldown", () => {
  const rows = [
    movement("first", "a", -1000),
    movement("second", "b", -2000),
    movement("third", "b", -500),
  ];
  const data = ledger([statement("a", rows.slice(0, 1)), statement("b", rows.slice(1))]);
  data.annotations = labels({});
  const custom = categoryId("expense", "Utilities");
  data.annotations.categories[custom] = { name: "Utilities", direction: "expense", spendingGroup: "essential" };
  for (const { id } of rows) data.annotations.transactions[id] = { category: id === "third" ? "expense:shopping" : custom, cadence: "once" };
  const restored = validateLedger(data);
  const flows = cashFlows(restored, monthPeriod("2026-01"), "CHF");
  const grouped = flows.links.find((link) => link.to === custom)!;
  assert.equal(grouped.from, "spending:essential");
  assert.equal(grouped.value, 3000);
  assert.deepEqual(grouped.transactionIds.slice().sort(), ["first", "second"]);
  assert.ok(flows.links.some((link) => link.from === "spending:non-essential" && link.to === "expense:shopping"));
  assert.equal(flows.expenses, 3500);
});

test("reporting uses Other after every editable expense category is deleted", () => {
  let data = ledger([statement("category-deletion", [movement("expense", "a", -1000)])]);
  for (const category of categories(data, "expense"))
    if (!isPermanentCategory(category.id)) data = removeCategory(data, category.id);
  const flow = cashFlows(data, { from: "2026-01-01", to: "2026-01-31" }, "CHF");
  assert.equal(flow.expenses, 1000);
  assert.ok(flow.nodes.some((node) => node.label === "Other"));
});

test('PayPal bank funding cancels only the funded amount while full wallet purchases and bank fees remain expenses', () => {
  const purchase={...movement('purchase','paypal:wallet:EUR',-3000,'EUR'),kind:'payment' as const};
  const funding={...movement('funding','paypal:wallet:EUR',2000,'EUR'),description:'Bonifico bancario sul conto PayPal'};
  const bank={...movement('bank','bank',-2000,'EUR'),bookedOn:'2026-01-12',description:'Pagamento ADUE PayPal',kind:'payment' as const};
  const fee={...movement('fee','bank',-80,'EUR'),bookedOn:'2026-01-12',description:'Commissioni PayPal',kind:'fee' as const};
  const original=ledger([statement('paypal',[purchase,funding], { source: 'paypal' }),statement('intesa',[bank,fee], { source: 'intesa' })]);
  const candidates=findTransfers(original);
  assert.equal(candidates.length,1);
  assert.equal(candidates[0].confidence,'high');
  const flows=cashFlows(original,monthPeriod('2026-01'),'EUR');
  assert.equal(flows.expenses,3080);
  assert.equal(flows.income,0);
  assert.equal(flows.transfers,2000);
  assert.equal(cashFlows({ ...original, transferDecisions: { [candidates[0].id]: 'rejected' } },monthPeriod('2026-01'),'EUR').expenses,5080);
  // Ledgers are replaced, never edited, so the referenced statements are a new ledger.
  const data=ledger([statement('paypal',[{ ...purchase, reference: 'PURCHASE' },{ ...funding, relatedReference: 'PURCHASE' }], { source: 'paypal' }),statement('intesa',[bank,fee], { source: 'intesa' })]);
  data.annotations=labels({});
  data.annotations.categories['custom:abc']={name:'Custom expense',direction:'expense',spendingGroup:'essential'};
  const tripId = 'trip:abc';
  data.annotations.transactions['bank']={category:'custom:abc',cadence:'yearly',description:'Bank leg only', tripId};
  const annotated = { ...data, trips: { [tripId]: 'Example trip' } };
  const enriched=labelPayPal(annotated);
  assert.equal(enriched.annotations.transactions['purchase'].category,'custom:abc');
  assert.equal(enriched.annotations.transactions['purchase'].description, undefined);
  assert.equal(enriched.annotations.transactions['purchase'].tripId, tripId);
  assert.deepEqual(enriched.annotations.transactions['bank'],data.annotations.transactions['bank']);
});

test("a transfer rule makes payments out transfers from its start day, unless a fee, a repayment link or Separate says otherwise", () => {
  const bank = (id: string, minor: number, more = {}) => ({ ...movement(id, "bank", minor, "EUR", "payment"), description: "Addebito PayPal Europe", ...more });
  const purchase = { ...movement("purchase", "paypal:wallet:EUR", -3000, "EUR", "payment"), description: "Pagamento Express Checkout" };
  const receipt = movement("receipt", "bank", 400, "EUR");
  const data = ledger([statement("wallet", [purchase], { source: "paypal" }), statement("bank", [
    bank("debit", -3000), bank("early", -500, { bookedOn: "2026-01-02" }), bank("fee", -40, { kind: "fee" }), bank("shop", -700, { description: "Grocer" }), receipt], { source: "intesa" })]);
  const january = (value: typeof data) => { const { expenses, transfers } = cashFlows(validateLedger(value), monthPeriod("2026-01"), "EUR"); return { expenses, transfers }; };
  assert.deepEqual(january(data), { expenses: 7240, transfers: 0 });
  const ruled = addTransferRule(data, { from: "intesa", to: "paypal", text: " paypal ", since: "2026-01-03" });
  assert.deepEqual(january(ruled), { expenses: 4240, transfers: 3000 });
  assert.deepEqual([...internalTransactionIds(ruled)], ["debit"]);
  assert.throws(() => addTransferRule(ruled, { from: "intesa", to: "paypal", text: "paypal", since: "2026-01-03" }), /already exists/);
  assert.throws(() => validateLedger({ ...data, transferRules: [{ from: "intesa", to: "intesa", text: "paypal", since: "2026-01-03" }] }), /Invalid transfer rule/);
  const repaid = { ...ruled, connections: { people: { "person:abc": { name: "Alex Example", aliases: [] } }, transactions: {
    receipt: { personId: "person:abc", repayments: [{ id: "a", expense: "debit", person: "person:abc", amount: 400, settled: 400 }] } } } };
  assert.equal(january(repaid).transfers, 0);
  assert.deepEqual(january(removeTransferRule(ruled, JSON.stringify(ruled.transferRules![0]))), { expenses: 7240, transfers: 0 });
  // The other side's own receipt pairs with the payment, which then counts once; separating the pair makes it spending.
  const funding = { ...movement("funding", "paypal:wallet:EUR", 3000, "EUR"), description: "Bonifico bancario sul conto PayPal" };
  const paired = { ...ruled, sources: merge(ruled.sources, blob(statement("later", [funding], { source: "paypal" }))) };
  assert.deepEqual(january(paired), { expenses: 4240, transfers: 3000 });
  assert.equal(january({ ...paired, transferDecisions: { [findTransfers(paired)[0].id]: "rejected" as const } }).expenses, 7240);
});

test("person-linked flow labels follow the editable person name", () => {
  const row = movement("person-payment", "bank", -2000);
  const data = ledger([statement("bank", [row])]);
  const key = row.id;
  data.connections = { people: { "person:abc": { name: "Alex Example", aliases: [] } }, transactions: { [key]: { personId: "person:abc" } } };
  assert.ok(cashFlows(data, monthPeriod("2026-01"), "CHF").nodes.some(node => node.label === "Alex Example"));
  const renamed = { ...data, connections: { ...data.connections, people: { "person:abc": { name: "Alex Renamed", aliases: [] } } } };
  assert.ok(cashFlows(renamed, monthPeriod("2026-01"), "CHF").nodes.some(node => node.label === "Alex Renamed"));
  const described = { ...renamed, annotations: labels({ [key]: { category: "", cadence: "once", description: "Birthday dinner" } }) };
  assert.ok(cashFlows(described, monthPeriod("2026-01"), "CHF").nodes.some(node => node.label === "Birthday dinner"));
});

test('PayPal funding stays internal without a bank statement while real receipts and purchases remain', () => {
  const funding = { ...movement('funding', 'paypal:wallet:EUR', 2000, 'EUR'), description: 'Versamento generico con carta' };
  const purchase = { ...movement('purchase', funding.accountId, -3000, 'EUR'), kind: 'payment' as const, description: 'Pagamento generico' };
  const receipt = { ...movement('receipt', funding.accountId, 1500, 'EUR'), kind: 'payment' as const, description: 'Pagamento da cellulare' };
  const refund = { ...movement('refund', funding.accountId, 500, 'EUR'), kind: 'payment' as const, description: 'Rimborso di pagamento' };
  const data = ledger([statement('paypal', [purchase, funding, receipt, refund], { source: 'paypal' })]);
  const flows = cashFlows(data, monthPeriod('2026-01'), 'EUR');
  assert.equal(flows.income, 2000);
  assert.equal(flows.expenses, 3000);
  assert.equal(flows.transfers, 2000);
  const key = funding.id;
  assert.throws(() => updateConnection(data, key, detail => ({ ...detail, repayments: [{ id: 'a', expense: 'missing', person: 'missing', amount: 100, settled: 100 }] })), /existing external transactions/);
});

test("holiday spending has its own group and flows into the original expense category", () => {
  const data = ledger([statement("holiday", [movement("home", "bank", -1000), movement("away", "bank", -2000)])]);
  data.annotations = labels({});
  for (const transaction of allTransactions(data)) {
    data.annotations.transactions[transaction.id] = { category: "expense:groceries", cadence: "once", ...(transaction.id === "away" ? { holiday: true } : {}) };
  }
  const flows = cashFlows(data, monthPeriod("2026-01"), "CHF");
  assert.equal(flows.expenses, 3000);
  assert.equal(flows.links.find(link => link.from === "spending:holiday" && link.to === "expense:groceries")?.value, 2000);
  assert.equal(flows.links.find(link => link.from === "spending:essential" && link.to === "expense:groceries")?.value, 1000);
});

test("netting out repayments reduces the purchase on its own date, even when the refund comes later", () => {
  const hotel = { ...movement("hotel", "bank", -60000, "CHF", "payment"), bookedOn: "2026-07-10" };
  const refund = { ...movement("refund", "bank", 20000, "CHF", "payment"), bookedOn: "2026-08-20" };
  const salary = { ...movement("salary", "bank", 500000, "CHF", "payment"), bookedOn: "2026-08-25" };
  const data = ledger([statement("july", [hotel], { month: "2026-07" }), statement("august", [refund, salary], { month: "2026-08" })]);
  const entries = allTransactions(data);
  data.annotations = labels({ hotel: { category: "expense:holidays", cadence: "once", tripId: "trip:a" } });
  data.trips = { "trip:a": "Spain" };
  data.connections = { people: {}, transactions: { refund: { repayments: [{ id: "r", expense: "hotel", amount: 20000, settled: 20000 }] } } };
  const flows = (month: string, netRepayments: boolean, from = data) => cashFlows(from, monthPeriod(month), "CHF", "", "allocated", { netRepayments });
  // Without netting, the refund is August income and July shows the full purchase.
  assert.deepEqual([flows("2026-07", false).expenses, flows("2026-08", false).income], [60000, 520000]);
  assert.deepEqual([flows("2026-07", true).expenses, flows("2026-08", true).income], [40000, 500000]);
  // The hotel's row in the chart's popup shows what it counts for, so that the rows add up to the total.
  assert.equal(flows("2026-07", true).allocations.get("hotel"), 40000);
  assert.equal(flows("2026-07", false).allocations.size, 0);
  // The trip list shows no income, so it always counts the hotel after its refund.
  assert.equal(holidayTrips(data, entries, new Set(), "CHF", reportingPeriod("2026"))[0].value, 40000);

  const partial = { ...data, connections: { people: {}, transactions: { refund: { repayments: [{ id: "r", expense: "hotel", amount: 12000, settled: 12000 }] } } } };
  assert.deepEqual([flows("2026-07", true, partial).expenses, flows("2026-08", true, partial).income], [48000, 508000]);
});

test("a payment categorised Holidays without a trip is holiday spending", () => {
  const data = ledger([statement("january", [movement("hotel", "bank", -5000, "CHF", "payment")])]);
  data.annotations = labels({ hotel: { category: "expense:holidays", cadence: "once" } });
  assert.deepEqual(expenseGroups(cashFlows(data, monthPeriod("2026-01"), "CHF")).map(({ id }) => id), ["spending:holiday"]);
});

test("a chart of many payees groups the smallest of each category and keeps every payment", () => {
  const shops = Array.from({ length: 12 }, (_, index) => ({ ...movement(`shop${index}`, "bank", -100 * (index + 1)), counterparty: `Shop ${index}` }));
  const data = ledger([statement("january", shops)]);
  data.annotations = labels(Object.fromEntries(shops.map(({ id }, index) => [id, { category: index % 2 ? "expense:groceries" : "expense:shopping", cadence: "once" }])));
  const flows = cashFlows(data, monthPeriod("2026-01"), "CHF");
  assert.equal(groupSmallParties(flows, 12), flows);
  const grouped = groupSmallParties(flows, 6);
  const payees = grouped.links.filter(({ to }) => to.includes(":payee:") || to.includes(":other payees"));
  assert.equal(payees.length, 6);
  assert.deepEqual(grouped.nodes.filter(({ label }) => /other payees/.test(label)).map(({ label }) => label), ["4 other payees", "4 other payees"]);
  assert.equal(payees.reduce((sum, { value }) => sum + value, 0), flows.expenses);
  assert.equal(new Set(payees.flatMap(({ transactionIds }) => transactionIds)).size, 12);
  assert.equal(new Set(grouped.links.map(({ id }) => id)).size, grouped.links.length);
});
