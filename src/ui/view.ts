import { banks as bankIds, daysLeft, type BankStatus } from "../core/banks";
import { sourceLabels, type Annotations, type Direction, type Ledger, type SourceId, type Transaction } from "../core/model";
import { isFeed, changes, collisions, reportDate, type Blob, type FieldValue } from "../core/sources";
import { accountIndex, allTransactions, recentTransactions, coverage, inSource, isPayPalFunding, latestDate, transactionById } from "../core/ledger";
import { confirmedTransactionIds, internalTransactionIds, ledgerTransfers, ruleTransfers, transferDecision } from "../core/transfers";
import { applyImportDraft, previewImport } from "../core/ledger-state";
import { cashFlows, groupSmallParties, topPayees, type FlowLink } from "../core/flows";
import { balanceHistory, categoryMovers, categoryVisits, dashboardMonths, holidayTrips, peopleList, recurringPayments, sharedRows } from "../core/insights";
import {
  balanceChart, flatten, incomeWedges, moversChart, recurringList, savingsRate, sunburst, sunburstCollector, tripRange, tripsList, visitsList,
  type Selectable,
} from "./insights";
import { canStretch, dashboardLayout, hasWidgetHeight, widgetTitles, type DashboardWidget, type WidgetPlacement, type WidgetWidth, optionDefaults, type WidgetOptions } from "../core/dashboard";
import { accountBalances, averageIncome, dashboardEditBar, expenseTreemap, monthlySpending, paceChart, peopleCashFlow, rankedPayees, sharedExpenses, type DashboardEditor, widgetEditControls, yearPaceChart } from "./dashboard";
import { spendingPace, yearlyPace } from "../core/spending-pace";
import { inPeriod, reportingPeriod } from "../core/period";
import { monthRange, transactionDate } from "../core/dates";
import { transactionValueIn } from "../core/fx";
import { sumKnown } from "../core/money";
import { amountLabel, bookingDateNote, hideAmounts, currencySelector, displayedDate, empty, escape, filterSelect, icon, moneyLabel, option, plural, sectionHeading, segmented, statementText, tip, totals } from "./html";
import { periodPicker } from "./period";
import { sankey } from "./sankey";
import type { Agent } from "../core/agents";
import type { ImportUndo } from "../core/storage";
import { settingsDialog, settingsPage, type AgentCommand } from "./settings";
import { sourcesPage, undoDialog, undoLastImport } from "./sources";
import { allCategories, categoryIndex, categories, assignedCategory, directionOf, hasHolidayLabel, payeeFor, reportedOn, resolveAnnotation } from "../core/categories";
import { annotationDialog, transactionDetails, annotationToggle, categoryOptions, editorButton } from "./annotations";
import { organizeDelete, organizePage, type OrganizeSelection } from "./organize";
import { payeeOptions } from "./people";
import { linkDialog, type LinkSelection } from "./links";
import { dayLabel, placeCalendar, placesMap, topPlaces } from "./places";
import { groupTotals, mapBubbles, mapZoomLevels, paymentPlaces, placeDays, placeGroups, placeLevels, placeOrder, placeTotals, type PlaceLevel, type PlaceTotal } from "../core/places";
import { personTotals, transactionLabel } from "../core/people";
import { fold } from "../core/identity";
import { derived, getOrAdd } from "../core/memo";

const sources = Object.entries(sourceLabels).map(([id, label]) => ({ id: id as SourceId, label }));

export interface AppState {
  ledger: Ledger;
  view: "flow" | "activity" | "statements" | "organize" | "settings";
  currency: string;
  source: SourceId | "";
  query: string;
  period: string;
  categoryFilter?: string;
  personFilter?: string;
  organize?: OrganizeSelection;
  organizeQuery?: string;
  linking?: LinkSelection;
  /** The open editor: a transaction ID, or Organize's delete dialog. While linking it waits behind the payment picker. */
  editing?: string;
  transactionResults?: string[];
  flowSelection: string;
  flowWidget?: DashboardWidget;
  flowPage?: number;
  dashboardEdit?: DashboardEditor;
  /** Card variants chosen while browsing, such as the sunburst's direction; they override the layout's defaults. */
  choices?: WidgetOptions;
  page: number;
  busy: boolean;
  loading?: boolean; // no ledger has arrived yet, so there is nothing to show
  notice: string;
  pending: Blob[]; // parsed files awaiting review
  pendingFiles: Uint8Array<ArrayBuffer>[]; // and their contents
  banks?: BankStatus;
  /** The imported statements whose original file the server keeps. */
  files: string[];
  /** The bank selected on the Sources page. */
  sourceItem?: string;
  importMessages: string[];
  draftAnnotations?: Annotations;
  draftTrips?: Ledger["trips"];
  importPage?: number;
  importQuery?: string;
  basis?: "allocated" | "booked";
  /** Linked repayments and refunds reduce their purchase instead of counting as income. */
  netRepayments?: boolean;
  compactChart: boolean;
  dark: boolean;
  /** Amounts show as shares of a total, or blurred, for showing the app to others. */
  hideAmounts: boolean;
  user?: string;
  /** The agents that have a token. */
  agents?: Agent[];
  agentCommand?: AgentCommand;
  /** A backup waiting for a yes to replace the ledger. */
  backup?: File;
  /** What undoing the last import would change, asked before its dialog opens. */
  undo?: ImportUndo;
}

export const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

/** The dashboard profile on screen: the one being edited, else the one for this window's width. */
export const activeProfile = (state: AppState) => state.dashboardEdit?.profile ?? (state.compactChart ? "mobile" : "desktop");

function matchesQuery(transaction: Transaction, query: string, description = "") {
  return fold(`${description} ${transaction.description} ${transaction.counterparty ?? ""} ${(transaction.amount.minor / 100).toFixed(2)}`).includes(query);
}

/** The payee filter, unless its person or business has been deleted. */
const payeeFilter = ({ ledger, personFilter = "" }: AppState) =>
  personFilter === "unassigned" || ledger.connections?.people[personFilter] || ledger.connections?.businesses?.[personFilter] ? personFilter : "";

