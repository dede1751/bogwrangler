import assert from "node:assert/strict";
import { test } from "node:test";
import { validateLedger } from "../src/core/ledger-state";
import { ruleKey } from "../src/core/categories";
import { dashboardLayout, isWidgetOptions, moveWidget, packWidgets, saveDashboard } from "../src/core/dashboard";
import { cashFlows, expenseGroups, flowColumns, topPayees } from "../src/core/flows";
import { allTransactions, balanceOn, latestBalances } from "../src/core/ledger";
import { emptyLedger } from "../src/core/model";
import { monthPeriod } from "../src/core/period";
import { spendingPace, spentBy, yearlyPace } from "../src/core/spending-pace";
import { balanceHistory, categoryMovers, categoryVisits, dashboardMonths, holidayTrips, recurringPayments, sharedRows } from "../src/core/insights";
import { monthRange } from "../src/core/dates";
import { balanceChart, recurringList, savingsRate, tripsList, visitsList } from "../src/ui/insights";
import { ensureTrip } from "../src/core/organize";
import { accountBalances, monthlySpending, paceChart, peopleCashFlow, sharedExpenses, yearPaceChart } from "../src/ui/dashboard";
import { sankey } from "../src/ui/sankey";
import { setWidgetChoice, widgetChoice } from "../src/ui/view";
import { ledger, movement, statement, labels } from "./fixtures";

test("daily balances start at an unambiguous close, ignore conflicting running values and reset at printed balances", () => {
  const row = (id: string, day: string, amount: number, after?: number) => ({
    ...movement(id, "bank", amount), bookedOn: `2026-01-${day}`,
    balanceAfter: after === undefined ? undefined : { minor: after, currency: "CHF" },
  });
  const data = ledger([statement("jan", [
    row("unknown", "01", 20), row("later", "02", -10, 90), row("earlier", "02", 50, 100),
    row("conflict", "03", 15, 900), row("printed", "05", 30, 135), row("tail", "08", -12),
  ])]);
  data.sources.balances = { "bank|2026-01-05": { amount: 0, documents: ["jan"] } };
  assert.deepEqual(["01", "02", "04", "05", "09"].map(day => balanceOn(data, "bank", `2026-01-${day}`)),
    [undefined, 90, 105, 0, -12]);
  assert.deepEqual(latestBalances(data), [{ accountId: "bank", date: "2026-01-08", amount: { minor: -12, currency: "CHF" } }]);
});

test("balance history includes a zero balance implied by a held movement", () => {
  const held = { ...movement("held", "bank", -1200), description: "Blocco conto per autorizzazione aperta", balanceAfter: { minor: 0, currency: "CHF" } };
  const data = ledger([statement("bank", [held], { opening: 1200 })]);
  data.sources.balances = {};
  assert.equal(allTransactions(data).length, 0);
  assert.equal(balanceOn(data, "bank", held.bookedOn), 0);
  assert.deepEqual(balanceHistory(data, ["2026-01"], "CHF", "").series[0]?.values, [0]);
});

