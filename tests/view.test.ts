import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { emptyLedger } from "../src/core/model";
import { cashFlows } from "../src/core/flows";
import { allTransactions, transactionById } from "../src/core/ledger";
import { merge } from "../src/core/sources";
import { ruleKey, saveCategory } from "../src/core/categories";
import { saveDashboard, widgetTitles } from "../src/core/dashboard";
import { periodPicker, yearMenu } from "../src/ui/period";
import { linkDialog } from "../src/ui/links";
import { savePerson } from "../src/core/people";
import { monthPeriod } from "../src/core/period";
import { activityTransactions, renderApp as renderView, type AppState } from "../src/ui/view";
import { blob, ledger as makeLedger, movement, rows, statement, town, withPlaces, labels } from "./fixtures";

const logo = readFileSync("src/ui/logo.svg", "utf8");
const renderApp = (state: AppState) => renderView(state, logo);

const state: AppState = {
  ledger: emptyLedger(),
  view: "flow",
  currency: "CHF",
  source: "",
  query: "",
  period: "2026-01",
  flowSelection: "",
  compactChart: false,
  dark: false, hideAmounts: false,
  page: 0,
  busy: false,
  notice: "",
  pending: [],
  pendingFiles: [],
  files: [],
  importMessages: [],
};
test("Sankey shows cash flow even when hidden transfers lack exchange rates", () => {
  const receipt = { ...movement("receipt", "bank", 1500, "CHF", "payment"), counterparty: '<Employer & "Co">' };
  const funding = (currency: string) => statement(currency, [{ ...movement(currency, `paypal:${currency}`, 5000, currency),
    description: "Versamento generico con carta" }], { source: "paypal" });
  const statements = [funding("CHF"), funding("EUR")];
  const dashboard = { desktop: rows("sankey") };
  const html = renderApp({ ...state, choices: { sankey: "detailed" }, ledger: { ...makeLedger([statement("bank", [receipt]), ...statements]), dashboard } });
  const chart = html.match(/<svg class="sankey[\s\S]+?<\/svg>/)?.[0];
  assert.ok(chart);
  assert.match(chart, /&lt;Employer &amp; &quot;Co&quot;&gt;/);
  assert.doesNotMatch(html, /Internal transfers|Exchange rates needed|Bank \/ card \(unmatched\)/);

  const summary = renderApp({ ...state, ledger: {
    ...makeLedger([statement("bank", [receipt]), ...statements]), dashboard: { desktop: rows("summary") },
  } });
  assert.match(summary, /<dt>Income<\/dt><dd class="amount-income">CHF\s15\.00<\/dd>/);
  assert.match(summary, /<dt>Internal transfers<\/dt><dd class="amount-neutral">—<\/dd>/);

  const transfersOnly = renderApp({ ...state, ledger: { ...makeLedger(statements), dashboard } });
  assert.match(transfersOnly, /No income or expenses in this period\./);
  assert.doesNotMatch(transfersOnly, /class="sankey /);
});
test("the dashboard trend includes a value date beyond the statement end", () => {
  const bill = { ...movement("bill", "bank", -2500, "CHF", "payment"), bookedOn: "2026-11-30", valuedOn: "2026-12-01" };
  const ledger = makeLedger([statement("november", [bill], { month: "2026-11" })]);
  const html = renderApp({ ...state, ledger, period: "2026-12" });
  assert.match(html, /data-dashboard-month="2026-12"[^>]*aria-pressed="true"/);
  assert.match(html, /aria-label="Dec 2026 · [^"]*Spent CHF\s25\.00"/);
  const history = html.match(/data-widget="history"[\s\S]+?<\/section>/)?.[0];
  assert.ok(history);
  assert.match(history, /Nov 2026/);
  assert.doesNotMatch(history, /Oct 2026/);
});

test("account balances group source currencies and hide zero balances", () => {
  const old = statement("old", [movement("old", "chf", 999, "CHF")], { source: "revolut" });
  const later = statement("later", [
    { ...movement("new", "chf", 12345, "CHF"), bookedOn: "2026-02-05" },
  ], { month: "2026-02", source: "revolut" });
  const extra = statement("extra-chf", [movement("extra", "chf-extra", 100, "CHF")], { source: "revolut" });
  const eur = statement("eur", [movement("eur", "eur", 456, "EUR")], { source: "revolut" });
  const usd = statement("usd", [], { source: "revolut", currency: "USD" });
  const wise = statement("wise", [], { source: "wise", currency: "EUR" });
  const ubs = statement("ubs", [movement("ubs", "ubs", 123, "CHF")]);
  const ledger = { ...makeLedger([old, later, extra, eur, usd, wise, ubs]), dashboard: { desktop: rows("balances") } };
  const app = { ...state, ledger, currency: "EUR", period: "2026-01" };
  const html = renderApp(app);
  const list = html.match(/<ol class="payee-ranking" aria-label="Account balances">[\s\S]+?<\/ol>/)![0].replace(/\s+/g, " ");
  // Each bank lists its nonzero currencies; without a CHF to EUR rate the total cannot be converted.
  assert.match(list, /Revolut<\/span><strong>Rate needed<\/strong> <small>CHF\s124\.45 · €4\.56 · 2026-02-28<\/small>/);
  assert.match(list, /UBS<\/span><strong>Rate needed<\/strong> <small>CHF\s1\.23 · /);
  assert.doesNotMatch(list, /USD|9\.99|Wise/);
  assert.match(html, /Some need exchange rates/);
  const filtered = renderApp({ ...app, source: "revolut" });
  assert.doesNotMatch(filtered, /UBS<\/span>/);
});
test("cash-flow drilldown renders the transactions behind a selected ribbon", () => {
  const coffee = { ...movement("coffee", "account", -350, "CHF", "payment"), description: "Coffee", bookedOn: "2026-01-10", valuedOn: "2026-01-08" };
  const credit = { ...movement("credit", "account", 1500, "CHF", "payment"), description: "Example payer", bookedOn: "2026-01-09" };
  const ledger = makeLedger([statement("statement", [coffee, credit])]);
  const flows = cashFlows(ledger, monthPeriod(state.period), "CHF");
  const html = renderApp({
    ...state,
    ledger,
    flowSelection: flows.links[0].id,
    editing: "coffee",
  });
  assert.ok(html.includes('data-flow="' + flows.links[0].id + '"'));
  assert.ok(html.includes('<button type="button" id="clear-flow" autofocus>Close</button>'));
  assert.match(html, /<td>2026-01-08<small>UBS CHF<\/small>/);
  assert.match(html, /<small>Booking date 2026-01-10<\/small>/);
  // The editor opened from the selection's table is drawn after it, so it opens on top.
  assert.match(html, /<dialog class="flow-dialog"[\s\S]+<dialog class="editor-dialog"[\s\S]+<small>2026-01-08 · <span class="amount-expense">/);
  assert.ok(html.includes("synthetic.csv"));
  assert.doesNotMatch(html, /Rate needed|movements need exchange rates/);
  assert.doesNotMatch(html, />In CHF<|Value date/);
  const chart = html.match(/<svg class="sankey[\s\S]+?<\/svg>/)?.[0] ?? "";
  assert.match(
    chart,
    /Income category[\s\S]+Spending group[\s\S]+Expense category/,
  );
  assert.doesNotMatch(chart, /Coffee|Example payer|>Payer<|>Payee</);
  assert.equal((chart.match(/data-flow=/g) ?? []).length, 3);
  assert.deepEqual([...chart.matchAll(/class="node-label( node-label-inner)?"/g)].map(match => Boolean(match[1])),
    [true, true, true, false], "only expense categories sit outside the condensed flow");
  assert.doesNotMatch(chart, /node-share|>Share<\/text>/);
  assert.doesNotMatch(html, /data-widget-choice="sankey"[^>]*aria-checked="true"/);
  const detailed = renderApp({ ...state, ledger, choices: { sankey: "detailed" } });
  assert.match(detailed, /class="sankey"/);
  assert.match(detailed, /data-widget-choice="sankey"[^>]*aria-checked="true"/);

  const paired = renderApp({
    ...state, ledger: { ...ledger, dashboard: { desktop: [{ id: "sankey", width: "column" }, { id: "balances", width: "column" }, { id: "summary", width: "row" }] } },
    flowSelection: flows.links[0].id,
  });
  assert.match(paired, /data-widget="sankey"[\s\S]+sankey wrap-labels compact-chart[\s\S]+data-widget="balances"[\s\S]+data-widget="summary"[\s\S]+<dialog class="flow-dialog" id="flow-details"/);
  const phone = renderApp({ ...state, ledger, compactChart: true });
  assert.match(phone, /data-widget="sunburst"/);
  assert.match(phone, /data-widget="sunburst"[\s\S]+data-widget="sankey"/);
  ledger.dashboard = { mobile: rows("sankey") };
  const compact = renderApp({ ...state, ledger, compactChart: true });
  assert.match(compact, /<svg class="sankey wrap-labels compact-chart" viewBox="0 0 360 /);
  assert.doesNotMatch(compact, /class="node-label"/, "phone categories are centred on their bars");
  assert.doesNotMatch(compact, /data-widget-choice="sankey"[^>]*aria-checked="true"/);
  const phoneWithDetail = renderApp({ ...state, ledger, compactChart: true, choices: { sankey: "detailed" } });
  assert.match(phoneWithDetail, /class="flow-scroll"><svg class="sankey wrap-labels" viewBox="0 0 1080 /);
  const phoneChart = phoneWithDetail.match(/<svg class="sankey wrap-labels"[\s\S]+?<\/svg>/)![0];
  assert.match(phoneChart, /class="node-label"[^>]*>Example payer</);
  assert.match(phoneChart, /class="node-label node-label-inner"[^>]*>Coffee</);
  assert.match(phoneWithDetail, /data-widget-choice="sankey"[^>]*aria-checked="true"/);
  // Reports are kept per ledger revision, so each edit below renders a new ledger object, as a save would.
  transactionById(ledger, "coffee")!.amount.currency = "EUR";
  const euro = { ...ledger };
  const converted = renderApp({ ...state, ledger: euro, view: "activity" });
  assert.match(converted, /<td>2026-01-09<small>UBS CHF<\/small>/);
  assert.match(converted, />In CHF</);
  assert.match(converted, /Rate needed/);
  const missingRates = renderApp({ ...state, ledger: euro });
  assert.match(missingRates, /1 movement without an exchange rate/);
  assert.doesNotMatch(missingRates, /id="missing-rates"/);
  transactionById(ledger, "coffee")!.originalAmount = { minor: 325, currency: "CHF" };
  const original = { ...ledger };
  const originalAmount = renderApp({ ...state, ledger: original, view: "activity" });
  assert.match(originalAmount, /−€3\.50<small>−CHF\s3\.25<\/small>/);
  assert.doesNotMatch(originalAmount, /Rate needed/);
  assert.equal(cashFlows(original, monthPeriod(state.period), "CHF").expenses, 325);
  const activity = { ...state, ledger: original, view: "activity" as const };
  const ids = (period: string) => activityTransactions({ ...activity, period }).map(({ id }) => id);
  assert.deepEqual(ids("2026-01"), ["credit", "coffee"]);
  transactionById(ledger, "coffee")!.valuedOn = "2025-12-31";
  assert.deepEqual(ids("2026-01"), ["credit"]);
  assert.deepEqual(ids("2025-12"), ["coffee"]);
});

test("nothing shows as zero before the ledger has loaded", () => {
  for (const view of ["flow", "activity", "statements", "organize"] as const) {
    const page = (busy: boolean) => renderApp({ ...state, view, busy, loading: true }).split("<main>")[1];
    assert.match(page(true), /Loading…/);
    assert.doesNotMatch(page(true) + page(false), /0\.00|No expenses|Loading….*Loading…/);
  }
});

test("chart details page through a large selection, apart from the Transactions page", () => {
  const payments = Array.from({ length: 51 }, (_, i) => movement(`coffee-${i}`, "bank", -100, "CHF", "payment"));
  const ledger = makeLedger([statement("statement", payments)]);
  const flowSelection = cashFlows(ledger, monthPeriod(state.period), "CHF").links[0].id;
  const details = (flowPage?: number) => renderApp({ ...state, ledger, flowSelection, flowPage, page: 2 }).match(/<dialog class="flow-dialog"[^]*?<\/dialog>/)![0];
  const ids = (html: string) => [...html.matchAll(/data-open-editor="([^"]+)"/g)].map((match) => match[1]);
  const [first, last] = [details(), details(1)];
  assert.match(first, /51 transactions[^]*Page 1 of 2/);
  assert.equal(ids(first).length, 50);
  assert.deepEqual([...ids(first), ...ids(last)].sort(), payments.map(({ id }) => id).sort());
  assert.equal(details(2), last, "a selection that shrank after an edit stays on its last page");
});

test("transaction filters combine date ranges, current category IDs, overrides, rules, and search", () => {
  const ledger = emptyLedger();
  const rows = [
    ["Rule payment", "2026-01-10", -100, "payment", "a"],
    ["Exact payment", "2026-02-10", -200, "payment", "a"],
    ["Bank charge", "2026-12-31", -300, "fee", "a"],
    ["Unlabeled payment", "2027-01-01", -400, "payment", "a"],
    ["Salary", "2025-12-31", 20000, "payment", "a"],
    ["Internal debit", "2026-03-01", -10000, "transfer", "a"],
    ["Internal credit", "2026-03-01", 10000, "transfer", "b"],
  ] as const;
  const row = ([id, bookedOn, minor, kind, accountId]: (typeof rows)[number]) => ({
    ...movement(id, accountId, minor, "CHF", kind), bookedOn,
    counterparty: id.endsWith("payment") && id !== "Unlabeled payment" ? "Example market" : undefined,
    counterpartyAccount: id === "Internal debit" ? "CH001234567890b" : undefined,
  });
  const period = { from: "2025-01-01", to: "2027-12-31" };
  ledger.sources = makeLedger(["a", "b"].map((account) => statement(`filters-${account}`, rows.filter((r) => r[4] === account).map(row), { accountId: account, period }))).sources;
  ledger.annotations = labels({});
  ledger.annotations.categories["custom:ff"] = { direction: "expense", name: "Food", icon: "🍎", spendingGroup: "essential" };
  for (const transaction of allTransactions(ledger)) {
    if (transaction.id === "Rule payment") ledger.annotations.rules[ruleKey(transaction)!] = { category: "expense:groceries", cadence: "once" };
    if (transaction.id === "Exact payment") ledger.annotations.transactions[transaction.id] = { category: "custom:ff", cadence: "once" };
    if (transaction.id === "Salary") ledger.annotations.transactions[transaction.id] = { category: "income:salary", cadence: "once" };
  }
  const renamed = saveCategory(ledger, { direction: "expense", name: "Food budget", icon: "🍎", spendingGroup: "essential" }, "custom:ff");
  const original = JSON.stringify(renamed);
  const page = (extra: Partial<AppState> = {}) => renderApp({ ...state, ledger: renamed, view: "activity", period: "", ...extra });
  const table = (extra: Partial<AppState> = {}) => page(extra).match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] ?? "";
  assert.match(page(), /5 transactions/);
  assert.doesNotMatch(table(), /Internal debit|Internal credit/);
  assert.match(page(), /id="period"[^>]*><span class="full-label">All time</);
  assert.match(page({ categoryFilter: "custom:ff" }), /value="custom:ff" selected>🍎 Food budget/);
  assert.doesNotMatch(page(), /<dialog/);
  const editor = page({ editing: "Unlabeled payment" }).match(/<select name="category"[^>]*>([\s\S]*?)<\/select>/)?.[1] ?? "";
  // One alphabetical list, so typing a letter lands near the wanted option, ending with the two Others.
  assert.doesNotMatch(editor, /optgroup/);
  const names = [...editor.matchAll(/<option value="[^"]+"[^>]*>(?:\S+ )?([^<]+)<\/option>/g)].map(([, name]) => name);
  assert.deepEqual(names.slice(0, -2), [...names.slice(0, -2)].sort((a, b) => a.localeCompare(b)));
  assert.match(editor, /<option value="expense:other"[^>]*>• Other<\/option><option value="expense:essential-other"[^>]*>• Other essentials<\/option>\s*$/);
  // The filter lists both directions, each in its own group ending with Other.
  assert.match(page(), /<optgroup label="Expenses">[\s\S]*• Other essentials<\/option><\/optgroup><optgroup label="Income">[\s\S]*• Other<\/option><\/optgroup>/);
  assert.match(table({ categoryFilter: "custom:ff" }), /2026-02-10/);
  assert.doesNotMatch(table({ categoryFilter: "custom:ff" }), /2026-01-10/);
  assert.match(table({ categoryFilter: "expense:groceries" }), /2026-01-10/);
  assert.doesNotMatch(table({ categoryFilter: "expense:groceries" }), /2026-02-10/);
  assert.match(table({ categoryFilter: "uncategorized" }), /2027-01-01/);
  assert.doesNotMatch(table({ categoryFilter: "uncategorized" }), /2026-|2025-/);
  assert.match(table({ categoryFilter: "expense:fees" }), /2026-12-31/);
  assert.match(page({ categoryFilter: "internal" }), /<span data-results="count">1 transfer<\/span>/);
  assert.match(page({ categoryFilter: "internal" }), /Internal debit/);
  assert.doesNotMatch(page({ categoryFilter: "internal" }), /Bank charge|Example market/);
  assert.match(table({ categoryFilter: "income:salary" }), /Salary/);
  assert.doesNotMatch(table({ period: "2026" }), /2025-12-31|2027-01-01/);
  assert.match(page({ period: "2026" }), /3 transactions/);
  assert.match(table({ period: "2026-02" }), /2026-02-10/);
  assert.doesNotMatch(table({ period: "2026-02" }), /2026-01-10|2026-12-31/);
  assert.match(page({ categoryFilter: "custom:ff", query: "nothing matches" }), /No matching transactions/);
  assert.match(page({ categoryFilter: "custom:ff", source: "intesa" }), /No matching transactions/);
  const filteredState: AppState = { ...state, ledger: renamed, view: "activity", period: "", categoryFilter: "uncategorized" };
  const transactionResults = activityTransactions(filteredState).map(({ id }) => id);
  assert.equal(transactionResults.length, 1);
  const edited = structuredClone(renamed);
  edited.annotations!.transactions[transactionResults[0]] = { category: "custom:ff", cadence: "yearly", description: "Custom <gift>" };
  const retained = { ...filteredState, ledger: edited, transactionResults };
  assert.deepEqual(activityTransactions(retained).map(({ id }) => id), transactionResults);
  const retainedTable = renderApp(retained).match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] ?? "";
  assert.match(retainedTable, /2027-01-01/);
  assert.match(retainedTable, /🍎 Food budget · Yearly/);
  assert.match(retainedTable, /Custom &lt;gift&gt;/);
  assert.match(retainedTable, /<pre>Unlabeled payment<\/pre>/);
  assert.match(table({ ledger: edited, query: "custom <gift>" }), /Custom &lt;gift&gt;/);
  assert.match(renderApp(retained), /id="refresh-results">Refresh results/);
  assert.equal(activityTransactions({ ...retained, transactionResults: undefined }).length, 0);
  assert.equal(activityTransactions({ ...filteredState, transactionResults: [] }).length, 0);
  const removed = structuredClone(edited);
  delete removed.sources.observations["Unlabeled payment|ubs-csv"];
  assert.equal(activityTransactions({ ...retained, ledger: removed }).length, 0);

  const ruleState: AppState = { ...filteredState, categoryFilter: "expense:groceries" };
  const ruleResults = activityTransactions(ruleState).map(({ id }) => id);
  const changedRule = structuredClone(renamed);
  Object.values(changedRule.annotations!.rules).forEach((rule) => { rule.category = "expense:sports"; });
  assert.equal(activityTransactions({ ...ruleState, ledger: changedRule, transactionResults: ruleResults }).length, 1);
  assert.equal(activityTransactions({ ...ruleState, ledger: changedRule }).length, 0);
  assert.equal(JSON.stringify(renamed), original);
  const [withPerson, person] = savePerson(renamed, "Alice Example", ["Example market"]);
  assert.match(page({ ledger: withPerson, personFilter: person }), /2 transactions/);
  assert.match(page({ ledger: withPerson, query: "alice example" }), /2 transactions/);
  assert.match(page({ ledger: withPerson, personFilter: "unassigned" }), /3 transactions/);
});

test("the holidays filter finds named trips, unnamed holidays, and legacy holiday expenses", () => {
  const data = makeLedger([statement("january", [
    ...["named", "unnamed", "legacy", "ordinary", "internal"].map(id => movement(id, "bank", -1000, "CHF", "payment")),
    movement("receipt", "bank", 1000, "CHF", "payment"),
  ])]);
  data.trips = { "trip:a": "Spain" };
  const entries = allTransactions(data);
  data.annotations = labels(Object.fromEntries(entries.map((transaction) => [transaction.id, { category: transaction.id === "legacy" ? "expense:holidays" : "", cadence: "once",
      ...(transaction.id === "named" ? { tripId: "trip:a" } : { holiday: transaction.id !== "ordinary" && transaction.id !== "legacy" }) }])));
  data.transferLinks = { internal: "receipt" };
  const app = { ...state, ledger: data, view: "activity" as const, categoryFilter: "holidays" };
  const rows = activityTransactions(app);
  assert.deepEqual(rows.map(({ id }) => id).sort(), ["legacy", "named", "unnamed"]);
  assert.match(renderApp(app), /<option value="holidays" data-short="Holidays" selected>Holiday expenses<\/option>/);
});

test("the transaction editor uses a single trip field for existing holiday marks and named trips", () => {
  const data = makeLedger([statement("january", [movement("hotel", "bank", -20000, "CHF", "payment")])]);
  data.trips = { "trip:a": "Spain" };
  data.annotations = labels({
    hotel: { category: "", cadence: "once", holiday: true },
  });
  const edit = () => renderApp({ ...state, ledger: data, view: "activity", editing: "hotel" });
  assert.match(edit(), /<option value="holiday" selected>Unnamed holiday/);
  assert.doesNotMatch(edit(), /name="(?:holiday|new-trip|new-person)"/);
  const named = { ...data, annotations: labels({ hotel: { category: "", cadence: "once", tripId: "trip:a" } }) };
  assert.match(renderApp({ ...state, ledger: named, view: "activity", editing: "hotel" }), /<option value="trip:a" selected>Spain/);
});

test("every dashboard widget renders before the ledger loads and with synthetic history", () => {
  const all = Object.keys(widgetTitles) as (keyof typeof widgetTitles)[];
  const layout = { dashboard: { desktop: rows(...all), mobile: rows(...all) } };
  for (const compactChart of [false, true]) {
    const html = renderApp({ ...state, ledger: { ...emptyLedger(), ...layout }, period: "", compactChart, busy: true });
    for (const id of all) assert.match(html, new RegExp(`data-widget="${id}"`));
  }
  const months = ["2026-01", "2026-02", "2026-03", "2026-04"];
  const statements = months.map((month, index) => statement(month, [
    { ...movement(`salary-${month}`, "bank", 500000, "CHF", "payment"), bookedOn: `${month}-02` },
    { ...movement(`rent-${month}`, "bank", -150000, "CHF", "payment"), bookedOn: `${month}-03`, counterparty: "Landlord AG" },
    ...(index === 1 ? [
      { ...movement("flight", "bank", -40000, "CHF", "payment"), bookedOn: `${month}-10`, counterparty: "Airline" },
      { ...movement("hotel", "bank", -60000, "CHF", "payment"), bookedOn: `${month}-12`, counterparty: "Hotel" },
      { ...movement("insurance", "bank", -24000, "CHF", "payment"), bookedOn: `${month}-15`, counterparty: "Insurer" },
    ] : []),
  ], { month }));
  const data = { ...makeLedger(statements), ...layout };
  data.annotations = labels({
    "rent-2026-04": { category: "expense:rent", cadence: "monthly" },
    flight: { category: "expense:transport", cadence: "once", holiday: true },
    hotel: { category: "expense:holidays", cadence: "once" },
    insurance: { category: "expense:insurance", cadence: "yearly" },
  });
  for (const period of ["2026-04", "2026", ""]) {
    const html = renderApp({ ...state, ledger: data, period });
    assert.doesNotMatch(html, /&amp;(?:#39|amp|quot|lt|gt);/, "text is escaped twice");
    assert.match(html, /class="sunburst-wedge depth-2[^"]*"/);
    assert.match(html, /<polygon points=/);
    assert.match(html, /Landlord AG[\s\S]*Monthly/);
    assert.match(html, /Insurer[\s\S]*yearly/);
    assert.match(html, /10–12 Feb 2026[\s\S]*CHF\s1(?:’|&#39;)000\.00/);
  }
  const february = renderApp({ ...state, ledger: data, period: "2026-02" });
  assert.match(february, /Feb vs 1-month average[\s\S]*Holidays/);
  assert.match(february, /class="sunburst-icon node-icon">🚆<\/text>/);
  const sun = february.match(/<div class="sunburst"><svg[\s\S]*?<\/svg>/)![0];
  assert.doesNotMatch(sun, /<circle/);
  assert.ok(sun.lastIndexOf("sunburst-highlight") > sun.lastIndexOf("sunburst-wedge"));
  assert.doesNotMatch(february, /Group › category › payee/);

  // Hidden amounts are shares of a total, or a blurred stand-in that does not carry the amount.
  for (const period of ["2026-04", "2026-02", "2026", ""]) {
    const html = renderApp({ ...state, ledger: data, period, hideAmounts: true });
    const amounts = html.match(/CHF\s?-?[\d’',]+(?:\.\d+)?(?![\d%.’',])/g)?.filter((amount) => !amount.endsWith("888.88")) ?? [];
    assert.deepEqual(amounts, [], `amounts show for ${period || "all time"}`);
    assert.match(html, /id="hide-amounts"[^>]+aria-pressed="true"/);
  }
  const april = renderApp({ ...state, ledger: data, period: "2026-04", hideAmounts: true });
  assert.match(april, /<dt>Expenses<\/dt><dd class="amount-expense">30%<\/dd>/);
  const hiddenFebruary = renderApp({ ...state, ledger: data, period: "2026-02", hideAmounts: true });
  assert.match(hiddenFebruary, /Total · <strong>&lt;1%<\/strong> of income[\s\S]*Insurer<\/span><strong>100%/);
  assert.match(april, /class="hidden-amount"/);
  assert.doesNotMatch(renderApp({ ...state, ledger: data, period: "2026-04" }), /hidden-amount|Share of average income/);
});

test("income sunburst groups receipts by category and payer and excludes PayPal funding", () => {
  const wallet = "paypal:CHF";
  const data = makeLedger([
    statement("bank", [
      { ...movement("salary-one", "bank", 120000, "CHF", "payment"), counterparty: "Example Employer" },
      movement("rent", "bank", -30000, "CHF", "payment"),
    ]),
    statement("wallet", [
      { ...movement("salary-two", wallet, 30000, "CHF", "payment"), counterparty: "Example Employer" },
      { ...movement("funding", wallet, 5000, "CHF"), description: "Versamento generico con carta" },
    ], { source: "paypal" }),
  ]);
  data.dashboard = { desktop: rows("sunburst") };
  const salaries = allTransactions(data).filter((transaction) => transaction.id.startsWith("salary-"));
  data.annotations = labels(Object.fromEntries(salaries.map(({ id }) => [id, { category: "income:salary", cadence: "once" }])));

  assert.match(renderApp({ ...state, ledger: data }), /aria-label="Expenses by spending group, category, and payee"/);
  const app = { ...state, ledger: data, choices: { sunburst: "income" } };
  const html = renderApp(app);
  assert.match(html, /data-widget-choice="sunburst" value="income"[^>]+aria-pressed="true"/);
  assert.match(html, /aria-label="Income by category and payer"/);
  assert.match(html, /class="sunburst-total" y="11">CHF\s1(?:’|&#39;)500\.00/);
  const payer = html.match(/data-flow="([^"]+)"[^>]+aria-label="Example Employer · Salary · /);
  assert.ok(payer);
  const details = renderApp({ ...app, flowWidget: "sunburst", flowSelection: payer[1] });
  assert.match(details, /id="flow-details-title">Example Employer<\/h2><small>[^<]+ · 2 transactions/);
  assert.doesNotMatch(details, /Versamento generico con carta/);
});

test("the map card holds a slot for the globe and its country and town bubbles open payments", () => {
  const data = withPlaces(makeLedger([statement("2026-01", [
    { ...movement("coffee", "bank", -500, "CHF", "payment"), bookedOn: "2026-01-05", counterparty: "Cafe Zurich" },
    { ...movement("dinner", "bank", -4000, "CHF", "payment"), bookedOn: "2026-01-06", counterparty: "Trattoria Milano" },
  ])]));
  const layout = { dashboard: { desktop: rows("map"), mobile: rows("map") } };
  const app = { ...state, ledger: { ...data, ...layout }, period: "2026-01" };
  assert.match(renderApp(app), /<div class="places-map" data-map-slot/);
  // Every zoom level's bubbles resolve to details, so a country picked on the globe lists its payments.
  for (const [selection, name] of [["place:country:CH", "Switzerland"], [`place:${town("Milano").id}`, "Milano"]]) {
    const details = renderApp({ ...app, flowWidget: "map", flowSelection: selection }).match(/<dialog class="flow-dialog"[^]*?<\/dialog>/)?.[0] ?? "";
    assert.match(details, new RegExp(`<h2[^>]*>${name}</h2>`));
  }
});

test("import review shows on every page with only the new transactions, and a file's dates span every account it covers", () => {
  const data = makeLedger([statement("saved", [movement("kept", "account", -100, "CHF", "payment")])]);
  data.sources.documents.saved.coverage.push({ account: "account", from: "2025-11-01", to: "2025-11-30" });
  const pending = blob(statement("pending", [movement("kept", "account", -100, "CHF", "payment"), movement("added", "account", 250, "CHF", "payment")], { month: "2026-02" }));
  pending.documents.pending.coverage.unshift({ account: "account", from: "2026-03-01", to: "2026-03-31" });
  // Files picked from the Organize page used to be parsed without showing their review.
  for (const view of ["flow", "activity", "organize", "statements"] as const) {
    const html = renderApp({ ...state, view, ledger: data, pending: [pending] });
    assert.match(html, /<h2>Import review<\/h2>[\s\S]*<small>2026-02-01 to 2026-03-31<\/small>[\s\S]*1 new transaction\./, view);
  }
  assert.match(renderApp({ ...state, view: "statements", ledger: data }), /id="undo-import"/);
});

test("import review shows changed amounts in their own currencies and masks statement lines", () => {
  const failed = renderApp({ ...state, importMessages: ["Unrecognized statement"] });
  assert.match(failed, /Unrecognized statement/);
  assert.doesNotMatch(failed, /Save import|0 new transactions/);
  const file = (month: string, currency: string, minor: number) => statement(month, [{
    ...movement("shop", "account", -100), originalAmount: { currency, minor }, description: `Store\nBill <${minor}>\nPaid`,
  }], { month });
  const app = { ...state, ledger: makeLedger([file("2026-01", "EUR", -321)]), pending: [blob(file("2026-02", "CHF", -412))] };
  const review = renderApp(app);
  assert.match(review, /−€3\.21 → −CHF\s4\.12/);
  assert.match(review, /Bill &lt;-321&gt;, Paid → Bill &lt;-412&gt;, Paid/);
  const hidden = renderApp({ ...app, hideAmounts: true });
  assert.match(hidden, /Bill &lt;-•••&gt;, Paid/);
  assert.doesNotMatch(hidden, /3\.21|4\.12|NaN/);
});

test("unconfirmed PayPal funding keeps its details open across renders", () => {
  const funding = statement("wallet", [{ ...movement("funding", "paypal:CHF", 5000), description: "Versamento generico con carta" }], { source: "paypal" });
  const html = renderApp({ ...state, view: "activity", categoryFilter: "internal", ledger: makeLedger([funding]) });
  assert.match(html, /Internal PayPal funding[^<]*<\/small><details data-focus="funding:funding">/);
});

test("import review reports details known movements gain, and Sources offers to join a movement two formats name differently", () => {
  const live = statement("live", [{ ...movement("shop", "account", -100, "CHF", "payment"), bookedOn: "2026-01-15" }]);
  const later = blob(statement("later", [{ ...movement("shop", "account", -100, "CHF", "payment"), bookedOn: "2026-01-15", paidOn: "2026-01-14" }]));
  later.documents.later.generated = "2026-02-15";
  const review = renderApp({ ...state, view: "activity", ledger: makeLedger([live]), pending: [later] });
  assert.match(review, /0 new transactions\./);
  assert.match(review, /1 known movement: time paid \(1\)\./);

  const other = blob(statement("other", [{ ...movement("shop-2", "account", -100, "CHF", "payment"), bookedOn: "2026-01-16" }]));
  other.documents.other.format = "revolut-pdf";
  for (const o of Object.values(other.observations)) o.format = "revolut-pdf";
  other.observations = Object.fromEntries(Object.values(other.observations).map((o) => [`${o.entry}|revolut-pdf`, o]));
  const sources = makeLedger([live]);
  const html = renderApp({ ...state, view: "statements", ledger: { ...sources, sources: merge(sources.sources, other) } });
  assert.match(html, /<h2>Needs a look<\/h2>/);
  assert.match(html, /data-join="shop" data-join-other="shop-2">Same movement/);
});

test("one editor dialog renders for the edited payment, waits behind the payment picker, and edits drafts in import review", () => {
  const data = makeLedger([statement("january", [movement("lunch", "bank", -2000, "CHF", "payment"), movement("dinner", "bank", -3000, "CHF", "payment")])]);
  const activity = { ...state, ledger: data, view: "activity" as const };
  assert.equal(renderApp(activity).match(/<dialog/g), null);
  const editing = renderApp({ ...activity, editing: "lunch", notice: "Choose a person first." });
  assert.equal(editing.match(/<dialog class="editor-dialog"/g)?.length, 1);
  assert.match(editing, /data-annotation="lunch"[\s\S]*data-open-link="lunch"/);
  assert.match(editing, /<p class="notice" role="alert">Choose a person first\.<\/p>/);
  const linking = renderApp({ ...activity, editing: "lunch", linking: { key: "lunch", type: "refund" } });
  assert.match(linking, /class="flow-dialog link-dialog"/);
  assert.doesNotMatch(linking, /editor-dialog/);
  // Organize lists the payment without the picker, so its editor offers no links.
  assert.doesNotMatch(renderApp({ ...activity, view: "organize", editing: "lunch" }), /data-open-link/);

  const pending = blob(statement("february", [movement("coffee", "bank", -400, "CHF", "payment")], { month: "2026-02" }));
  const draft = renderApp({ ...activity, pending: [pending], editing: "coffee" });
  assert.match(draft, /<form class="annotation-form" data-annotation="coffee" data-close-on-save data-draft>/);
  assert.doesNotMatch(draft, /name="payee"|data-open-link/);
});

test("a repayment whose purchase left the imported files still renders and can be unlinked", () => {
  const data = makeLedger([statement("january", [movement("receipt", "bank", 1500, "CHF", "payment")])]);
  data.connections = { people: { "person:a": { name: "Alex", aliases: [] } }, transactions: {
    receipt: { personId: "person:a", repayments: [{ id: "r1", expense: "gone", person: "person:a", amount: 1500, settled: 1500 }] },
  } };
  const html = renderApp({ ...state, ledger: data, view: "activity", editing: "receipt" });
  assert.match(html, /Payment no longer available · CHF\s15\.00<\/span>\s*<button type="button" data-remove-repayment="r1"/);
});

test("the layout editor's resize hint follows the edited profile, not the window", () => {
  const edit = (profile: "desktop" | "mobile", compactChart: boolean) => renderApp({ ...state, compactChart, dashboardEdit: { profile, changes: {}, options: {} } });
  assert.match(edit("desktop", true), /drag a side handle to resize it/);
  assert.doesNotMatch(edit("mobile", false), /resize it/);
});

test("link picker search text ignores accents, as Organize and searchable selects do", () => {
  const data = makeLedger([statement("january", [
    { ...movement("expense", "bank", -2000, "CHF", "payment"), counterparty: "Café Zürich" },
    { ...movement("refund", "bank", 2000, "CHF", "payment"), bookedOn: "2026-01-12" },
  ])]);
  assert.match(linkDialog(data, { key: "refund", type: "refund" }), /data-search="cafe zurich /);
});

test("saving the layout editor stores each edited profile's order, widths, list heights and variants", () => {
  const desktop = [{ id: "sankey", width: "wide" }, { id: "trips", width: "column", expanded: true }, { id: "summary", width: "row" }] as const;
  const saved = saveDashboard({ dashboard: { mobile: rows("summary") }, dashboardOptions: { mobile: { sunburst: "income" } } },
    { changes: { desktop: [...desktop] }, options: { desktop: { sankey: "detailed" } } });
  assert.deepEqual(saved, {
    dashboard: { mobile: rows("summary"), desktop },
    dashboardOptions: { mobile: { sunburst: "income" }, desktop: { sankey: "detailed" } },
  });
});

test("transaction search ignores accents in statement text and queries", () => {
  const ledger = makeLedger([statement("bank", [{ ...movement("cafe", "bank", -100), description: "Café Central" }])]);
  for (const query of ["CAFE", "café céntral"])
    assert.deepEqual(activityTransactions({ ...state, ledger, query }).map(t => t.id), ["cafe"]);
});

test("a payment is found by its amount as displayed, and a payee filter ends when the payee is deleted", () => {
  const data = makeLedger([statement("january", [movement("shop", "bank", -4170, "CHF", "payment")])]);
  const found = (part: Partial<AppState>) => activityTransactions({ ...state, ledger: data, view: "activity", ...part }).length;
  assert.deepEqual([found({ query: "41.70" }), found({ query: "41.7" }), found({ personFilter: "person:gone" })], [1, 1, 1]);
});

test("category movers stay within the selected year", () => {
  const data = makeLedger([statement("november", [{ ...movement("shop", "bank", -4000, "CHF", "payment"), bookedOn: "2025-11-05" }], { month: "2025-11" })]);
  assert.match(renderApp({ ...state, period: "2026", ledger: { ...data, dashboard: { desktop: rows("movers") } } }), /No expenses in this period/);
});

test("a payment for another month is listed and edited under that month", () => {
  const paid = { ...movement("rent", "a", -1000), bookedOn: "2026-09-01" };
  const data = makeLedger([statement("rent", [paid], { month: "2026-09" })]);
  data.annotations = labels({ rent: { category: "expense:rent", cadence: "monthly", month: "2026-08" } });
  const view = { ...state, ledger: data, view: "activity" as const };
  assert.deepEqual(["2026-08", "2026-09"].map((period) => activityTransactions({ ...view, period }).length), [1, 0]);
  const html = renderApp({ ...view, period: "2026-08", editing: "rent" });
  assert.match(html, /Monthly<small class="annotation-notes"><span>For Aug 2026<\/span>/);
  assert.match(html, /<option value="2026-08" data-short="Aug ’26" selected>Aug 2026/);
  assert.match(html, /<option value="2026-09" data-short="Sep ’26">Sep 2026/);
});

test("Sources shows each bank's login, and other pages say when one is about to end", () => {
  const day = (days: number) => new Date(Date.now() + days * 864e5).toISOString();
  const banks: AppState["banks"] = { callback: "https://finance.example/api/banks/callback", ready: true, logins: {
    intesa: { validUntil: day(100), fetching: false, fetched: day(0), added: 2, retry: day(1) },
    paypal: { validUntil: day(2.5), fetching: false, fetched: day(-1), error: "<b>No answer</b>", retry: day(1) },
  } };
  const pages = ["revolut", "intesa", "paypal"].map((sourceItem) => renderApp({ ...state, view: "statements", banks, sourceItem }));
  const html = pages.join("");
  assert.match(pages[1], /Updated [^<]+ · login until/);
  assert.match(html, /&lt;b&gt;No answer/);
  const actions = [...html.matchAll(/data-bank-action="(\w+)" value="(\w+)"/g)].map(([, action, bank]) => `${bank} ${action}`);
  assert.deepEqual(actions, ["revolut connect", "intesa refresh", "intesa disconnect", "paypal connect", "paypal refresh", "paypal disconnect"]);
  assert.doesNotMatch(html, /bank-reminder/);
  assert.match(renderApp({ ...state, view: "activity", banks }), /Bank login for PayPal ends in 3 days/);
  const ended = renderApp({ ...state, view: "activity", banks: { ...banks, logins: { intesa: { ...banks.logins.intesa!, ended: true } } } });
  assert.match(ended, /Bank login for Intesa Sanpaolo has ended/);
  assert.match(renderApp({ ...state, view: "statements", banks: { ...banks, ready: false }, sourceItem: "enable-banking" }), /Redirect URL[\s\S]+Choose key file/);
  assert.match(renderApp({ ...state, view: "statements", banks: { ready: false, logins: {} }, sourceItem: "enable-banking" }), /BOGWRANGLER_HOST/);
});

test("hidden amounts also hide in statement text, and transfers list newest first with their count", () => {
  const pair = (day: string, amount: number) => [
    { ...movement(`out${day}`, "a", -amount), bookedOn: `2026-01-${day}`, counterpartyAccount: "CH001234567890b", description: `Sent CHF ${amount / 100}.00` },
    { ...movement(`in${day}`, "b", amount), bookedOn: `2026-01-${day}`, description: "Received" }];
  const [first, second] = [pair("05", 12300), pair("20", 45600)];
  const data = makeLedger([statement("a", [first[0], second[0]]), statement("b", [first[1], second[1]])]);
  const page = (extra: Partial<AppState>) => renderApp({ ...state, ledger: data, view: "activity", categoryFilter: "internal", ...extra });
  assert.match(page({}), /2 transfers<\/span>[\s\S]*2026-01-20[\s\S]*<pre>Sent CHF 456\.00[\s\S]*2026-01-05[\s\S]*<pre>Sent CHF 123\.00/);
  assert.match(page({ hideAmounts: true }), /<pre>Sent CHF •••\.••/);
  assert.doesNotMatch(page({ hideAmounts: true }), /456\.00|123\.00/);
});

test("a payment for next January doesn't add an empty year to the filter", () => {
  const next = new Date().getFullYear() + 1;
  const paid = { ...movement("rent", "a", -1000), bookedOn: `${next - 1}-12-20` };
  const data = makeLedger([statement("rent", [paid], { month: `${next - 1}-12` })]);
  data.annotations = labels({ rent: { category: "expense:rent", cadence: "monthly", month: `${next}-01` } });
  assert.doesNotMatch(renderApp({ ...state, ledger: data, period: "" }), new RegExp(`<option value="${next}"`));
});

test("the period's arrows lead to the month or year beside it, as far as there are payments", () => {
  const targets = (period: string) => {
    const html = periodPicker(period, "2025-03", "2026-06", "2026-06").replace(/<div id="period-menu"[^>]*>/, "");
    return ["Previous", "Next"].map((direction) => html.match(new RegExp(`data-focus="period:${direction}"[^>]*? data-period="([^"]+)"`))?.[1]);
  };
  assert.deepEqual(targets("2026-01"), ["2025-12", "2026-02"]);
  assert.deepEqual(targets("2026-06"), ["2026-05", undefined]);
  assert.deepEqual(targets("2025-03"), [undefined, "2025-04"]);
  assert.deepEqual(targets("2025"), [undefined, "2026"]);
  assert.deepEqual(targets(""), [undefined, undefined]);
  assert.match(periodPicker("2026-01", "2025-03", "2026-06", "2026-06"), />January 2026<.*>Jan 2026</);
});

test("the arrows in the period's menu report the next year while a whole year is reported, and else only show it", () => {
  const arrows = (year: string, period: string) => [...yearMenu(year, { period, first: "2024-03", last: "2026-06", today: "2026-06" })
    .matchAll(/class="period-arrow"[^>]*? (data-period(?:-year)?="\d+"|aria-disabled="true")/g)].map(([, target]) => target);
  assert.deepEqual(arrows("2024", "2024"), ['aria-disabled="true"', 'data-period="2025"']);
  assert.deepEqual(arrows("2025", "2025"), ['data-period="2024"', 'data-period="2026"']);
  assert.deepEqual(arrows("2025", "2025-04"), ['data-period-year="2024"', 'data-period-year="2026"']);
  assert.deepEqual(arrows("2026", ""), ['data-period-year="2025"', 'aria-disabled="true"']);
});

test("reporting a whole year doesn't offer its months before the first statement", () => {
  const ledger = makeLedger([statement("spring", [{ ...movement("lunch", "a", -1000), bookedOn: "2025-03-10" }], { period: { from: "2025-03-01", to: "2025-04-30" } })]);
  for (const period of ["2025", "2025-04", ""])
    assert.match(renderApp({ ...state, ledger, view: "activity", period }), /data-first="2025-03"/);
});