/** A value computed once, on first use. */
function lazy<T>(make: () => T) {
  let value: { value: T } | undefined;
  return () => (value ??= { value: make() }).value;
}

/** The variant a card shows: one chosen while editing or browsing, else the layout's default, else the built-in one. */
export function widgetChoice(state: AppState, id: DashboardWidget): string {
  const editor = state.dashboardEdit;
  const profile = activeProfile(state);
  return (editor ? editor.options[profile]?.[id] : state.choices?.[id]) ?? state.ledger.dashboardOptions?.[profile]?.[id] ?? optionDefaults[id] ?? "";
}

/** Chooses a card variant: in the layout editor it becomes the layout's default, otherwise it lasts until the tab closes. */
export function setWidgetChoice(state: AppState, id: DashboardWidget, value: string) {
  const editor = state.dashboardEdit;
  if (editor) editor.options[editor.profile] = { ...editor.options[editor.profile], [id]: value };
  else state.choices = { ...state.choices, [id]: value };
}

export function renderApp(state: AppState, logo: string): string {
  const { ledger, view, currency } = state;
  hideAmounts(state.hideAmounts);
  const period = reportingPeriod(state.period);
  const reporting = view === "flow" || view === "activity";
  const transactions = allTransactions(ledger);
  const accounts = accountIndex(ledger);
  const candidates = reporting ? ledgerTransfers(ledger) : [];
  const confirmed = reporting ? internalTransactionIds(ledger) : new Set<string>();
  const accountLabel = (id: string) => escape(accounts.get(id)?.label ?? id);
  const fromSource = inSource(ledger, state.source);
  const selected = (transaction: Transaction) => inPeriod(reportedOn(ledger, transaction), period) && fromSource(transaction);
  // Kept per ledger revision and arguments, so opening a selection or changing a card's variant reuses it.
  const cached = <T>(name: string, args: unknown[], make: () => T) => derived(ledger, `view:${name}:${JSON.stringify(args)}`, make);
  const filters = [period.from, period.to, state.source, currency];

  function table(
    rows: Transaction[],
    allocations?: Map<string, number>,
    draft?: { ledger: Ledger; internal: Set<string> },
  ) {
    const data = draft?.ledger ?? ledger;
    const rowAccounts = draft ? accountIndex(data) : accounts;
    const internal = draft?.internal ?? confirmed;
    const showAllocation = rows.some(({ id }) => allocations?.has(id));
    const showConversion = !draft && rows.some(({ amount }) => amount.currency !== currency);
    return `<div class="table-scroll transaction-list" role="region" aria-label="${draft ? "New transactions" : "Transactions"}" tabindex="0"><table class="transaction-table"><thead><tr><th>Date / account</th><th>Description</th><th>Category</th><th class="number">Amount</th>${showConversion ? `<th class="number converted-amount">In ${currency}</th>` : ""}${showAllocation ? `<th class="number">Counted · ${currency}</th>` : ""}</tr></thead><tbody>
      ${rows.map((transaction) => {
        const value = showConversion ? transactionValueIn(transaction, currency, ledger.quotes) : undefined;
        const converted = value === undefined ? "Rate needed" : moneyLabel(value, currency);
        const counted = showAllocation ? allocations?.get(transaction.id) ?? transactionValueIn(transaction, currency, ledger.quotes) : undefined;
        const paired = internal.has(transaction.id);
        const account = rowAccounts.get(transaction.accountId)?.label ?? transaction.accountId;
        const category = !paired ? annotationToggle(data, transaction, Boolean(draft))
          : draft ? "Internal transfer" : editorButton(transaction, "Internal transfer", [], undefined, "Open");
        return `<tr><td>${displayedDate(transaction)}<small>${escape(account)}</small></td>
          <td class="description-cell">${transactionDetails(data, transaction, draft ? "import" : "saved")}</td>
          <td class="category-cell">${category}</td>
          <td class="number posted-amount amount-${directionOf(transaction)}">${amountLabel(transaction.amount)}${
            showConversion && transaction.amount.currency !== currency ? `<small>${converted}</small>` : ""}</td>
          ${showConversion ? `<td class="number converted-amount">${converted}</td>` : ""}
          ${showAllocation ? `<td class="number supplemental-amount${allocations?.has(transaction.id) ? "" : " counted-whole"}" data-label="Counted · ${currency}">${counted === undefined ? "Rate needed" : moneyLabel(Math.abs(counted), currency)}</td>` : ""}</tr>`;
      }).join("")}</tbody></table></div>`;
  }

  function imports() {
    if (!state.pending.length && !state.importMessages.length) return "";
    const heading = `${sectionHeading("Import review", '<button id="dismiss">Discard import</button>')}
      ${state.importMessages.map((message) => `<p class="error">${escape(message)}</p>`).join("")}`;
    if (!state.pending.length) return `<section>${heading}</section>`;
    let preview: ReturnType<typeof importEntries>;
    let importInternal: Set<string>;
    try {
      preview = importEntries(state);
      importInternal = internalTransactionIds(preview.ledger);
    } catch (error) {
      return `<section>${heading}<p class="error">${escape(errorMessage(error))}</p>
        <button id="save-import" class="primary-button" disabled>Save import</button></section>`;
    }
    const { ledger: merged, newTransactions, report, twins } = preview;
    const gained = new Map<string, number>();
    for (const { fields } of report.enriched) for (const field of fields) gained.set(field, (gained.get(field) ?? 0) + 1);
    const { ledger: draft } = applyImportDraft(merged, state.draftAnnotations, state.draftTrips);
    const pageSize = 25;
    const query = fold((state.importQuery ?? "").trim());
    const rows = !query ? newTransactions : newTransactions.filter((transaction) =>
      matchesQuery(transaction, query, transactionLabel(draft, transaction)),
    );
    const pages = Math.max(1, Math.ceil(rows.length / pageSize));
    const page = Math.min(state.importPage ?? 0, pages - 1);
    const changedValue = (account: string, value: FieldValue) => typeof value === "number" ? moneyLabel(value, merged.sources.accounts[account].currency)
      : typeof value === "string" ? statementText(value) : Array.isArray(value) ? statementText(value.join(", ")) : amountLabel(value);
    const editing = state.linking ? undefined : newTransactions.find(({ id }) => id === state.editing);
    return `<section>${heading}
      ${state.pending.flatMap((blob) => Object.values(blob.documents)).map((document) => `<div class="import-row"><strong>${escape(document.filename)}</strong>
        <small>${span(document.coverage)}</small></div>`).join("")}
      <p>${plural(newTransactions.length, "new transaction")}.</p>
      ${report.enriched.length ? `<p>Details added to ${plural(report.enriched.length, "known movement")}: ${[...gained].map(([field, count]) => `${fieldName(field)} (${count})`).join(", ")}.</p>` : ""}
      ${report.changed.length ? `<p>${plural(report.changed.length, "value")} changed since earlier files. The newer file is kept:</p>
        <ul>${report.changed.slice(0, 5).map(({ entry, field, from, to }) => `<li>${reportDate(entry)} ${statementText(entry.description)}: ${fieldName(field)} ${changedValue(entry.account, from)} → ${changedValue(entry.account, to)}</li>`).join("")}</ul>
        ${report.changed.length > 5 ? `<p>and ${report.changed.length - 5} more.</p>` : ""}` : ""}
      ${twins ? `<p class="error">After saving, check ${plural(twins, "movement")} on the Sources page: found in two files of one format that cover different days.</p>` : ""}
      <button id="save-import" class="primary-button">Save import</button>
      ${newTransactions.length ? `<h2>Annotate new transactions</h2>
        <label>Search new transactions<input id="import-search" type="search" value="${escape(state.importQuery)}"></label>
        <div data-results="import">${rows.length ? `${table(rows.slice(page * pageSize, (page + 1) * pageSize), undefined, { ledger: draft, internal: importInternal })}
        ${pagination(page, pages, "importPage")}` : empty("No matching new transactions.")}</div>` : ""}
      ${editing ? annotationDialog(draft, editing, true) : ""}
    </section>`;
  }

  function flow() {
    const editor = state.dashboardEdit;
    const profile = activeProfile(state);
    const compact = profile === "mobile";
    const layout = editor?.changes[profile] ?? dashboardLayout(ledger, profile);
    const visible = new Set(layout.map(({ id }) => id));
    const sunburstDirection = widgetChoice(state, "sunburst") as Direction;
    const condensed = widgetChoice(state, "sankey") === "condensed";
    const [placesLevel, calendarLevel] = [widgetChoice(state, "places"), widgetChoice(state, "calendar")] as PlaceLevel[];
    const sunburstData = visible.has("sunburst") && sunburstDirection === "expense"
      ? sunburstCollector(categoryIndex(ledger)) : undefined;
    const flowData = { netRepayments: state.netRepayments };
    const flows = cashFlows(ledger, period, currency, state.source, state.basis, { ...flowData, onExpense: sunburstData?.onExpense });
    // What the Cash flow card draws and opens: all time has hundreds of payees, too many for one column.
    const drawnFlows = lazy(() => condensed ? flows : groupSmallParties(flows));
    const cashMissing = flows.missingIncomeRates + flows.missingExpenseRates;
    const summary = [
      ["Income", flows.income, "income", !flows.missingIncomeRates],
      ["Expenses", flows.expenses, "expense", !flows.missingExpenseRates],
      ["Net cash flow", flows.income - flows.expenses, flows.income < flows.expenses ? "expense" : "income", !cashMissing],
      ["Internal transfers", flows.transfers, "neutral", !flows.missingTransferRates],
    ] as const;
    const detailsWidget = state.flowWidget ?? "sankey";
    const expenseComplete = flows.missingExpenseRates === 0;
    const sunburstComplete = sunburstDirection === "income" ? flows.missingIncomeRates === 0 : expenseComplete;
    const latest = () => cached("latest", [state.source], () => latestDate(ledger, state.source));
    // Year-based widgets use the selected year, or the whole history when no period is selected.
    const year = state.period.slice(0, 4);
    const yearPeriod = year ? reportingPeriod(year) : period;
    const reference = () => [period.to, latest()].sort()[0];
    const sourceTransactions = () => transactions.filter(fromSource);
    const trips = () => cached("trips", [currency, yearPeriod, state.source], () =>
      holidayTrips(ledger, transactions, confirmed, currency, yearPeriod, state.source)
        .map((trip) => ({ ...trip, name: trip.name ?? tripRange(trip.from, trip.to) })));
    const recurring = () => cached("recurring", [state.source, currency, reference()], () =>
      recurringPayments(ledger, sourceTransactions(), confirmed, currency, reference()));
    const visits = () => cached("visits", [state.period, latest(), currency, state.source, state.basis, Boolean(state.netRepayments)], () =>
      categoryVisits(ledger, state.period, latest(), currency, state.source, state.basis, flowData));
    const wedges = lazy(() => sunburstDirection === "income" ? incomeWedges(flows) : sunburstData?.build() ?? []);
    const placed = () => cached("placed", [], () => paymentPlaces(ledger, transactions, confirmed));
    const places = () => cached("places", filters, () => placeTotals(ledger, transactions, placed(), currency, selected));
    const selectedTransactions = () => cached("selected", filters, () => transactions.filter(selected));
    const shared = () => cached("shared", filters, () => sharedRows(ledger, selectedTransactions(), currency, confirmed));
    const peopleRows = () => cached("people", filters, () => peopleList(ledger, personTotals(ledger, currency, selectedTransactions(), confirmed)));
    // Groups come from the whole ledger's places, so a town stays in the same area whichever period is shown.
    const order = () => cached("place order", [], () => placeOrder(placed()));
    const groupsAt = (level: PlaceLevel) => cached("place groups", [level], () => placeGroups(order(), level));
    const totalsAt = (level: PlaceLevel) => cached("place totals", [...filters, level], () => groupTotals(places().places, level, groupsAt(level)));
    const placeRateNote = () => places().missing ? empty(`Exchange rates needed for ${plural(places().missing, "payment")}.`) : "";
    // The map shows every level as it zooms, so any of them can open details.
    const mapLevels = () => mapZoomLevels.map(([level]): [PlaceLevel, PlaceTotal[]] => [level, totalsAt(level)]);
    // The calendar shows the selected year, or the latest year with a known place.
    const calendarYear = lazy(() => {
      if (year) return year;
      const latestPlace = recentTransactions(ledger).find(t => fromSource(t) && placed().has(t.id));
      return latestPlace ? transactionDate(latestPlace).slice(0, 4) : String(new Date().getFullYear());
    });
    const days = () => cached("days", [state.source, calendarYear(), currency], () =>
      placeDays(ledger, sourceTransactions(), placed(), reportingPeriod(calendarYear()), currency));
    const dayChoices = () => [...days()].map(([date, spots]) => ({
      id: `day:${date}`, name: `${dayLabel(date)} · ${spots.map(({ place }) => place.name).join(", ")}`,
      value: sumKnown(spots.map(({ value }) => value)), transactionIds: spots.flatMap(({ transactionIds }) => transactionIds),
    }));
    const flowBased = ["sankey", "expenses", "payees", "sunburst", "visits"].includes(detailsWidget);
    const detailComplete = detailsWidget === "sankey" ? cashMissing === 0 : detailsWidget === "sunburst" ? sunburstComplete : !flowBased || expenseComplete;
    const payees = expenseComplete && visible.has("payees") ? topPayees(flows) : [];
    // What each widget's selections open; the other widgets select cash-flow links.
    const choices: Partial<Record<DashboardWidget, () => (Selectable | FlowLink)[]>> = {
      sankey: () => drawnFlows().links, payees: () => payees, sunburst: () => flatten(wedges()), trips, recurring: () => reference() ? recurring().rows : [],
      people: peopleRows, shared, visits: () => visits().rows, map: () => mapLevels().flatMap(([, totals]) => totals), places: () => totalsAt(placesLevel), calendar: dayChoices,
    };
    const selection = !editor && state.flowSelection && detailComplete && visible.has(detailsWidget)
      ? (choices[detailsWidget]?.() ?? flows.links).find(link => link.id === state.flowSelection) : undefined;
    const selectedIn = (widget: DashboardWidget) => detailsWidget === widget ? selection?.id ?? "" : "";

    const missing = visible.has("summary") ? flows.missingRates : visible.has("sankey") ? cashMissing + flows.missingInvestmentRates
      : visible.has("expenses") || visible.has("payees") ? flows.missingExpenseRates : 0;
    const details = () => {
      if (!selection) return "";
      const names = new Map(drawnFlows().nodes.map(node => [node.id, node.label]));
      const ids = new Set(selection.transactionIds);
      const rows = recentTransactions(ledger).filter(({ id }) => ids.has(id));
      const pages = Math.ceil(rows.length / 50), page = Math.min(state.flowPage ?? 0, pages - 1);
      const title = "name" in selection ? escape(selection.name)
        : `${escape(names.get(selection.from))} → ${escape(names.get(selection.to))}`;
      return `<dialog class="flow-dialog" id="flow-details" aria-labelledby="flow-details-title">
        <div class="editor-heading"><h2 id="flow-details-title">${title}</h2><small>${["trips", "shared"].includes(detailsWidget) ? "Your cost " : ""}${selection.value === undefined ? "Rate needed" : moneyLabel(selection.value, currency)} · ${plural(ids.size, "transaction")}</small></div>
        <div class="flow-dialog-body">${table(rows.slice(page * 50, page * 50 + 50), flowBased ? flows.allocations : undefined)}
          ${pagination(page, pages, "flowPage")}</div>
        <div class="dialog-actions"><button type="button" id="clear-flow" autofocus>Close</button></div>
      </dialog>`;
    };
    const monthsFrom = (lead: number) => cached("months", [state.period, latest(), currency, state.source, state.basis, Boolean(state.netRepayments), lead], () =>
      dashboardMonths(ledger, state.period, latest(), currency, state.source, state.basis, flowData, lead));
    const months = () => monthsFrom(0);
    const paceCategories = visible.has("pace") ? categories(ledger, "expense").filter(({ id }) => id !== "expense:investments") : [];
    const paceCategory = paceCategories.find(category => category.id === widgetChoice(state, "pace"))?.id ?? "";
    const monthlyPeriod = state.period.length === 7;
    const unavailable = empty("Exchange rates needed.");
    const widgets = {
      summary: () => totals(summary.map(([label, value, kind, complete]) =>
        [label, complete ? moneyLabel(value, currency, flows.missingIncomeRates ? undefined : flows.income) : "—", kind])) + (editor ? "" : countingSwitches()),
      expenses: (width: WidgetWidth) => expenseComplete
        ? expenseTreemap(flows, currency, selectedIn("expenses"),
          compact ? 360 : { column: 550, wide: 900, row: 1300 }[width])
        : unavailable,
      monthly: () => monthlySpending(months(), state.period, currency),
      pace: () => {
        const today = new Date().toLocaleDateString("sv-SE");
        const args = [paceCategory, today, ledger, currency, state.source, state.basis, flowData] as const;
        return monthlyPeriod ? paceChart(spendingPace(state.period, ...args), currency)
          : year ? yearPaceChart(cached("year pace", [year, paceCategory, today, currency, state.source, state.basis, Boolean(state.netRepayments)], () => yearlyPace(year, ...args)), currency)
          : empty("Choose a month or a year to compare spending.");
      },
      comparison: () => monthlySpending(months(), state.period, currency, true),
      payees: () => expenseComplete ? rankedPayees(payees, currency, selectedIn("payees"), flows.expenses) : unavailable,
      people: () => peopleCashFlow(peopleRows(), currency, selectedIn("people")),
      shared: () => sharedExpenses(shared(), currency, selectedIn("shared")),
      balances: () => accountBalances(ledger, currency, state.source, new Map(sources.map(({ id, label }) => [id, label]))),
      sunburst: () => sunburstComplete
        ? sunburst(wedges(), currency, selectedIn("sunburst"), sunburstDirection) : unavailable,
      history: () => {
        const end = latest().slice(0, 7);
        const firstStatement = coverage(ledger, state.source).map(({ from }) => from).sort()[0]?.slice(0, 7);
        const last = year && `${year}-12` < end ? `${year}-12` : end;
        const first = year && firstStatement && `${year}-01` > firstStatement ? `${year}-01` : firstStatement;
        if (!first || first > last) return empty("No balances for this selection.");
        const span = monthRange(first, last);
        return balanceChart(cached("balances", [span, currency, state.source], () => balanceHistory(ledger, span, currency, state.source)),
          currency, state.period || last);
      },
      movers: () => {
        const month = monthlyPeriod ? state.period : reference().slice(0, 7);
        return month && month >= period.from.slice(0, 7) ? moversChart(categoryMovers(ledger, month, latest(), currency, state.source, state.basis, flowData), month, currency)
          : empty("No expenses in this period.");
      },
      visits: () => visitsList(visits(), state.period, currency, selectedIn("visits")),
      savings: () => savingsRate(months(), state.period, currency, monthsFrom(2).slice(0, 2)),
      trips: () => tripsList(trips(), currency, selectedIn("trips")),
      recurring: () => reference() ? recurringList(recurring(), reference(), currency, selectedIn("recurring"), averageIncome(months()))
        : empty("No payments yet."),
      map: (width: WidgetWidth) => placesMap(places().places, cached("map bubbles", filters, () => mapBubbles(mapLevels())), compact ? "compact" : width, currency, selectedIn("map")) + placeRateNote(),
      places: () => topPlaces(totalsAt(placesLevel), categoryIndex(ledger), currency, selectedIn("places")) + placeRateNote(),
      calendar: () => placeCalendar(days(), calendarYear(), state.period.slice(5), currency, selectedIn("calendar"), calendarLevel, compact, groupsAt(calendarLevel)),
      sankey: (width: WidgetWidth) => cashMissing === 0
        ? sankey(drawnFlows(), currency, selectedIn("sankey"), condensed, compact || width === "column", !compact && width === "wide")
        : unavailable,
    };
    const choiceSelect = (id: DashboardWidget, label: string, options: readonly (readonly [string, string])[], current: string) =>
      `<select data-widget-choice="${id}" data-focus="choice:${id}" aria-label="${escape(label)}">${options.map(([value, text]) =>
        option(value, text, value === current)).join("")}</select>`;
    // They change every card, but the totals most of all. Without a Summary they stay above the cards.
    const countingSwitches = () => `<div class="counting">
      <button type="button" id="basis" class="switch" role="switch" aria-checked="${state.basis !== "booked"}"
        ${tip({ note: "A bill marked yearly counts a twelfth in each month it covers, instead of all on the day you paid." }, false)}>Spread yearly bills</button>
      <button type="button" id="net-repayments" class="switch" role="switch" aria-checked="${Boolean(state.netRepayments)}"
        ${tip({ note: "Repayments and refunds lower the purchase they paid back, instead of counting as income." }, false)}>Net out repayments</button></div>`;
    const chartControls: Partial<Record<DashboardWidget, () => string>> = {
      sankey: () => `<button type="button" class="switch" role="switch" data-widget-choice="sankey" value="${condensed ? "detailed" : "condensed"}"
        data-focus="choice:sankey" aria-checked="${!condensed}">Detailed view</button>`,
      sunburst: () => segmented("Sunburst view", 'data-widget-choice="sunburst"', [["expense", "Expenses"], ["income", "Income"]], sunburstDirection),
      places: () => choiceSelect("places", `Group ${widgetTitles.places} by`, placeLevels, placesLevel),
      calendar: () => choiceSelect("calendar", `Group ${widgetTitles.calendar} by`, placeLevels, calendarLevel),
      shared: () => '<small class="shared-cost-heading">Your cost</small>',
      pace: () => year ? choiceSelect("pace", "Spending pace category",
        [["", "All categories"], ...paceCategories.map(({ id, name }) => [id, name] as const)], paceCategory) : "",
    };
    const renderWidget = ({ id, width, expanded }: WidgetPlacement, index: number) => {
      const title = widgetTitles[id];
      const content = widgets[id](width);
      const controls = editor ? widgetEditControls(id, index, layout.length) : undefined;
      const chartControl = chartControls[id]?.() ?? "";
      // Sits in the heading, so editing does not change card heights and the layout stays as it is outside edit mode.
      const heightControl = editor && hasWidgetHeight(id) ? segmented(`List height for ${title}`, `data-widget-height="${id}"`,
        [["", "Scroll"], ["1", "Full height"]], expanded ? "1" : "", "widget-height") : "";
      return `<section class="dashboard-widget" data-widget="${id}" data-width="${width}"${expanded ? " data-widget-expanded" : ""}${canStretch({ id, expanded }) ? " data-widget-stretch" : ""}${editor ? " data-widget-edit" : ""}>
        <div class="widget-heading">${controls?.move ?? ""}<h2>${title}</h2>${chartControl}${controls ? heightControl + controls.remove : ""}</div>
        ${editor ? `<div inert>${content}</div>` : content}
        ${editor && !compact ? ["left", "right"].map(edge => `<div class="widget-resize" role="slider" tabindex="0"
          data-widget-resize="${id}" data-resize-edge="${edge}" data-focus="widget:${id}:resize:${edge}"
          aria-label="Resize ${title} from the ${edge}" aria-valuemin="1"
          aria-valuetext="${{ column: "One column", wide: "Two columns", row: "Full width" }[width]}"></div>`).join("") : ""}
      </section>`;
    };
    const cards = layout.map(renderWidget).join("");
    return `<div class="dashboard${editor ? " dashboard-editing" : ""}">
      ${!editor && missing ? `<small>${plural(missing, "movement")} without an exchange rate yet.</small>` : ""}
      ${editor ? dashboardEditBar(profile, layout, state.notice) : ""}
      ${editor || layout.some(({ id }) => id === "summary") ? "" : countingSwitches()}
      <div class="dashboard-workspace${editor ? compact ? " layout-phone" : " layout-desktop" : ""}">
        <div class="dashboard-grid">${cards || `<section class="dashboard-widget">${empty("No widgets selected.")}</section>`}</div>
      </div>
      ${details()}
    </div>`;
  }

  function activity() {
    const filter = state.categoryFilter ?? "";
    const internal = filter === "internal";
    const filtered = activityTransactions(state);
    const moves = internal ? transfers() : [];
    const pages = Math.max(1, Math.ceil((internal ? moves : filtered).length / 50));
    const page = Math.min(state.page, pages - 1);
    const onPage = <T>(rows: T[]) => rows.slice(page * 50, page * 50 + 50);
    return `<section><div class="transaction-filters"><label><input id="search" type="search" placeholder="Search transactions" value="${escape(state.query)}" aria-label="Search transactions"/></label>
      <label><select id="category-filter" aria-label="Category"><option value="" data-short="Normal">Normal transactions</option>${option("uncategorized", "Uncategorized", filter === "uncategorized")}${option("new", "New from your banks", filter === "new", 'data-short="New"')}${
        option("internal", "Internal transfers", internal, 'data-short="Transfers"')}${option("holidays", "Holiday expenses", filter === "holidays", 'data-short="Holidays"')}${categoryOptions(allCategories(ledger), filter)}</select></label>
      <label><select id="person-filter" aria-label="Payee" data-searchable>${option("", "All payees")}${option("unassigned", "No person or business", state.personFilter === "unassigned")}${payeeOptions(ledger, state.personFilter)}</select></label>
      <div class="filter-actions"><span data-results="count">${internal ? plural(moves.length, "transfer") : plural(filtered.length, "transaction")}</span><button id="refresh-results" class="quiet-button">Refresh results</button></div></div>
      <div data-results="list">${internal ? moves.length ? transferTable(onPage(moves)) : empty("No matching transfers in this period.")
        : filtered.length ? table(onPage(filtered)) : empty("No matching transactions.")}${pagination(page, pages)}</div>
      ${internal ? transferRules() : ""}
    </section>`;
  }

  /** Every transfer that matches the filters, newest first. */
  function transfers() {
    const query = fold(state.query.trim());
    const showTransfers = ["", "unassigned"].includes(payeeFilter(state));
    const visible = candidates.filter(({ debitId, creditId }) => {
      const legs = [transactionById(ledger, debitId)!, transactionById(ledger, creditId)!];
      return showTransfers && legs.some(selected) && legs.some((leg) => matchesQuery(leg, query));
    });
    const paired = confirmedTransactionIds(ledger);
    const unmatched = transactions.filter((transaction) => showTransfers && isPayPalFunding(transaction)
      && !paired.has(transaction.id) && selected(transaction) && matchesQuery(transaction, query));
    // What the statements say about each leg, and why they match.
    const row = (legs: Transaction[], title: string, status: string, reasons: string[] = []) => {
      const [sent, received = sent] = legs;
      const arrived = displayedDate(received) === displayedDate(sent) ? "" : `<small>arrived ${displayedDate(received)}</small>`;
      const other = received.amount.currency === sent.amount.currency && received.amount.minor === -sent.amount.minor || received === sent ? "" : `<small>→ ${amountLabel(received.amount)}</small>`;
      return { date: transactionDate(sent), html: `<tr><td>${displayedDate(sent)}${arrived}</td>
        <td class="description-cell"><details class="payment-details" data-focus="transfer:${escape(sent.id)}:${escape(received.id)}"><summary>${title}</summary>
          ${legs.map((leg) => `<pre>${statementText(leg.description)}</pre>${bookingDateNote(leg)}`).join("")}${reasons.length ? `<small>${escape(reasons.join(" · "))}</small>` : ""}</details></td>
        <td class="category-cell">${status}</td>
        <td class="number transfer-amount">${amountLabel({ ...sent.amount, minor: Math.abs(sent.amount.minor) })}${other}</td></tr>` };
    };
    const matches = visible.map((candidate) => {
      const debit = transactionById(ledger, candidate.debitId)!, credit = transactionById(ledger, candidate.creditId)!;
      const decision = transferDecision(candidate, ledger.transferDecisions);
      const status = decision === "confirmed"
        ? editorButton(debit, candidate.link ? "Linked manually" : ledger.transferDecisions[candidate.id] ? "Merged" : "Automatically merged", [], undefined, "Open")
        : `<div class="transfer-review"><span>${decision ? "Separate" : "Needs review"}</span>${decision ? "" : `<button type="button" data-separate="${escape(candidate.id)}">Ignore</button>`}
          <button type="button" class="${decision ? "" : "primary-button"}" data-confirm="${escape(candidate.id)}">Merge</button></div>`;
      return row([debit, credit], `${accountLabel(debit.accountId)} → ${accountLabel(credit.accountId)}`, status, candidate.reasons);
    });
    const funding = unmatched.map((transaction) => row([transaction], `Bank / card → ${accountLabel(transaction.accountId)}`,
      editorButton(transaction, "PayPal funding", ["No bank payment found"], undefined, "Open")));
    const ruled = transactions.flatMap((transaction) => {
      const rule = ruleTransfers(ledger).get(transaction.id);
      return rule && showTransfers && selected(transaction) && matchesQuery(transaction, query)
        ? [row([transaction], `${accountLabel(transaction.accountId)} → ${sourceLabels[rule.to]}`,
          editorButton(transaction, "Always a transfer", ["No receipt found"], undefined, "Open"))] : [];
    });
    return [...matches, ...funding, ...ruled].sort((a, b) => b.date.localeCompare(a.date)).map(({ html }) => html);
  }

  const transferTable = (rows: string[]) => `<div class="table-scroll transaction-list" role="region" aria-label="Transfers" tabindex="0"><table class="transaction-table">
    <thead><tr><th>Date</th><th>Accounts</th><th>Match</th><th class="number">Amount</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`;

  function transferRules() {
    const rules = ledger.transferRules ?? [];
    const source = (name: string, title: string, selected: string) => `<label>${title}<select name="${name}" data-focus="transfer-rule:${name}">${
      sources.map(({ id, label }) => option(id, label, id === selected)).join("")}</select></label>`;
    return `<div class="transfer-rules">${sectionHeading("Always transfers")}
      <p class="panel-note">Payments out that count as transfers even when the other account doesn't list them. Fees still count as spending.</p>
      ${rules.map((rule) => { const { from, to, text, since } = rule; return `<div class="connection-row"><span><strong>${sourceLabels[from]} → ${sourceLabels[to]}</strong>
        <small>Statement text contains “${escape(text)}”, from ${since}</small></span><button type="button" class="danger-outline-button" data-remove-transfer-rule="${escape(JSON.stringify(rule))}">Remove</button></div>`; }).join("")}
      <form class="organize-form" data-transfer-rule>
        <div class="field-grid">${source("from", "From", sources[0].id)}${source("to", "To", sources[1].id)}
          <label>Statement text<input name="text" required minlength="3" maxlength="100" placeholder="PayPal" data-focus="transfer-rule:text"></label>
          <label>From date<input name="since" type="date" required data-focus="transfer-rule:since"></label></div>
        <div class="form-actions"><button type="submit" data-focus="transfer-rule:add">Add rule</button></div>
      </form></div>`;
  }

  /** Says on every other page that a bank login is about to end, since fetching then stops. */
  function bankReminder() {
    const due = bankIds.flatMap((bank) => {
      const login = state.banks?.logins[bank], left = login && daysLeft(login);
      return left === undefined || left > 7 ? [] : [`${sourceLabels[bank]} ${left ? `ends in ${plural(left, "day")}` : "has ended"}`];
    });
    return due.length ? `<p class="bank-reminder" role="status">Bank login for ${due.join(", ")}. <button data-view="statements" class="link-button">Log in again</button></p>` : "";
  }

  const statements = () => sourcesPage(ledger, state.banks, state.files,
    transactions.filter((t) => !internalTransactionIds(ledger).has(t.id) && isNew(ledger, t)).length, state.sourceItem, state.compactChart) + (state.editing === undoLastImport && state.undo ? undoDialog(state.undo) : "");
  const payments = state.loading ? undefined : transactions.length;
  const settings = () => settingsPage(payments, state.banks, state.agents, state.agentCommand) + settingsDialog(state.editing, payments, state.backup?.name);

  const today = new Date().toLocaleDateString("sv").slice(0, 7);
  const covered = coverage(ledger);
  const months = [today, ...state.period.length === 7 ? [state.period] : []];
  // A bill paid for next January doesn't open a month that has nothing else in it yet.
  const lastMonth = [...months, ...covered.map(({ to }) => to.slice(0, 7))].sort().at(-1)!;
  const firstPayment = cached("first payment", [], () => transactions.map(t => reportedOn(ledger, t).slice(0, 7)).sort()[0]);
  const firstMonth = [...months, ...covered.map(({ from }) => from.slice(0, 7)), firstPayment ?? today].sort()[0];
  const shortSources = { revolut: "Rev.", ubs: "UBS", intesa: "Int.", wise: "Wise", paypal: "PP" };
  const periodControls = `<div class="filters">
    ${periodPicker(state.period, firstMonth, lastMonth, today)}
    ${filterSelect("Source", `<option value="" data-short="Source">All sources</option>${sources.map(({ id, label }) =>
      option(id, label, state.source === id, `data-short="${shortSources[id]}"`)).join("")}`)}
    ${currencySelector(currency)}
  </div>`;
  const editor = view === "flow" ? state.dashboardEdit : undefined;
  const hint = `<small class="page-hint"><span class="layout-drag-hint">Drag a widget to move it${editor?.profile === "desktop" ? " and drag a side handle to resize it" : ""}.</span><span class="layout-touch-hint">Touch and hold a widget to move it.</span></small>`;
  const controls = view === "activity" || view === "flow" && !editor ? periodControls : "";
  const content = state.loading && (state.busy || view !== "settings") ? state.busy ? empty("Loading…") : "" : view === "organize" ? organizePage(ledger, currency, state.organize ?? { tab: "trips" }, state.compactChart, state.organizeQuery,
    state.editing === organizeDelete) : { flow, activity, statements, settings }[view]();
  const edited = state.editing && !state.linking ? transactionById(ledger, state.editing) : undefined;
  // The icons show on a phone, where this is the bar at the bottom.
  const views = [
    ["flow", "Dashboard", '<rect x="4" y="4" width="6.5" height="9" rx="1.5"/><rect x="4" y="16" width="6.5" height="4" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="4" rx="1.5"/><rect x="13.5" y="11" width="6.5" height="9" rx="1.5"/>'],
    ["activity", "Transactions", '<path d="M4 8h16m-4-4 4 4-4 4M20 16H4m4-4-4 4 4 4"/>'],
    ["organize", "Organize", '<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11l8.5 8.5a1.5 1.5 0 0 1 0 2l-5 5a1.5 1.5 0 0 1-2 0L4 11Z"/><path d="M8 8h.01"/>'],
    ["statements", "Sources", '<path d="M4 9.5 12 4l8 5.5ZM7 13v3.5m5-3.5v3.5m5-3.5v3.5M4 20h16"/>'],
  ];
  const nav = `<nav aria-label="Views">${views.map(([id, label, shapes]) => `<button data-view="${id}" ${view === id ? 'aria-current="page"' : ""}>${icon(shapes, 22)}${label}</button>`).join("")}</nav>`;
  const item = (attributes: string, label: string, shapes: string) => `<button ${attributes}>${icon(shapes, 18)}${label}</button>`;
  const settingsOpen = view === "settings" ? 'aria-current="page"' : "";
  const mainMenu = `<button id="menu-button" class="icon-button" popovertarget="menu" aria-label="Menu" title="Menu" ${settingsOpen}>${icon('<path d="M4 6h16M4 12h16M4 18h16"/>')}</button>
    <div id="menu" popover class="actions" role="group" aria-label="Menu"><strong>${escape(state.user)}</strong><hr>
    ${item('id="hide-amounts"', state.hideAmounts ? "Show amounts" : "Hide amounts",
      `<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>${state.hideAmounts ? "" : '<path d="M3 3l18 18"/>'}`)}
    ${item('id="dark-mode"', state.dark ? "Light mode" : "Dark mode", state.dark
      ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>'
      : '<path d="M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13Z"/>')}
    ${view === "flow" && !editor ? item("data-dashboard-edit", "Edit layout", '<path d="m16 3 5 5M4 16 16 4a3.5 3.5 0 0 1 5 5L9 21l-6 1z"/>') : ""}
    ${item(`data-view="settings" ${settingsOpen}`, "Settings", '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>')}<hr>
    ${item('id="sign-out" class="danger-outline-button"', "Sign out", '<path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4m5-4 4-4-4-4m4 4H10"/>')}</div>`;
  // The bar already names the current page, so only one that isn't in it shows its title.
  const title = views.find(([id]) => id === view)?.[1];
  return `<header>${logo}${nav}${controls}
      <button class="icon-button primary-button" data-import data-focus="import" aria-label="Import files" title="Import files">${icon('<path d="M12 4v16M4 12h16"/>')}</button>
      ${mainMenu}
    </header>
    <main>${title ? `<h1 class="visually-hidden">${title}</h1>` : "<h1>Settings</h1>"}${editor ? hint : ""}
      ${state.notice && !editor ? `<p class="notice" role="alert">${escape(state.notice)}</p>` : ""}
      ${state.busy && !state.loading ? '<p class="toast" role="status">Processing…</p>' : ""}
      ${view === "statements" ? "" : bankReminder()}
      ${imports()}${content}
      ${state.linking ? linkDialog(ledger, state.linking) : ""}
      ${edited ? annotationDialog(ledger, edited, false) : ""}</main>`;
}