test("shared expenses list repaid purchases and separate commercial refunds from contributors", () => {
  const expenses = Array.from({ length: 8 }, (_, i) => movement(`Purchase ${i}`, "bank", -10000 - i, "CHF", "payment"));
  const refund = movement("Refund", "bank", 2000, "CHF", "payment");
  const reimbursement = movement("Reimbursement", "bank", 3000, "CHF", "payment");
  const data = ledger([statement("january", [...expenses, refund, reimbursement])]);
  const entries = allTransactions(data);
  const person = "person:a";
  data.connections = {
    people: { [person]: { name: "Example Contributor", aliases: [] } },
    transactions: {
      [refund.id]: { repayments: [
        { id: "a", expense: "Purchase 0", amount: 1000, settled: 1000 },
        { id: "b", expense: "Purchase 1", amount: 1000, settled: 1000 },
      ] },
      [reimbursement.id]: { repayments: [{ id: "c", expense: "Purchase 1", person, amount: 3000, settled: 3000 }] },
    },
  };
  data.dashboard = { desktop: [{ id: "shared", width: "row", expanded: true }] };
  validateLedger(data);
  assert.deepEqual(dashboardLayout(data, "desktop"), [{ id: "shared", width: "row", expanded: true }]);
  const rows = sharedRows(data, entries, "CHF", new Set());
  // Opening the row lists the purchase with every receipt that paid part of it back.
  assert.deepEqual(rows.map(({ transactionIds }) => transactionIds.sort()), [["Purchase 1", refund.id, reimbursement.id].sort()]);
  const html = sharedExpenses(rows, "CHF", "");
  assert.equal((html.match(/<li>/g) ?? []).length, 1);
  assert.doesNotMatch(html, /Purchase 0/);
  assert.match(html, /aria-label="Purchase 1 · With Example Contributor · You paid CHF\s100\.01 · Refunded −CHF\s10\.00 · Repaid to you −CHF\s30\.00 · Your cost CHF\s60\.01"/);
  assert.doesNotMatch(html.replace(/(?:data-tooltip|aria-label)="[^"]*"/g, ""), /Example Contributor/);
});

test("recurring payments list only payments marked monthly or yearly", () => {
  const bill = (date: string, id = date, amount = -1200, counterparty = "Example service") => ({
    ...movement(id, "bank", amount, "CHF", "payment"), bookedOn: date, counterparty,
  });
  const months = ["2025-09-30", "2025-10-31", "2025-11-30", "2025-12-31", "2026-01-31"];
  const data = ledger([
    ...months.map(date => statement(date, [bill(date), bill(date, `shop-${date}`, -800, "Example shop")], { month: date.slice(0, 7) })),
    statement("february", [bill("2026-02-10", "yearly", -24000), bill("2026-02-24", "extra", -4000), bill("2026-02-28")], { month: "2026-02" }),
  ]);
  const entries = allTransactions(data);
  const rule = ruleKey(entries.find((transaction) => transaction.id === "2026-02-28")!)!;
  data.annotations = { categories: {}, rules: { [rule]: { category: "expense:subscriptions", cadence: "monthly" } }, transactions: {
    yearly: { category: "expense:subscriptions", cadence: "yearly" },
    extra: { category: "expense:shopping", cadence: "once" },
  } };
  const result = (date: string) => recurringPayments(data, entries, new Set(), "CHF", date).rows;
  // The shop charges the same amount every month but is not marked, so it is left out.
  assert.deepEqual(result("2026-02-25").map(({ name, cadence, next, value }) => [name, cadence, next, value]),
    [["Example service", "Yearly", "2027-02-10", 2000], ["Example service", "Monthly", "2026-02-28", 1200]]);
  const monthly = result("2026-02-28").find(({ cadence }) => cadence === "Monthly")!;
  assert.equal(monthly.next, "2026-03-28");
  assert.deepEqual([...monthly.transactionIds].sort(), ["2025-10-31", "2025-11-30", "2025-12-31", "2026-01-31", "2026-02-28"]);
  assert.deepEqual(result("2026-08-31").map(({ cadence }) => cadence), ["Yearly"]);
});

test("named trips include advance bookings across years, count them once, and count fuel as transport", () => {
  const flight = { ...movement("flight", "bank", -25000, "CHF", "payment"), bookedOn: "2025-12-10" };
  const hotel = { ...movement("hotel", "travel-card", -45000, "CHF", "payment"), bookedOn: "2026-08-02" };
  const extra = { ...movement("other trip", "bank", -5000, "CHF", "payment"), bookedOn: "2026-08-03" };
  const fuel = { ...movement("fuel", "travel-card", -3000, "CHF", "payment"), bookedOn: "2026-08-02" };
  const [data, tripId] = ensureTrip(ledger([
    statement("december", [flight], { month: "2025-12" }),
    statement("travel", [hotel, fuel], { month: "2026-08", source: "revolut" }),
    statement("august", [extra], { month: "2026-08" }),
  ]), "Spain");
  assert.equal(ensureTrip(data, " spain ")[1], tripId);
  const entries = allTransactions(data);
  data.annotations = labels(Object.fromEntries(entries.map((transaction) => [transaction.id, { category: { flight: "expense:transport", fuel: "expense:fuel" }[transaction.id] ?? "", cadence: "once",
      ...(transaction.id === extra.id ? { holiday: true } : { tripId }) },
  ])));
  assert.doesNotThrow(() => validateLedger(data));
  const trips = holidayTrips(data, entries, new Set(), "CHF", { from: "2026-01-01", to: "2026-12-31" });
  assert.equal(trips.length, 2);
  const trip = trips.find(item => item.id === tripId)!;
  assert.deepEqual([trip.name, trip.transport, trip.value, trip.transactionIds], ["Spain", 28000, 73000, ["flight", "fuel", "hotel"]]);
  assert.deepEqual(holidayTrips(data, entries, new Set(), "CHF", monthPeriod("2025-12")), []);
  assert.equal(holidayTrips(data, entries, new Set(), "CHF", monthPeriod("2026-08"), "ubs")
    .find(item => item.id === tripId)?.value, 25000);
  assert.equal(expenseGroups(cashFlows(data, monthPeriod("2025-12"), "CHF"))[0].id, "spending:holiday");
});

test("treemap amounts match cash-flow expenses and distinguish holiday copies of the same category", () => {
  const regular = movement("regular", "bank", -1000, "CHF", "payment");
  const holiday = movement("holiday", "bank", -2000, "CHF", "payment");
  const data = ledger([statement("january", [regular, holiday])]);
  data.annotations = labels({
    regular: { category: "expense:eating-out", cadence: "once" },
    holiday: { category: "expense:eating-out", cadence: "once", holiday: true },
  });
  const flows = cashFlows(data, monthPeriod("2026-01"), "CHF");
  const groups = expenseGroups(flows);
  assert.equal(groups.reduce((total, group) => total + group.value, 0), flows.expenses);
  assert.deepEqual(groups.map(g => [g.id, g.value]).sort(), [
    ["spending:holiday", 2000], ["spending:non-essential", 1000],
  ]);
  for (const group of groups) {
    assert.equal(group.leaves[0].name, "Eating out");
    const link = flows.links.find(link => link.id === group.leaves[0].id)!;
    assert.deepEqual(link.transactionIds, [group.id.endsWith("holiday") ? "holiday" : "regular"]);
  }
});

test("monthly spending distinguishes uncovered months and missing exchange rates", () => {
  const march = statement("march", [
    { ...movement("bill", "bank", -1000, "EUR", "payment"), bookedOn: "2026-03-05" },
  ], { month: "2026-03" });
  const data = ledger([march]);
  const html = monthlySpending(dashboardMonths(data, "2026", "2026-03-31", "CHF", "", "booked", undefined), "2026", "CHF");
  assert.match(html, /Jan 2026 · No statement data/);
  assert.match(html, /Mar 2026 · Exchange rates needed/);
  assert.doesNotMatch(html, /Apr 2026|trend-stack/);
});

test("dashboard layouts keep each profile's order, widths and expanded lists, and reject invalid placements", () => {
  const desktop = [{ id: "sankey", width: "row" }, { id: "expenses", width: "column" }, { id: "trips", width: "wide", expanded: true }] as const;
  const current = validateLedger({ ...emptyLedger(), dashboard: { mobile: [{ id: "expenses", width: "row" }], desktop: [...desktop] } });
  assert.deepEqual(dashboardLayout(current, "desktop"), desktop);
  assert.deepEqual(dashboardLayout(current, "mobile"), [{ id: "expenses", width: "row" }]);
  const moved = moveWidget(dashboardLayout(current, "desktop"), "sankey", "trips");
  assert.deepEqual(moved.map(({ id }) => id), ["expenses", "trips", "sankey"]);
  const saved = saveDashboard(current, { changes: { desktop: moved }, options: {} });
  assert.deepEqual(validateLedger(saved).dashboard, { ...current.dashboard, desktop: moved });
  const invalid = [
    [{ id: "sankey", width: "row" }, { id: "sankey", width: "row" }],
    [{ id: "other", width: "row" }],
    [{ id: "sankey", width: "half" }],
    [{ id: "sankey", width: "row", expanded: true }],
    ["sankey"],
  ];
  for (const layout of invalid) assert.throws(() => validateLedger({ ...current, dashboard: { desktop: layout } }));
});

test("dashboard packs shorter columns independently and makes room for full-width widgets", () => {
  const { positions, height } = packWidgets([
    { width: "column", height: 90 },
    { width: "column", height: 250 },
    { width: "column", height: 100 },
    { width: "column", height: 40 },
    { width: "row", height: 100 },
    { width: "column", height: 70 },
    { width: "column", height: 90 },
  ], 12);
  assert.deepEqual(positions.map(({ column, top }) => [column, top]),
    [[0, 0], [1, 0], [0, 102], [0, 214], [0, 266], [0, 378], [1, 378]]);
  assert.equal(height, 468);
});

test("three-column dashboards pack thirds, two-column widgets, and full rows without overlap", () => {
  const widgets = [
    { width: "row", height: 60 },
    { width: "column", height: 300 },
    { width: "column", height: 200 },
    { width: "column", height: 250 },
    { width: "wide", height: 400 },
    { width: "column", height: 100 },
    { width: "column", height: 150 },
  ] as const;
  const { positions, height } = packWidgets([...widgets], 10, 3);
  assert.deepEqual(positions.map(({ column, span, top }) => [column, span, top]),
    [[0, 3, 0], [0, 1, 70], [1, 1, 70], [2, 1, 70], [1, 2, 330], [0, 1, 380], [0, 1, 490]]);
  assert.equal(height, 730);
  // A wide widget fills the whole width of a two-column grid.
  assert.deepEqual(packWidgets([{ width: "wide", height: 50 }, { width: "column", height: 50 }], 10).positions
    .map(({ column, span, top }) => [column, span, top]), [[0, 2, 0], [0, 1, 60]]);
});

test("charts in a full row stretch to its tallest card, while lists and partly filled rows keep their height", () => {
  const pack = (sankey: number) => packWidgets([
    { width: "column", height: 526, stretch: true },
    { width: "wide", height: sankey, stretch: true },
    { width: "column", height: 335, stretch: true },
    { width: "column", height: 229 },
    { width: "column", height: 300, stretch: true },
    { width: "column", height: 100, stretch: true },
  ], 12, 3);
  for (const sankey of [439, 727]) {
    const { positions } = pack(sankey);
    const row = Math.max(526, sankey) + 12;
    assert.deepEqual(positions.map(({ top, height }) => [top, height]),
      // The last card stacks under the list, and the cards beside them extend to end level with it.
      [[0, row - 12], [0, row - 12], [row, 341], [row, 229], [row, 341], [row + 241, 100]]);
  }
});

test("desktop layouts default to a three-column arrangement, and phones to full rows", () => {
  assert.ok(dashboardLayout({}, "mobile").every(({ width }) => width === "row"));
  assert.deepEqual(dashboardLayout({}, "desktop").map(({ id, width }) => `${id}:${width}`).slice(0, 8), [
    "summary:row", "sunburst:column", "sankey:wide", "monthly:column", "savings:column", "recurring:column", "pace:column", "history:wide",
  ]);
});

test("the comparison flags missing income rates while expense-only widgets still show spending", () => {
  const income = movement("income", "income-bank", 3000, "EUR", "payment");
  const expense = movement("expense", "bank", -1000, "CHF", "payment");
  const data = ledger([statement("eur", [income]), statement("chf", [expense])]);
  const months = dashboardMonths(data, "2026", "2026-01-31", "CHF", "", "booked", undefined);
  assert.match(monthlySpending(months, "2026", "CHF"), /aria-label="Jan 2026 · [^"]*Spent CHF\s10\.00"/);
  assert.match(monthlySpending(months, "2026", "CHF", true), /Jan 2026 · Exchange rates needed/);
});

test("yearly allocations alone do not turn an uncovered month into a complete comparison", () => {
  const insurance = movement("insurance", "bank", -12000, "CHF", "payment");
  const data = ledger([statement("january", [insurance])]);
  data.annotations = labels({
    insurance: { category: "expense:insurance", cadence: "yearly" },
  });
  const months = dashboardMonths(data, "2026", "2026-02-28", "CHF", "", "allocated", undefined);
  assert.ok(months[1].expenses > 0);
  assert.match(monthlySpending(months, "2026", "CHF", true), /Feb 2026 · No statement data/);
});

test("spending pace uses value dates and reconciles to the filtered cash-flow total, including yearly bills", () => {
  const bill = { ...movement("bill", "bank", -12002, "CHF", "payment"), valuedOn: "2026-01-03" };
  const purchase = { ...movement("purchase", "bank", -800, "CHF", "payment"), valuedOn: "2026-02-02", bookedOn: "2026-03-01" };
  const missing = { ...movement("missing", "bank-eur", -1000, "EUR", "payment"), bookedOn: "2026-02-01" };
  const data = ledger([
    statement("january", [bill]),
    statement("february", [purchase], { month: "2026-02" }),
    statement("euro", [missing], { month: "2026-02" }),
  ]);
  data.annotations = labels(Object.fromEntries(allTransactions(data)
    .filter((transaction) => transaction.id !== "missing").map((transaction) => [transaction.id, { category: "expense:insurance", cadence: transaction.id === "bill" ? "yearly" : "once" }])));
  const result = spendingPace("2026-02", "expense:insurance", "2026-03-01", data, "CHF", "", "allocated", {});
  assert.equal(result.days, 28);
  assert.equal(result.historyCount, 1);
  assert.equal(result.selected.values?.length, 29);
  assert.ok(result.selected.values![2] - result.selected.values![1] >= 800);
  assert.deepEqual(result.previous.values?.slice(0, 3), [0, 0, 0]);
  assert.deepEqual(result.average, result.previous.values?.slice(0, 29));
  assert.equal(result.selected.values?.at(-1), cashFlows(data, monthPeriod("2026-02"), "CHF").expenses);
  assert.equal(spendingPace("2026-02", "", "2026-03-01", data, "CHF", "", "allocated", {}).selected.issue, "Exchange rates needed");
});

test("spending pace stops at the first statement gap and averages only complete prior months", () => {
  const month = (month: string) => statement(month, [], { month, accountId: "bank" });
  const split = (id: string, from: string, to: string) => statement(id, [], { accountId: "bank", period: { from, to } });
  const data = ledger([
    month("2025-12"),
    split("2026-01", "2026-01-01", "2026-01-30"),
    split("2026-02", "2026-02-01", "2026-02-14"),
    split("feb-late", "2026-02-15", "2026-02-28"),
    split("2026-03", "2026-03-01", "2026-03-10"),
    split("mar-late", "2026-03-12", "2026-03-31"),
  ]);
  const result = spendingPace("2026-03", "", "2026-03-20", data, "CHF", "", "booked", {});
  assert.equal(result.selected.values?.length, 11);
  assert.equal(result.previous.values?.length, 29);
  assert.equal(result.historyCount, 2);
  assert.equal(result.average.length, 32);
  assert.match(paceChart(result, "CHF"), /Through 10 Mar<\/span>/);
});

test("pace compares spending through the same day of previous months", () => {
  const chart = paceChart({
    days: 31, selected: { key: "2026-03", values: [0, 120] },
    previous: { key: "2026-02", values: [0, 100, 400] }, historyCount: 1, average: [0, 100, 400],
  }, "CHF");
  assert.match(chart, /Through 1 Mar · 20% above avg/);
});

const yearStatement = (year: string, amounts: [day: string, minor: number][], from = "01-01", to = "12-31") =>
  statement(year, amounts.map(([day, minor]) => ({ ...movement(`${year}-${day}`, "bank", minor, "CHF", "payment"), bookedOn: `${year}-${day}` })),
    { accountId: "bank", period: { from: `${year}-${from}`, to: `${year}-${to}` } });

test("a year's pace is drawn beside each earlier year that statements cover completely, on the same day", () => {
  const data = ledger([
    yearStatement("2023", [["08-01", -9000]], "04-01"),
    yearStatement("2024", [["02-29", -1000], ["12-01", -5000]]),
    yearStatement("2025", [["02-28", -2000], ["03-01", -500]]),
    yearStatement("2026", [["02-28", -3000]], "01-01", "03-10"),
  ]);
  const pace = (year: string) => yearlyPace(year, "", "2026-03-05", data, "CHF", "", "booked", {});
  const { selected, earlier } = pace("2026");
  assert.equal(selected?.through, "2026-03-05");
  assert.deepEqual(earlier.map(({ year }) => year), ["2025", "2024"]);
  assert.deepEqual(earlier.map((line) => spentBy(line, "2026-03-05")), [2500, 1000]);
  assert.equal(spentBy(earlier[1], "2026-02-28"), 0);
  const chart = yearPaceChart(pace("2026"), "CHF");
  assert.match(chart, /Through 5 Mar · 20% above 2025/);
  for (const year of ["2024", "2025", "2026"]) assert.match(chart, new RegExp(`class="year-label[^>]*>${year}<`));
  assert.doesNotMatch(chart, /Avg\.|2023/);
  // The first year of the ledger is drawn from its first statement, and has nothing to compare with.
  assert.match(yearPaceChart(pace("2023"), "CHF"), /<span>From 1 Apr<\/span>/);
  assert.match(yearPaceChart(pace("2025"), "CHF"), /Full year · 58% below 2024/);
  assert.match(yearPaceChart(pace("2022"), "CHF"), /No statement coverage/);
});

test("visits and prices compare one-off payments with the same days of the year before", () => {
  const data = ledger([
    yearStatement("2025", [["01-10", -1000], ["02-10", -1000], ["06-10", -9000]]),
    yearStatement("2026", [["01-10", -1500], ["01-20", -1500], ["02-10", -1500], ["02-11", -70000]], "01-01", "02-20"),
  ]);
  const eating = { category: "expense:eating-out", cadence: "once" as const };
  data.annotations = labels(Object.fromEntries(allTransactions(data).map(({ id }) => [id, id === "2026-02-11" ? { category: "expense:rent", cadence: "monthly" as const } : eating])));
  const result = categoryVisits(data, "2026", "2026-02-20", "CHF", "", "allocated", {});
  assert.deepEqual(result.rows.map(({ categoryId, count, average, countBefore, averageBefore, value }) => [categoryId, count, average, countBefore, averageBefore, value]),
    [["expense:eating-out", 3, 1500, 2, 1000, 4500]]);
  const html = visitsList(result, "2026", "CHF", "");
  assert.match(html, /2026 vs 2025 · to 20 Feb/);
  assert.match(html, /2 → 3 visits<\/span><span>\+50%/);
  assert.match(html, /10\.00 → 15\.00 each<\/span><span>\+50%/);
  // 2024 has no statements, so 2025 stands alone.
  assert.equal(categoryVisits(data, "2025", "2026-02-20", "CHF", "", "allocated", {}).rows[0].countBefore, undefined);
  const february = categoryVisits(data, "2026-02", "2026-02-20", "CHF", "", "allocated", {});
  assert.equal(february.compared, 3);
  assert.deepEqual([february.rows[0].count, february.rows[0].countBefore], [1, 2 / 3]);
});

test("savings bars use the full positive scale unless spending exceeds income", () => {
  const month = { key: "2026-01", income: 1000, expenses: 500, covered: true, groups: [], expenseRates: true, incomeRates: true };
  const positive = savingsRate([month], month.key, "CHF");
  assert.match(positive, /bottom:0;height:50%/);
  assert.doesNotMatch(positive, /Overspent/);
  const mixed = savingsRate([month, { ...month, key: "2026-02", expenses: 1500 }], month.key, "CHF");
  assert.match(mixed, /bottom:50%;height:25%/);
  assert.match(mixed, /top:50%;height:25%/);
  assert.match(mixed, /Overspent/);
});

test("a month without income isn't drawn as missing data, and a clamped loss says so on the axis", () => {
  const month = { key: "2026-01", income: 1000, expenses: 500, covered: true, groups: [], expenseRates: true, incomeRates: true };
  const chart = (other: object, selected = "2026-02") => savingsRate([month, { ...month, key: "2026-02", ...other }], selected, "CHF");
  assert.match(chart({ income: 0 }), /Feb · <strong>No income<\/strong>/);
  assert.doesNotMatch(chart({ income: 0 }), /trend-unknown/);
  assert.match(chart({ covered: false }), /trend-unknown">–/);
  assert.match(chart({ expenses: 1500 }), /<span>−100%<\/span>/);
  assert.match(chart({ expenses: 9000 }), /Feb · <strong>−800%<\/strong>[\s\S]*<span>≤ −100%<\/span>/);
});

test("an account keeps its colour whichever balances the chart shows, and long histories name their years", () => {
  const data = ledger([
    statement("small", [movement("a", "bank", 500)]), statement("large", [movement("b", "wallet", 90000)]),
    statement("tiny", [movement("c", "purse", 1)]),
  ]);
  const color = (html: string, label: string) => html.match(new RegExp(`--series:(#\\w+)"></i>${label}<`))?.[1];
  const series = (...ids: string[]) => {
    const history = balanceHistory(data, monthRange("2024-02", "2026-01"), "CHF", "");
    return balanceChart({ ...history, series: history.series.filter(({ id }) => ids.includes(id)) }, "CHF", "");
  };
  const [small, large, tiny] = ["bank", "wallet", "purse"].map((id) => balanceHistory(data, ["2026-01"], "CHF", "").series.find((row) => row.id === id)!.label);
  const all = series("bank", "wallet", "purse");
  assert.ok(color(all, large));
  assert.equal(color(all, large), color(series("wallet"), large));
  assert.notEqual(color(series("bank"), small), color(all, large));
  // An account too small to see has no legend entry.
  assert.equal(color(all, tiny), undefined);
  assert.match(all, /aria-hidden="true">2025<\/span>[\s\S]*aria-hidden="true">Oct<\/span>/);
  assert.doesNotMatch(all, /aria-hidden="true">Jan<\/span>/);
});

test("a bar has no sliver for money that never moved, and a purchase paid back in full costs nothing", () => {
  const people = peopleCashFlow([{ id: "a", name: "Ann", paid: 5000, received: 0, transactionIds: [] }] as never, "CHF", "");
  assert.match(people, /class="amount-expense" style="flex:5000"/);
  assert.doesNotMatch(people, /class="amount-income" style/);
  const trip = { id: "t", name: "Sevilla", from: "2026-01-02", to: "2026-01-04", transport: 0, other: 900, value: 900, missing: false, transactionIds: ["x"] };
  assert.doesNotMatch(tripsList([trip], "CHF", "").replace(/data-tooltip="[^"]*"/g, ""), /width:0%/);
  const shared = sharedExpenses([{ key: "k", id: "k", name: "Dinner", label: "Dinner", date: "2026-01-03", contributors: "Ann", paid: 900, afterRefund: 900, cost: 0, value: 0, transactionIds: [] }], "CHF", "");
  assert.match(shared, /<strong>—<\/strong>/);
});

test("top payees combine categories and leave investment principal out of the ranking", () => {
  const shop = { ...movement("shop", "bank", -400, "CHF", "payment"), counterparty: "Corner shop" };
  const dinner = { ...movement("dinner", "bank", -600, "CHF", "payment"), counterparty: "CORNER SHOP" };
  const investment = { ...movement("deposit", "bank", -5000), counterparty: "Broker" };
  const data = ledger([statement("january", [shop, dinner, investment])]);
  data.annotations = labels({
    [shop.id]: { category: "expense:shopping", cadence: "once" },
    [dinner.id]: { category: "expense:eating-out", cadence: "once" },
    [investment.id]: { category: "expense:investments", cadence: "once" },
  });
  const payees = topPayees(cashFlows(data, monthPeriod("2026-01"), "CHF"));
  assert.equal(payees.length, 1);
  assert.equal(payees[0].value, 1000);
  assert.deepEqual(payees[0].transactionIds.sort(), ["dinner", "shop"]);
});

test("an investment account without statements shows what was paid into it as a balance", () => {
  const investment = { ...movement("deposit", "bank", -5000), counterparty: "Broker" };
  const data = ledger([statement("january", [investment])]);
  data.annotations = labels({ deposit: { category: "expense:investments", cadence: "once" } });
  const html = accountBalances(data, "CHF", "", new Map());
  assert.match(html, /Broker<small class="row-tag investment-tag">Investment<\/small><\/span><strong>CHF\s50\.00/);
  const history = balanceHistory(data, ["2025-12", "2026-01"], "CHF", "");
  assert.deepEqual(history.series.find(({ label }) => label === "Broker")?.values, [0, 5000]);
});

test("a card that mostly fits beside a tall card stacks there instead of stretching its neighbour", () => {
  const pack = (next: number) => packWidgets([
    { width: "column", height: 250, stretch: true },
    { width: "wide", height: 600, stretch: true },
    { width: "column", height: next },
    { width: "wide", height: 100 },
  ], 10, 3).positions.map(({ column, top, height }) => [column, top, height]);
  assert.deepEqual(pack(300), [[0, 0, 250], [1, 0, 600], [0, 260, 300], [0, 610, 100]]);
  // A taller stack stretches the card beside it so both end level.
  assert.deepEqual(pack(380).slice(0, 3), [[0, 0, 250], [1, 0, 640], [0, 260, 380]]);
  // Too tall to mostly fit: the short card stretches and the row stays level.
  assert.deepEqual(pack(500).slice(0, 3), [[0, 0, 600], [1, 0, 600], [0, 610, 500]]);
});

test("a wide cash flow chart is as high for a few categories as for a year's worth, so the cards after it stay put", () => {
  const height = (categories: number, tall = true) => {
    const nodes = [{ id: "group", label: "Essentials", column: flowColumns.group },
      ...Array.from({ length: categories }, (_, index) => ({ id: `c${index}`, label: `Category ${index}`, column: flowColumns.expense }))];
    const links = nodes.slice(1).map(({ id }) => ({ id, from: "group", to: id, value: 1000, color: "red", transactionIds: [id] }));
    const html = sankey({ nodes, links, income: 0, expenses: categories * 1000 } as unknown as Parameters<typeof sankey>[0], "CHF", "", true, false, tall);
    return Number(/viewBox="0 0 960 ([\d.]+)"/.exec(html)![1]);
  };
  assert.equal(height(3), height(25));
  assert.ok(height(3, false) < height(25, false));
  // At three columns the card under the sunburst stacks there, whatever the period.
  const pack = (categories: number) => packWidgets([
    { width: "column", height: 506, stretch: true },
    { width: "wide", height: 63 + Math.round(height(categories) * 0.93), stretch: true },
    { width: "column", height: 343, stretch: true },
    { width: "column", height: 343, stretch: true },
  ], 12, 3).positions;
  assert.deepEqual(pack(3), pack(25));
  assert.equal(pack(3)[2].top, 518);
});

test("in two columns, the next narrow card fills the hole beside a card that a wide one follows", () => {
  const pack = (next: number, fill = true, columns = 2) => packWidgets([
    { width: "column", height: 500, stretch: true },
    { width: "wide", height: 400, stretch: true },
    { width: "column", height: next, stretch: true },
    { width: "column", height: 200 },
  ], 10, columns, fill).positions.map(({ column, top, height }) => [column, top, height]);
  assert.deepEqual(pack(300), [[0, 0, 500], [0, 510, 400], [1, 0, 500], [0, 920, 200]]);
  // A little too tall: the wide card moves down, and the first card grows to end level.
  assert.deepEqual(pack(540), [[0, 0, 540], [0, 550, 400], [1, 0, 540], [0, 960, 200]]);
  // Far too tall for the hole, or in the editor: everything keeps the saved order.
  assert.deepEqual(pack(700).slice(2), [[0, 920, 700], [1, 920, 200]]);
  assert.deepEqual(pack(300, false).slice(2), [[0, 920, 300], [1, 920, 200]]);
  assert.deepEqual(pack(300, true, 3), pack(300, false, 3));
});

test("card variants come from browsing, then the layout's saved default, then the built-in default", () => {
  const base = { ...emptyLedger(), dashboardOptions: { desktop: { sunburst: "income", calendar: "country" } } };
  const state = { ledger: base, compactChart: false } as Parameters<typeof widgetChoice>[0];
  assert.equal(widgetChoice(state, "sunburst"), "income");
  assert.equal(widgetChoice({ ...state, compactChart: true }, "sunburst"), "expense");
  setWidgetChoice(state, "sunburst", "expense");
  assert.equal(widgetChoice(state, "sunburst"), "expense");
  // In the layout editor, choices go to the edited profile's defaults, not to the browsing choices.
  const editing = { ...state, choices: undefined, dashboardEdit: { profile: "desktop" as const, changes: {}, options: {} } };
  assert.equal(widgetChoice(editing, "calendar"), "country");
  setWidgetChoice(editing, "calendar", "region");
  assert.deepEqual(editing.dashboardEdit.options, { desktop: { calendar: "region" } });
  assert.equal(editing.choices, undefined);
  assert.ok(isWidgetOptions({ mobile: { places: "area", pace: "expense:groceries" } }));
  assert.ok(!isWidgetOptions({ desktop: { sunburst: "sideways" } }));
  assert.ok(!isWidgetOptions({ desktop: { monthly: "x" } }));
});

test("recurring payments count payees whose latest charge needs an exchange rate", () => {
  const data = ledger([statement("chf", [movement("cloud", "bank", -1000, "CHF", "payment")]), statement("eur", [movement("gym", "bank-eur", -3000, "EUR", "payment")])]);
  data.annotations = labels({
    cloud: { category: "expense:subscriptions", cadence: "monthly" }, gym: { category: "expense:sports", cadence: "monthly" },
  });
  const result = recurringPayments(data, allTransactions(data), new Set(), "CHF", "2026-01-31");
  assert.deepEqual([result.rows.map(({ name }) => name), result.missing], [["cloud"], 1]);
  assert.match(recurringList(result, "2026-01-31", "CHF", ""), /some need exchange rates/);
  assert.match(recurringList({ rows: [], total: 0, missing: 1 }, "2026-01-31", "CHF", ""), /Exchange rates needed/);
});

test("a trip's date range shows once in its card when it is also the trip's name", () => {
  const trip = { id: "t", from: "2026-01-05", to: "2026-01-08", transport: 0, other: 100, value: 100, missing: false, transactionIds: ["a"] };
  assert.match(tripsList([{ ...trip, name: "5–8 Jan 2026" }], "CHF", ""), /&quot;sub&quot;:&quot;1 payment&quot;/);
  assert.match(tripsList([{ ...trip, name: "Spain" }], "CHF", ""), /&quot;sub&quot;:&quot;5–8 Jan 2026 · 1 payment&quot;/);
});

test("category movers count the same months with statements as monthly spending", () => {
  const february = { ...movement("february", "bank", -2000, "CHF", "payment"), bookedOn: "2026-02-10" };
  const march = { ...movement("march", "bank", -3000, "CHF", "payment"), bookedOn: "2026-03-10" };
  // The file covers March only but lists a February payment, so February has statement data.
  const data = ledger([statement("march", [february, march], { month: "2026-03" })]);
  assert.deepEqual(dashboardMonths(data, "2026", "2026-03-31", "CHF", "", "booked", undefined).map(({ covered }) => covered), [false, true, true]);
  assert.equal(categoryMovers(data, "2026-03", "2026-03-31", "CHF", "", "booked", undefined).months, 1);
  assert.deepEqual(monthRange("2025-11", "2026-02"), ["2025-11", "2025-12", "2026-01", "2026-02"]);
});
