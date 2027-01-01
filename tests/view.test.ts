import { agents, type Agent, type Connection } from "../src/core/agents";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { emptyLedger } from "../src/core/model";
import { cashFlows } from "../src/core/flows";
import { allTransactions } from "../src/core/ledger";
import { addStatements, merge } from "../src/core/sources";
import { saveCategory } from "../src/core/categories";
import { widgetTitles } from "../src/core/dashboard";
import { periodPicker, yearMenu } from "../src/ui/period";
import { linkDialog } from "../src/ui/links";
import { savePerson } from "../src/core/people";
import { monthPeriod } from "../src/core/period";
import { activityTransactions, renderApp as renderView, type AppState } from "../src/ui/view";
import { blob, ledger as makeLedger, movement, rows, statement, town, withPlaces } from "./fixtures";

const logo = readFileSync("src/ui/logo.svg", "utf8");
const renderApp = (state: AppState) => renderView(state, logo);

const state: AppState = {
  ledger: emptyLedger(),
  agentAddress: "https://ledger.example/mcp",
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
  importDraft: {},
  files: [],
  importMessages: [],
};
test("Sankey shows cash flow without the hidden transfers", () => {
  const receipt = { ...movement("receipt", "bank", 1500, "CHF", "payment"), counterparty: '<Employer & "Co">' };
  const funding = (currency: string) => statement(currency, [{ ...movement(currency, `paypal:${currency}`, 5000, currency),
    description: "Versamento generico con carta" }], { source: "paypal" });
  const statements = [funding("CHF"), funding("EUR")];
  const dashboard = { desktop: rows("sankey") };
  const html = renderApp({ ...state, choices: { sankey: "detailed" }, ledger: { ...makeLedger([statement("bank", [receipt]), ...statements]), dashboard } });
  const chart = html.match(/<svg class="sankey[\s\S]+?<\/svg>/)?.[0];
  assert.ok(chart);
  assert.match(chart, /&lt;Employer &amp; &quot;Co&quot;&gt;/);
  assert.doesNotMatch(html, /Internal transfers|Bank \/ card \(unmatched\)/);

  const summary = renderApp({ ...state, ledger: {
    ...makeLedger([statement("bank", [receipt]), ...statements]), dashboard: { desktop: rows("summary") },
  } });
  assert.match(summary, /<dt>Income<\/dt><dd class="amount-income">CHF\s15\.00<\/dd>/);
  assert.match(summary, /<dt>Internal transfers<\/dt><dd class="amount-neutral">CHF\s100\.00<\/dd>/);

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
  const ledger = { ...makeLedger([old, later, extra, eur, usd, wise, ubs], { CHFEUR: 1.1 }), dashboard: { desktop: rows("balances") } };
  const app = { ...state, ledger, currency: "EUR", period: "2026-01" };
  const html = renderApp(app);
  const list = html.match(/<ol class="payee-ranking" aria-label="Account balances">[\s\S]+?<\/ol>/)![0].replace(/\s+/g, " ");
  // Each bank lists its nonzero currencies beside its total.
  assert.match(list, /Revolut<\/span><strong>€141\.46<\/strong> <small>CHF\s124\.45 · €4\.56 · 2026-02-28<\/small>/);
  assert.match(list, /UBS<\/span><strong>€1\.35<\/strong> <small>CHF\s1\.23 · /);
  assert.doesNotMatch(list, /USD|9\.99|Wise/);
  assert.match(html, /Total · <strong>€142\.81</);
  const filtered = renderApp({ ...app, source: "revolut" });
  assert.doesNotMatch(filtered, /UBS<\/span>/);
});
test("cash-flow drilldown renders the transactions behind a selected ribbon", () => {
  const coffee = { ...movement("coffee", "account", -350, "CHF", "payment"), description: "Coffee", bookedOn: "2026-01-10", valuedOn: "2026-01-08" };
  const credit = { ...movement("credit", "account", 1500, "CHF", "payment"), description: "Example payer", bookedOn: "2026-01-09" };
  const ledger = makeLedger([statement("statement", [coffee, credit])]);
  const flows = cashFlows(ledger, monthPeriod(state.period), "CHF");
  const flowSelection = flows.links[0].id;
  const html = renderApp({ ...state, ledger, flowSelection, editing: "coffee" });
  assert.ok(html.includes(`data-flow="${flowSelection}"`));
  assert.match(html, /<td>2026-01-08<small>UBS CHF<\/small>/);
  assert.match(html, /<small>Booking date 2026-01-10<\/small>/);
  // The editor opened from the selection's table is drawn after it, so it opens on top.
  assert.match(html, /<dialog class="flow-dialog"[\s\S]+<dialog class="editor-dialog"[\s\S]+<small>2026-01-08 · [^<]+ · <span class="amount-expense">/);
  assert.doesNotMatch(html, />In CHF</);
  const chart = html.match(/<svg class="sankey[\s\S]+?<\/svg>/)?.[0] ?? "";
  assert.match(chart, /Income category.*Spending group.*Expense category/s);
  assert.doesNotMatch(chart, /Coffee|Example payer|>Payer<|>Payee</);

  const narrow = renderApp({ ...state, ledger: { ...ledger, dashboard: { desktop: [{ id: "sankey", width: "column" }] } } });
  assert.match(narrow, /sankey wrap-labels compact-chart/);
  const phone = { ...state, ledger, compactChart: true };
  const compact = renderApp(phone);
  assert.match(compact, /data-widget="sankey".*compact-chart/s);
  assert.doesNotMatch(compact, /data-widget-choice="sankey"[^>]*aria-checked="true"/);
  const detailed = renderApp({ ...phone, choices: { sankey: "detailed" } });
  assert.match(detailed, /data-widget-choice="sankey"[^>]*aria-checked="true"/);
  const phoneChart = detailed.match(/<div class="flow-scroll">.*?<\/svg>/s)![0];
  assert.match(phoneChart, />Example payer</);
  assert.match(phoneChart, />Coffee</);
});

test("a foreign payment shows the amount its statement gives, else its converted value", () => {
  const coffee = movement("coffee", "account", -350, "EUR", "payment");
  const wallet = statement("wallet", [movement("credit", "wallet", 1500)]);
  const euro = makeLedger([statement("statement", [coffee]), wallet], { EURCHF: 0.9 });
  const converted = renderApp({ ...state, ledger: euro, view: "activity" });
  assert.match(converted, /UBS CHF/);
  assert.match(converted, />In CHF</);
  assert.match(converted, /−€3\.50<small>−CHF\s3\.15<\/small>/);
  coffee.originalAmount = { minor: 325, currency: "CHF" };
  const original = makeLedger([statement("statement", [coffee]), wallet]);
  const originalAmount = renderApp({ ...state, ledger: original, view: "activity" });
  assert.match(originalAmount, /−€3\.50<small>−CHF\s3\.25<\/small>/);
});

test("nothing shows as zero before the ledger has loaded", () => {
  for (const view of ["flow", "activity", "statements", "organize"] as const) {
    const page = (busy: boolean) => renderApp({ ...state, view, busy, loading: true }).split("<main>")[1];
    const loading = page(true);
    assert.match(loading, /Loading…/);
    assert.doesNotMatch(loading + page(false), /0\.00|No expenses|Loading….*Loading…/);
  }
});

test("a backup can be restored while the ledger can't load, and asks first", () => {
  const page = (extra: Partial<AppState> = {}) => renderApp({ ...state, view: "settings", busy: false, loading: true, ...extra }).split("<main>")[1];
  assert.match(page(), /id="settings:restore"/);
  assert.doesNotMatch(page(), /0 payments|Connect<|Download</);
  assert.match(page({ editing: "settings:restore", backup: new File([], "old.sqlite") }), /old\.sqlite takes the place of the ledger on the server\./);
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

test("transaction filters combine date ranges, current category IDs, overrides, defaults, and search", () => {
  const market = { ...movement("Rule payment", "a", -100, "CHF", "payment"), counterparty: "Example market" };
  const ledger = makeLedger([
    statement("a", [
      market, { ...market, id: "Exact payment", bookedOn: "2026-02-10" },
      { ...movement("Bank charge", "a", -300, "CHF", "fee"), bookedOn: "2026-12-31" },
      { ...movement("Unlabeled payment", "a", -400, "CHF", "payment"), bookedOn: "2027-01-01" },
      { ...movement("Salary", "a", 20000, "CHF", "payment"), valuedOn: "2025-12-31" },
      { ...movement("Internal debit", "a", -10000), counterpartyAccount: "CH001234567890b" },
    ], { period: { from: "2025-01-01", to: "2027-12-31" } }),
    statement("b", [movement("Internal credit", "b", 10000)]),
  ]);
  ledger.annotations = {
    "Exact payment": { category: "custom:ff", cadence: "once" },
    Salary: { category: "income:salary", cadence: "once" },
  };
  ledger.categories["custom:ff"] = { direction: "expense", name: "Food", icon: "🍎", color: "#808080", spendingGroup: "essential" };
  ledger.payees = { "business:a": { name: "Example market", aliases: [], expense: { category: "expense:groceries", cadence: "once" } } };
  const [renamed] = saveCategory(ledger, { direction: "expense", name: "Food budget", icon: "🍎", spendingGroup: "essential" }, "custom:ff");
  const activity: AppState = { ...state, ledger: renamed, view: "activity", period: "" };
  const page = (extra: Partial<AppState>) => renderApp({ ...activity, ...extra });
  const ids = (extra: Partial<AppState>) => activityTransactions({ ...activity, ...extra }).map(t => t.id);
  assert.deepEqual(ids({}), ["Unlabeled payment", "Bank charge", "Exact payment", "Rule payment", "Salary"]);
  assert.deepEqual(ids({ period: "2026" }), ["Bank charge", "Exact payment", "Rule payment"]);
  assert.deepEqual(ids({ period: "2026-02" }), ["Exact payment"]);
  assert.deepEqual(ids({ period: "2025-12" }), ["Salary"]);
  assert.deepEqual(ids({ categoryFilter: "custom:ff" }), ["Exact payment"]);
  assert.deepEqual(ids({ categoryFilter: "expense:groceries" }), ["Rule payment"]);
  assert.deepEqual(ids({ categoryFilter: "expense:fees" }), ["Bank charge"]);
  assert.deepEqual(ids({ categoryFilter: "income:salary" }), ["Salary"]);
  assert.deepEqual(ids({ categoryFilter: "custom:ff", source: "intesa" }), []);
  assert.match(page({ categoryFilter: "internal" }), /1 transfer<.*Internal debit/s);
  assert.match(page({ categoryFilter: "custom:ff", query: "nothing matches" }), /No matching transactions/);
  assert.match(page({ categoryFilter: "custom:ff" }), /value="custom:ff" selected>🍎 Food budget/);
  const editing = page({ editing: "Unlabeled payment" });
  const editor = editing.match(/<select name="category"[^>]*>(.*?)<\/select>/s)![1];
  // One alphabetical list, so typing a letter lands near the wanted option, ending with the two Others.
  assert.doesNotMatch(editor, /optgroup/);
  const names = [...editor.matchAll(/<option value="[^"]+"[^>]*>(?:\S+ )?([^<]+)<\/option>/g)].map(([, name]) => name);
  assert.deepEqual(names.slice(0, -2), [...names.slice(0, -2)].sort((a, b) => a.localeCompare(b)));
  assert.match(editor, /<option value="expense:other"[^>]*>• Other<\/option><option value="expense:essential-other"[^>]*>• Other essentials<\/option>\s*$/);
  // The filter lists both directions, each in its own group ending with Other.
  assert.match(editing, /<optgroup label="Expenses">.*• Other essentials<\/option><\/optgroup><optgroup label="Income">.*• Other<\/option><\/optgroup>/s);
  const filteredState = { categoryFilter: "uncategorized" };
  const transactionResults = ids(filteredState);
  assert.deepEqual(transactionResults, ["Unlabeled payment"]);
  const edited = structuredClone(renamed);
  edited.annotations[transactionResults[0]] = { category: "custom:ff", cadence: "yearly", description: "Custom <gift>" };
  const retained = { ...filteredState, ledger: edited, transactionResults };
  const retainedPage = page(retained);
  assert.match(retainedPage, /🍎 Food budget · Yearly/);
  assert.match(retainedPage, /Custom &lt;gift&gt;/);
  assert.match(retainedPage, /<pre>Unlabeled payment<\/pre>/);
  assert.deepEqual(ids({ ledger: edited, query: "custom <gift>" }), transactionResults);
  assert.match(retainedPage, /<button id="refresh" aria-label="Refresh"/);
  assert.deepEqual(ids({ ...filteredState, ledger: edited }), []);
  assert.deepEqual(ids({ ...filteredState, transactionResults: [] }), []);
  const removed = structuredClone(edited);
  for (const document of Object.values(removed.sources.documents)) document.observations = document.observations.filter(({ entry }) => entry !== "Unlabeled payment");
  assert.deepEqual(ids({ ...retained, ledger: removed }), []);

  const [withPerson, person] = savePerson(renamed, "Alice Example", ["Example market"]);
  assert.deepEqual(ids({ ledger: withPerson, personFilter: person }), ["Exact payment", "Rule payment"]);
  assert.deepEqual(ids({ ledger: withPerson, query: "alice example" }), ["Exact payment", "Rule payment"]);
  assert.deepEqual(ids({ ledger: withPerson, personFilter: "unassigned" }), ["Unlabeled payment", "Bank charge", "Salary"]);
});

test("the holidays filter finds named trips, unnamed holidays, and expenses in the Holidays category", () => {
  const data = makeLedger([statement("january", [
    ...["named", "unnamed", "category", "ordinary", "internal"].map(id => movement(id, "bank", -1000, "CHF", "payment")),
    movement("receipt", "bank", 1000, "CHF", "payment"),
  ])]);
  data.trips = { "trip:a": "Spain" };
  const entries = allTransactions(data);
  data.annotations = Object.fromEntries(entries.map((transaction) => [transaction.id, { category: transaction.id === "category" ? "expense:holidays" : "", cadence: "once",
      ...(transaction.id === "named" ? { tripId: "trip:a" } : { holiday: transaction.id !== "ordinary" && transaction.id !== "category" }) }]));
  data.transfers = { a: { debitId: "internal", creditId: "receipt", decision: "confirmed" } };
  const app = { ...state, ledger: data, view: "activity" as const, categoryFilter: "holidays" };
  const rows = activityTransactions(app);
  assert.deepEqual(rows.map(({ id }) => id).sort(), ["category", "named", "unnamed"]);
  assert.match(renderApp(app), /<option value="holidays" data-short="Holidays" selected>Holiday expenses<\/option>/);
});

test("the transaction editor shows an unnamed holiday or the named trip in its Trip field", () => {
  const data = makeLedger([statement("january", [movement("hotel", "bank", -20000, "CHF", "payment")])]);
  data.trips = { "trip:a": "Spain" };
  data.annotations = {
    hotel: { category: "", cadence: "once", holiday: true },
  };
  const edit = () => renderApp({ ...state, ledger: data, view: "activity", editing: "hotel" });
  assert.match(edit(), /<option value="holiday" selected>Unnamed holiday/);
  const named = { ...data, annotations: { hotel: { category: "", cadence: "once" as const, tripId: "trip:a" } } };
  assert.match(renderApp({ ...state, ledger: named, view: "activity", editing: "hotel" }), /<option value="trip:a" selected>Spain/);
});

test("every dashboard widget renders before the ledger loads and with synthetic history", () => {
  const all = Object.keys(widgetTitles) as (keyof typeof widgetTitles)[];
  const layout = { dashboard: { desktop: rows(...all), mobile: rows(...all) } };
  for (const compactChart of [false, true]) for (const period of ["", "2026", "2026-01"]) {
    const html = renderApp({ ...state, ledger: { ...emptyLedger(), ...layout }, period, compactChart, busy: true });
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
  data.annotations = {
    "rent-2026-04": { category: "expense:rent", cadence: "monthly" },
    flight: { category: "expense:transport", cadence: "once", holiday: true },
    hotel: { category: "expense:holidays", cadence: "once" },
    insurance: { category: "expense:insurance", cadence: "yearly" },
  };
  const dashboard = (period: string, hideAmounts = false) => renderApp({ ...state, ledger: data, period, hideAmounts });
  const april = dashboard("2026-04");
  assert.doesNotMatch(april, /hidden-amount|Share of average income|&amp;(?:#39|amp|quot|lt|gt);/);
  assert.match(april, /Landlord AG.*Monthly/s);
  assert.match(april, /Insurer.*yearly/s);
  assert.match(april, /10–12 Feb 2026.*CHF\s1(?:’|&#39;)000\.00/s);
  const february = dashboard("2026-02");
  assert.match(february, /Feb vs 1-month average[\s\S]*Holidays/);
  assert.match(february, /class="sunburst-icon node-icon">🚆<\/text>/);
  const sun = february.match(/<div class="sunburst"><svg[\s\S]*?<\/svg>/)![0];
  assert.ok(sun.lastIndexOf("sunburst-highlight") > sun.lastIndexOf("sunburst-wedge"));

  // Hidden amounts are shares of a total, or a blurred stand-in that does not carry the amount.
  const hiddenApril = dashboard("2026-04", true), hiddenFebruary = dashboard("2026-02", true);
  for (const html of [hiddenApril, hiddenFebruary, dashboard("2026", true), dashboard("", true)]) {
    const amounts = html.match(/CHF\s?-?[\d’',]+(?:\.\d+)?(?![\d%.’',])/g)?.filter((amount) => !amount.endsWith("888.88")) ?? [];
    assert.deepEqual(amounts, []);
    assert.match(html, /id="hide-amounts"[\s\S]*?Show amounts/);
  }
  assert.match(hiddenApril, /<dt>Expenses<\/dt><dd class="amount-expense">30%<\/dd>/);
  assert.match(hiddenApril, /class="hidden-amount"/);
  assert.match(hiddenFebruary, /Total · <strong>&lt;1%<\/strong> of income[\s\S]*Insurer<\/span><strong>100%/);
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
  data.annotations = Object.fromEntries(salaries.map(({ id }) => [id, { category: "income:salary", cadence: "once" }]));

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
  for (const view of ["flow", "activity", "organize", "statements"] as const) {
    const html = renderApp({ ...state, view, ledger: data, pending: [pending] });
    assert.match(html, /<h2>Import review<\/h2>[\s\S]*<small>2026-02-01 to 2026-03-31<\/small>[\s\S]*1 new transaction\./, view);
  }
  assert.doesNotMatch(renderApp({ ...state, view: "statements", ledger: data }), /id="undo-import"/);
  const [old, added] = ["old", "new"].map((id) => blob(statement(id, [movement("kept", "account", -100, "CHF", "payment")])));
  [old.documents.old.filename, added.documents.new.filename, added.documents.new.generated] = ["old.csv", "<new>.csv", "2026-02-28"];
  const imported = { ...data, sources: addStatements(old, [added]) };
  assert.match(renderApp({ ...state, view: "statements", ledger: imported }), /id="undo-import"/);
  const asking = renderApp({ ...state, view: "statements", ledger: imported, editing: "undo-import" });
  assert.match(asking, /<dialog[\s\S]*Undo last import\?[\s\S]*this file and the payments only it has[\s\S]*&lt;new&gt;\.csv[\s\S]*old\.csv[\s\S]*Undo import</);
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

test("unconfirmed PayPal funding says no bank payment was found, and keeps its details open across renders", () => {
  const funding = statement("wallet", [{ ...movement("funding", "paypal:CHF", 5000), description: "Versamento generico con carta" }], { source: "paypal" });
  const html = renderApp({ ...state, view: "activity", categoryFilter: "internal", ledger: makeLedger([funding]) });
  assert.match(html, /<details class="payment-details" data-focus="transfer:funding:funding">[\s\S]*No bank payment found/);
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
  // Every page that opens a payment also opens its links.
  assert.match(renderApp({ ...activity, view: "organize", editing: "lunch" }), /data-open-link="lunch"/);
  assert.match(renderApp({ ...activity, view: "organize", linking: { key: "lunch", type: "refund" } }), /class="flow-dialog link-dialog"/);

  const pending = blob(statement("february", [movement("coffee", "bank", -400, "CHF", "payment")], { month: "2026-02" }));
  const draft = renderApp({ ...activity, pending: [pending], editing: "coffee" });
  assert.match(draft, /<form class="annotation-form" data-annotation="coffee" data-close-on-save data-draft>/);
  assert.doesNotMatch(draft, /name="payee"|data-open-link/);
});

test("each side of a transfer opens the other, and has no category to edit", () => {
  const data = makeLedger([
    statement("bank", [movement("sent", "bank", -5000, "CHF", "payment")]), statement("savings", [movement("received", "savings", 5000, "CHF", "payment")]),
  ]);
  data.transfers = { a: { debitId: "sent", creditId: "received", decision: "confirmed" } };
  const editing = (id: string) => renderApp({ ...state, ledger: data, view: "activity", categoryFilter: "internal", editing: id }).split('<dialog class="editor-dialog"')[1];
  assert.match(editing("sent"), /Transfer<\/span>To [\s\S]*Unlink/);
  assert.match(editing("sent"), /class="linked-payment" data-open-editor="received"/);
  assert.match(editing("received"), /class="linked-payment" data-open-editor="sent"/);
  assert.doesNotMatch(editing("sent"), /data-annotation/);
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

test("transaction search matches accents and displayed amounts, and ignores deleted payees", () => {
  const ledger = makeLedger([statement("bank", [movement("Café Central", "bank", -4170), movement("Other", "bank", -100)])]);
  for (const query of ["CAFE", "café céntral", "41.70", "41.7"])
    assert.deepEqual(activityTransactions({ ...state, ledger, query, personFilter: "person:gone" }).map(t => t.id), ["Café Central"], query);
});

test("category movers stay within the selected year", () => {
  const data = makeLedger([statement("november", [{ ...movement("shop", "bank", -4000, "CHF", "payment"), bookedOn: "2025-11-05" }], { month: "2025-11" })]);
  assert.match(renderApp({ ...state, period: "2026", ledger: { ...data, dashboard: { desktop: rows("movers") } } }), /No expenses in this period/);
});

test("a payment for another month is listed and edited under that month", () => {
  const paid = { ...movement("rent", "a", -1000), bookedOn: "2026-09-01" };
  const data = makeLedger([statement("rent", [paid], { month: "2026-09" })]);
  data.annotations = { rent: { category: "expense:rent", cadence: "monthly", month: "2026-08" } };
  const view = { ...state, ledger: data, view: "activity" as const };
  assert.deepEqual(["2026-08", "2026-09"].map((period) => activityTransactions({ ...view, period }).length), [1, 0]);
  const html = renderApp({ ...view, period: "2026-08", editing: "rent" });
  assert.match(html, /Monthly <small class="annotation-notes"><span>For Aug 2026<\/span>/);
  assert.match(html, /<option value="2026-08" data-short="Aug ’26" selected>Aug 2026/);
  assert.match(html, /<option value="2026-09" data-short="Sep ’26">Sep 2026/);
});

test("Sources shows each bank's login, and other pages say when one is about to end", () => {
  const day = (days: number) => new Date(Date.now() + days * 864e5).toISOString();
  const banks: AppState["banks"] = { callback: "https://finance.example/api/banks/callback", ready: true, logins: {
    intesa: { validUntil: day(100), fetching: false, fetched: day(0) },
    paypal: { validUntil: day(2.5), fetching: false, fetched: day(-1), error: "<b>No answer</b>" },
  } };
  const pages = ["revolut", "intesa", "paypal"].map((sourceItem) => renderApp({ ...state, view: "statements", banks, sourceItem }));
  const html = pages.join("");
  assert.match(pages[1], /<small>Login until [^<]+<\/small>[^]*<span>Updated [^<]+<\/span><button [^>]*aria-label="Refresh"/);
  assert.match(html, /data-source-item="intesa"[^>]*><span>Intesa Sanpaolo<small>Updated \d{4}-\d\d-\d\d<\/small>/);
  assert.match(html, /data-source-item="paypal"[^>]*><span>PayPal<span class="tag">Not updating<\/span>/);
  assert.match(html, /&lt;b&gt;No answer/);
  const actions = [...html.matchAll(/data-bank-action="(\w+)" value="(\w+)"/g)].map(([, action, bank]) => `${bank} ${action}`);
  assert.deepEqual(actions, ["revolut connect", "intesa refresh", "intesa disconnect", "paypal refresh", "paypal connect", "paypal disconnect"]);
  assert.doesNotMatch(html, /bank-reminder/);
  assert.match(renderApp({ ...state, view: "activity", banks }), /Bank login for PayPal ends in 3 days/);
  const ended = renderApp({ ...state, view: "activity", banks: { ...banks, logins: { intesa: { ...banks.logins.intesa!, ended: true } } } });
  assert.match(ended, /Bank login for Intesa Sanpaolo has ended/);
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

test("a payment for next January doesn't add an empty year to the period menu", () => {
  const next = new Date().getFullYear() + 1;
  const paid = { ...movement("rent", "a", -1000), bookedOn: `${next - 1}-12-20` };
  const data = makeLedger([statement("rent", [paid], { month: `${next - 1}-12` })]);
  data.annotations = { rent: { category: "expense:rent", cadence: "monthly", month: `${next}-01` } };
  assert.match(renderApp({ ...state, ledger: data, period: "" }), new RegExp(`data-last="${next - 1}-12"`));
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

test("the menu holds the display choices, Settings and the sign-out, and Settings asks before a token or a ledger is replaced", () => {
  const ledger = makeLedger([statement("a", [movement("coffee", "account", -350)])]);
  const page = (extra: Partial<AppState> = {}) => renderApp({ ...state, view: "settings", user: "<alice>", ledger, ...extra });
  assert.match(page({ view: "flow" }), /id="menu"[\s\S]*&lt;alice&gt;[\s\S]*Hide amounts[\s\S]*(?:Light|Dark) mode[\s\S]*data-view="settings"[\s\S]*id="sign-out"/);
  assert.match(page({ agents: [] }), /Claude<[\s\S]*Claude Code<[\s\S]*ChatGPT<[\s\S]*Codex<[\s\S]*OpenCode<[\s\S]*Other agents<[\s\S]*1 payment/);
  assert.doesNotMatch(page({ agents: [] }), /<dialog/);
  // Closing a dialog focuses the button whose ID is its editor key.
  const agents = [{ id: "c1", agent: "codex" as const, name: "Codex", created: "2026-05-01T10:00:00Z", token: "SECRET" }];
  for (const id of ["settings:token:codex", "settings:restore"]) assert.ok(page({ agents }).includes(`<button id="${id}"`), id);
  assert.match(page({ editing: "settings:token:codex" }), /<dialog[\s\S]*Replace the token of Codex\?/);
  // Each control of the main currencies holds the list it would save, the default first.
  assert.match(page(), /CHF<small>Swiss Franc · default<\/small>[\s\S]*data-currencies="EUR CHF"[^>]*>Make default<[\s\S]*data-currencies="CHF"[^>]*>Remove</);
  assert.match(page(), />Remove<[\s\S]*\+ Add currency<[\s\S]*<option value="CHF EUR USD">USD · US Dollar</);
  assert.match(page({ editing: "settings:restore", backup: new File([], "<old>.sqlite") }), /&lt;old&gt;\.sqlite takes the place of 1 payment,/);
});

test("Settings shows how to connect each agent, its token again, and what is connected", () => {
  const ledger = makeLedger([statement("a", [movement("coffee", "account", -350)])]);
  const page = (extra: Partial<AppState>) => renderApp({ ...state, view: "settings", ledger, ...extra });
  const connection = (agent: Agent, extra: Partial<Connection> = {}): Connection => ({ id: `id-${agent}`, agent, name: agents[agent], created: "2026-05-01T10:00:00Z", ...extra });
  // Signing in comes first, and the agents that the user connects on their own page need only the address.
  assert.match(page({ agents: [] }), /aria-pressed="true"[\s\S]*id="agent-title">Claude<[\s\S]*value="https:\/\/ledger\.example\/mcp"[\s\S]*href="https:\/\/claude\.ai\//);
  const codex = page({ agents: [], agentItem: "codex" });
  assert.match(codex, /value="sign-in"[^>]*aria-pressed="true"[\s\S]*value="codex mcp remove bogwrangler; codex mcp add bogwrangler --url https:\/\/ledger\.example\/mcp"/);
  assert.doesNotMatch(codex, /data-disconnect|Replace token/);
  assert.match(page({ agents: [], agentItem: "codex", agentToken: true }), /data-new-token="codex"[^>]*>Create token</);
  // An agent that only has a token opens on it.
  const withToken = [connection("codex", { token: "SECRET", used: "2026-05-02T10:00:00Z" })];
  assert.match(page({ agents: withToken }), /id="agent-title">Codex<[\s\S]*Bearer SECRET[\s\S]*data-replace-token="codex"[\s\S]*Token<small>Used 2026-05-02 [\s\S]*data-disconnect="id-codex"/);
  assert.doesNotMatch(page({ agents: withToken, agentItem: "codex", agentToken: false }), /SECRET/);
  assert.match(page({ agents: [connection("other", { name: "<Inspector>" })], agentItem: "other" }), /&lt;Inspector&gt;<small>Not used yet · since 2026-05-01/);
  // A phone opens an agent in a dialog.
  assert.doesNotMatch(page({ agents: withToken, compactChart: true }), /<dialog|SECRET/);
  assert.match(page({ agents: withToken, compactChart: true, agentItem: "codex" }), /<dialog class="flow-dialog agent-dialog"[\s\S]*SECRET[\s\S]*id="close-agent"/);
});
test("a page that the bar names keeps its title for screen readers only, and only the dashboard offers its layout and how to count", () => {
  const page = (view: AppState["view"], extra: Partial<AppState> = {}) => renderApp({ ...state, view, ledger: makeLedger([statement("a", [movement("coffee", "account", -350)])]), ...extra });
  for (const [view, title] of [["flow", "Dashboard"], ["activity", "Transactions"], ["organize", "Organize"], ["statements", "Sources"]] as const)
    assert.match(page(view), new RegExp(`<h1 class="visually-hidden">${title}</h1>`));
  assert.match(page("settings"), /<h1>Settings<\/h1>/);
  assert.match(page("flow"), /id="menu"[\s\S]*Edit layout[\s\S]*data-widget="summary"[\s\S]*Spread yearly bills[\s\S]*Net out repayments/);
  assert.doesNotMatch(page("activity"), /Edit layout|id="basis"/);
  const withoutSummary = page("flow", { dashboardEdit: undefined, ledger: { ...makeLedger([statement("a", [movement("coffee", "account", -350)])]), dashboard: { desktop: [{ id: "pace", width: "column" }], mobile: [{ id: "pace", width: "column" }] } } });
  assert.equal(withoutSummary.match(/id="basis"/g)?.length, 1);
  assert.doesNotMatch(withoutSummary, /data-widget="summary"/);
});
test("Settings shows how to set up bank access only until it is, and Sources leads there", () => {
  const callback = "https://ledger.example/api/banks/callback";
  const page = (view: AppState["view"], banks: AppState["banks"]) => renderApp({ ...state, view, banks, sourceItem: "revolut" });
  assert.match(page("settings", { ready: false, logins: {} }), /Needs an HTTPS address/);
  assert.match(page("settings", { callback, ready: false, logins: {} }), /Not set up[\s\S]*Register a Production app[\s\S]*Choose key file/);
  const ready = page("settings", { callback, ready: true, logins: {} });
  assert.match(ready, /No bank connected[\s\S]*Replace key file[\s\S]*Redirect URL/);
  assert.doesNotMatch(ready, /Register a Production app/);
  assert.match(page("statements", { callback, ready: false, logins: {} }), /Connect in Settings/);
  assert.doesNotMatch(page("statements", { ready: false, logins: {} }), /Connect/);
});