/** Whether only a bank connection has reported a payment and it still needs a category. */
const isNew = (ledger: Ledger, transaction: Transaction) =>
  transaction.seen.every(({ document }) => isFeed(ledger.sources.documents[document])) && !assignedCategory(ledger, transaction);

export function activityTransactions(state: AppState) {
  const { ledger, transactionResults } = state;
  if (transactionResults) return transactionResults.map(id => transactionById(ledger, id)).filter(t => t !== undefined);
  const confirmed = internalTransactionIds(ledger);
  const byCategory = categoryIndex(ledger);
  const filter = byCategory.has(state.categoryFilter ?? "") || ["uncategorized", "new", "internal", "holidays"].includes(state.categoryFilter ?? "")
    ? state.categoryFilter : "";
  const period = reportingPeriod(state.period);
  const fromSource = inSource(ledger, state.source);
  const query = fold(state.query.trim());
  const payee = payeeFilter(state);
  return recentTransactions(ledger).filter((transaction) => {
    if (!inPeriod(reportedOn(ledger, transaction), period) || !fromSource(transaction)) return false;
    if (query && !matchesQuery(transaction, query, transactionLabel(ledger, transaction))) return false;
    if (payee) {
      const person = confirmed.has(transaction.id) ? "" : payeeFor(ledger, transaction);
      if ((person || "unassigned") !== payee) return false;
    }
    if (confirmed.has(transaction.id)) return filter === "internal";
    if (!filter) return true;
    if (filter === "new") return isNew(ledger, transaction);
    if (filter === "holidays") return transaction.amount.minor < 0 && hasHolidayLabel(resolveAnnotation(ledger, transaction).annotation);
    return (assignedCategory(ledger, transaction)?.id ?? "uncategorized") === filter;
  });
}

function pagination(page: number, pages: number, list: "page" | "importPage" | "flowPage" = "page") {
  if (pages <= 1) return "";
  const button = (label: string, next: number) => `<button data-page="${next}" data-list="${list}" data-focus="${list}:${label}" ${next < 0 || next >= pages ? "disabled" : ""}>${label}</button>`;
  return `<div class="pagination">${button("Previous", page - 1)}<span>Page ${page + 1} of ${pages}</span>${button("Next", page + 1)}</div>`;
}

/** The days coverage ranges span, which can differ by account within one file. */
const span = (ranges: { from: string; to: string }[], none = "No movements") => ranges.length
  ? `${ranges.map(({ from }) => from).sort()[0]} to ${ranges.map(({ to }) => to).sort().at(-1)}` : none;
const fieldNames: Record<string, string> = { booked: "booking date", started: "time paid", value: "value date", completed: "completion time", balanceAfter: "balance" };
const fieldName = (field: string) => {
  const name = field.split(".").at(-1)!;
  return escape(fieldNames[name] ?? name.replace(/([A-Z])/g, " $1").toLowerCase());
};

function preview(ledger: Ledger, pending: Blob[]) {
  const value = previewImport(ledger, pending);
  return { ...value, report: changes(ledger.sources, value.ledger.sources),
    twins: collisions(value.ledger.sources).length - collisions(ledger.sources).length };
}

const previews = new WeakMap<Ledger, WeakMap<Blob[], ReturnType<typeof preview>>>();
export function importEntries({ ledger, pending }: AppState) {
  const reviews = getOrAdd(previews, ledger, () => new WeakMap());
  return getOrAdd(reviews, pending, () => preview(ledger, pending));
}
