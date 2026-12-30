import "./style.css";
import logo from "./ui/logo.svg?raw";
import { organizeTabs, singular, type OrganizeTab } from "./ui/organize";
import { attachSelectMenus, enhanceSelects, filterList, setSelectValue, syncSelect } from "./ui/select";
import { observeWidgetLayout } from "./ui/widget-layout";
import { dashboardEditing } from "./ui/dashboard-edit";
import { attachTooltips, showToast } from "./ui/overlays";
import { ensureBusiness, ensurePerson, rememberName, saveBusiness, savePerson, identifyPeople, removeRepayment, setPayee, unlinkedAmount } from "./core/people";
import { labelImport } from "./core/imports";
import { withRates } from "./core/fx";
import { connectCommand, type Agent } from "./core/agents";
import { bankReturn } from "./core/banks";
import { emptyLedger, isSourceId, type Ledger, type Transaction } from "./core/model";
import { bankAction, loadAgents, loadBanks, loadFileIds, loadLedger, loadUndo, newAgentToken, restoreBackup, saveFile, signedInUser, signOut, undoImport, updateLedger } from "./core/storage";
import { replaceToken, restoreLedger } from "./ui/settings";
import { undoLastImport } from "./ui/sources";
import { applyImportDraft, previewImport } from "./core/ledger-state";
import { allTransactions, recentTransactions, joinMovements, removeOrphanedEdits, sourceIssues, transactionById } from "./core/ledger";
import { addTransferRule, decideTransfer, removeTransferRule } from "./core/transfers";
import { isLinkType, linkPayments, linkTrip, suggestedLinkType } from "./core/links";
import { typeNames } from "./ui/links";
import { plural } from "./ui/html";
import { mountSunburst } from "./ui/insights";
import { attachMap, mountMap } from "./ui/places";
import { today, transactionDate } from "./core/dates";
import { attachPeriodPicker } from "./ui/period";
import { ensureTrip, labelPayment, moveTrip, removeBusiness, removePerson, removePlace, removeTrip, renameTrip, savePayeeDefaults, savePlace, saveRule } from "./core/organize";
import { isDashboardWidget, type DashboardWidget } from "./core/dashboard";
import type { Input } from "./sources/common";
import { importEntries, activityTransactions, errorMessage, renderApp, setWidgetChoice, type AppState } from "./ui/view";
import {
  categoryIndex, categories, isDirection, isSpendingGroup, mergeAnnotations, monthFor, payeeFor, resolveAnnotation, normalizeLabel, removeCategory, saveCategory,
  businessNamed, printedName, startsPayeeText, isCadence
} from "./core/categories";

/** The Repeats field of a transaction or default form; missing means one-time. */
function cadence(fields: FormData) {
  const value = fields.get("cadence") ?? "once";
  if (!isCadence(value)) throw new Error("Choose how often the payment repeats.");
  return value;
}

// Storage can be blocked; preferences and filters then last until reload.
function readPreference(name: string) {
  try { return localStorage.getItem(`bogwrangler-${name}`); } catch { return null; }
}
function savePreference(name: string, value: string) {
  try { localStorage.setItem(`bogwrangler-${name}`, value); } catch { /* Storage can be off or full; the choice then lasts until a reload. */ }
}

const theme = readPreference("theme") ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
document.documentElement.dataset.theme = theme;

const root = document.querySelector<HTMLDivElement>("#app")!;
const fileInput = document.querySelector<HTMLInputElement>("#files")!;
const currentMonth = today().slice(0, 7);
const compactChart = matchMedia("(max-width: 899px)");
const noLedger = emptyLedger();
const state: AppState = {
  ledger: noLedger,
  dark: theme === "dark",
  hideAmounts: readPreference("hide-amounts") === "1",
  view: "flow",
  currency: "",
  source: "",
  netRepayments: true,
  query: "",
  period: currentMonth,
  flowSelection: "",
  compactChart: compactChart.matches,
  page: 0,
  busy: true,
  notice: "",
  pending: [],
  pendingFiles: [],
  files: [],
  importMessages: [],
};

// A tab keeps its page and filters when refreshed; a new one starts from the defaults.
const filters = ["view", "period", "source", "currency", "query", "categoryFilter", "personFilter", "basis", "netRepayments", "choices",
  "organize", "organizeQuery"] as const satisfies (keyof AppState)[];
const filterKey = () => `bogwrangler-filters:${signedInUser}`;
addEventListener("pagehide", () => {
  // Without a user the ledger never loaded, or they signed out.
  if (state.user) try { sessionStorage.setItem(filterKey(), JSON.stringify(Object.fromEntries(filters.map((key) => [key, state[key]])))); } catch { /* As above. */ }
});

function selectDefaultMonth() {
  const [latest] = recentTransactions(state.ledger);
  if (latest) state.period = transactionDate(latest).slice(0, 7);
}

function focusTarget() {
  const active = document.activeElement;
  if (!active || !root.contains(active)) return;
  if (active.id) return `#${CSS.escape(active.id)}`;
  for (const attribute of ["data-focus", "data-view", "data-flow", "data-confirm", "data-separate",
    "data-organize-tab", "data-organize-item"]) {
    const value = active.getAttribute(attribute);
    if (value) return `[${attribute}="${CSS.escape(value)}"]`;
  }
}

type FormField = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

const formControls = (area: ParentNode) => area.querySelectorAll<FormField>("form :is(input, select, textarea)[data-focus]");
/** Whether a form control differs from its rendered value. */
const fieldChanged = (field: FormField) => field.value !== (field instanceof HTMLSelectElement
  ? ([...field.options].find((option) => option.defaultSelected) ?? field.options[0])?.value ?? "" : field.defaultValue);

function syncCategoryDirection(form: HTMLFormElement) {
  const direction = form.querySelector<HTMLSelectElement>('select[name="direction"]');
  const group = form.querySelector<HTMLSelectElement>('select[name="spending-group"]');
  if (direction && group) {
    group.disabled = direction.value === "income";
    syncSelect(group);
    group.closest("label")!.hidden = group.disabled;
  }
}

let linkQuery = "";
// Set while unsaved editor changes are saved before something else opens.
let openAfterSave: (() => void) | undefined;

/** Leaves the open editor for `open`. Unsaved edits, such as the person a repayment needs, are saved first. */
function leaveEditor(open: () => void) {
  const form = root.querySelector<HTMLFormElement>(".editor-dialog form[data-annotation]");
  if (!form || ![...formControls(form)].some(fieldChanged)) return open();
  // A form that fails validation submits nothing, so this waits only on this submit.
  openAfterSave = open;
  form.requestSubmit();
  openAfterSave = undefined;
}

function openLinkPicker(key: string) {
  const transaction = transactionById(state.ledger, key);
  if (!transaction) return;
  linkQuery = "";
  state.notice = "";
  // The editor returns when the picker closes.
  state.editing = key;
  state.linking = { key, type: suggestedLinkType(state.ledger, transaction) };
  render("#link-search");
}

function closeLink() {
  state.linking = undefined;
  state.notice = "";
  render("[data-open-link]");
}

// The payment whose editor the page opened, while links in it lead to other payments.
let firstEdited: string | undefined;

/** Closes the open editor, returning the selector of the button that opened it, or the first of several linked ones. */
function closeEditor() {
  const key = firstEdited ?? state.editing;
  firstEdited = state.editing = undefined;
  return key === undefined ? undefined : `[data-open-editor="${CSS.escape(key)}"], [id="${CSS.escape(key)}"]`;
}

function cancelEditor() {
  state.notice = "";
  render(closeEditor());
}

const syncWidgetLayout = observeWidgetLayout(root);
const cancelWidgetGesture = dashboardEditing(root, state, render, act);

function render(focus = focusTarget(), resetFields: string[] = []) {
  const dashboardScroll = state.view === "flow" && root.querySelector(".dashboard") ? window.scrollY : undefined;
  cancelWidgetGesture();
  const active = document.activeElement;
  const selection = active instanceof HTMLInputElement && active.type === "search"
    ? [active.selectionStart, active.selectionEnd] as const : undefined;
  const keepOpen = openDetails();
  const scrollLeft = root.querySelector(".layout-desktop")?.scrollLeft;
  const listScroll = new Map([...root.querySelectorAll<HTMLElement>("[data-scroll]")]
    .map(list => [list.dataset.scroll, list.scrollTop]));
  const edits = new Map<string, string>();
  for (const field of formControls(root)) {
    const key = field.dataset.focus!;
    if (!resetFields.includes(key) && fieldChanged(field)) edits.set(key, field.value);
  }
  keepResults();
  state.loading = state.ledger === noLedger;
  root.innerHTML = renderApp(state, logo);
  for (const field of formControls(root)) {
    const value = edits.get(field.dataset.focus!);
    if (value === undefined) continue;
    if (field instanceof HTMLSelectElement) setSelectValue(field, value);
    else {
      field.value = value;
      field.closest("label")?.removeAttribute("hidden");
    }
  }
  root.querySelectorAll<HTMLFormElement>(".category-form").forEach(syncCategoryDirection);
  keepOpen();
  const organizeList = root.querySelector(".organize-list");
  if (organizeList) filterList(organizeList, state.organizeQuery ?? "");
  enhanceSelects(root);
  mountSunburst(root);
  const notice = root.querySelector(".notice");
  // In document order, so a dialog opened from another is on top.
  for (const dialog of root.querySelectorAll<HTMLDialogElement>("dialog")) {
    dialog.showModal();
    // The page under a dialog can't be read, so the one on top shows the error.
    if (notice) dialog.querySelector(".editor-heading")!.after(notice);
  }
  const linkSearch = root.querySelector<HTMLInputElement>("#link-search");
  if (linkSearch) {
    linkSearch.value = linkQuery;
    filterList(linkSearch.closest("dialog")!, linkQuery);
  }
  syncWidgetLayout();
  for (const list of root.querySelectorAll<HTMLElement>("[data-scroll]")) list.scrollTop = listScroll.get(list.dataset.scroll) ?? 0;
  // After the dashboard sets card widths, since the globe measures its card once here.
  mountMap(root, state.dark, state.busy);
  for (const list of root.querySelectorAll<HTMLElement>(".compact-ranking")) {
    const hint = () => list.classList.toggle("has-more", list.scrollTop + list.clientHeight < list.scrollHeight - 2);
    hint();
    list.addEventListener("scroll", hint);
  }
  const workspace = root.querySelector(".layout-desktop");
  if (workspace && scrollLeft) workspace.scrollLeft = scrollLeft;
  // The page can briefly shrink while the dashboard grid measures the new cards.
  if (dashboardScroll !== undefined && window.scrollY !== dashboardScroll) window.scrollTo(window.scrollX, dashboardScroll);
  root.setAttribute("aria-busy", String(state.busy));
  if (state.busy) return disableControls();
  if (!focus) return;
  const next = root.querySelector<HTMLElement | SVGElement>(focus);
  if (next && !next.hasAttribute("disabled")) {
    next.focus({ preventScroll: true });
    if (selection && next instanceof HTMLInputElement && next.type === "search")
      next.setSelectionRange(...selection);
  } else {
    const heading = root.querySelector<HTMLElement>("main h1");
    heading?.setAttribute("tabindex", "-1");
    heading?.focus({ preventScroll: true });
  }
}

/** Notes which details are open; the returned function opens them again after a redraw. */
function openDetails() {
  const all = () => [...root.querySelectorAll<HTMLDetailsElement>("details[data-focus]")];
  const open = new Map(all().map((details) => [details.dataset.focus, details.open]));
  return () => { for (const details of all()) details.open = open.get(details.dataset.focus) ?? details.open; };
}

let searched = 0; // how many payments the ledger had at the last search
/** The list keeps its payments while they are edited, even ones that stop matching its filters, until new ones arrive. */
function keepResults() {
  if (state.view !== "activity" || state.busy) return;
  const count = allTransactions(state.ledger).length;
  if (state.transactionResults && count === searched) return;
  searched = count;
  state.transactionResults = undefined;
  state.transactionResults = activityTransactions(state).map(({ id }) => id);
}

/** Redraws only what a search found. Replacing its field between two letters makes phones drop the second. */
function renderResults() {
  keepResults();
  const keepOpen = openDetails();
  const page = document.createElement("template");
  page.innerHTML = renderApp(state, logo);
  for (const results of root.querySelectorAll<HTMLElement>("[data-results]"))
    results.replaceWith(page.content.querySelector(`[data-results="${results.dataset.results}"]`)!);
  keepOpen();
}

function disableControls() {
  for (const control of root.querySelectorAll<HTMLButtonElement>("button, input, select, textarea")) control.disabled = true;
}

/** Runs `action` with the page blocked; it can return the selector of what to focus afterwards. */
async function act(action: () => Promise<string | void>, form?: HTMLFormElement): Promise<boolean> {
  if (state.busy) return false;
  let focus = focusTarget();
  state.busy = true;
  state.notice = "";
  let resetFields: string[] = [];
  let done = false;
  // Keep the editor and charts in place until the action finishes.
  cancelWidgetGesture();
  root.setAttribute("aria-busy", "true");
  disableControls();
  root.querySelector(".notice, .layout-status")?.remove();
  root.querySelector("main")!.insertAdjacentHTML("beforeend", '<p class="toast" role="status">Processing…</p>');
  try {
    focus = await action() || focus;
    if (form?.hasAttribute("data-close-on-save")) focus = closeEditor() ?? focus;
    resetFields = [...(form?.querySelectorAll<HTMLElement>("[data-focus]") ?? [])].map((field) => field.dataset.focus!);
    done = true;
  } catch (error) {
    state.notice = errorMessage(error);
  } finally {
    state.busy = false;
    render(focus, resetFields);
  }
  return done;
}

/** Saves a ledger change, then runs `after` with the saved ledger in state, for example to select a new item. */
async function save(change: Parameters<typeof updateLedger>[0], notice: string, form?: HTMLFormElement, after?: () => string | void) {
  const done = await act(async () => {
    state.ledger = await updateLedger(change);
    return after?.();
  }, form);
  if (done) showToast(notice);
  return done;
}

function clearImport() {
  state.pending = [];
  state.pendingFiles = [];
  state.importMessages = [];
  state.draftAnnotations = undefined;
  state.draftTrips = undefined;
  state.importPage = 0;
  state.importQuery = "";
}

const actOnBank = (action: string, body: Record<string, string> | Promise<Record<string, string>>, notice = "") => act(async () => {
  const { url, ...status } = await bankAction(action, await body);
  if (url) return location.assign(url);
  state.banks = status;
  showToast(notice);
});

function pickFile(accept: string, use: (file: File) => void) {
  const input = Object.assign(document.createElement("input"), { type: "file", accept });
  input.addEventListener("change", () => use(input.files![0]));
  input.click();
}
const chooseBankKey = () => pickFile(".pem", (file) => void actOnBank("setup", file.text().then((key) => ({ name: file.name, key })), "Enable Banking is set up."));
/** An empty ledger takes a backup at once; one with payments, or that didn't load, asks first. */
const chooseBackup = () => pickFile(".sqlite", (file) => {
  state.backup = file;
  if (!state.loading && !allTransactions(state.ledger).length) return void restore();
  state.editing = restoreLedger;
  render();
});
const restore = (form?: HTMLFormElement) => act(async () => {
  state.ledger = await restoreBackup(state.backup!);
  disconnected = false;
  [state.banks, state.files, state.agents] = await loadSources();
  state.transactionResults = undefined;
  selectDefaultMonth();
  showToast("Ledger restored.");
}, form);

const undo = (form: HTMLFormElement) => act(async () => {
  state.ledger = await undoImport(state.ledger);
  state.transactionResults = undefined;
  showToast("Import undone.");
}, form);

const connectAgent = (agent: Agent, form?: HTMLFormElement) => act(async () => {
  const command = connectCommand(agent, `${location.origin}/mcp`, await newAgentToken(agent));
  state.agentCommand = { agent, command };
  state.agents = await loadAgents();
}, form);

async function importFiles(files: File[]) {
  const { parseAll, sha256 } = await import("./sources");
  // On a phone the selected bank is a dialog, which would cover the review.
  if (state.compactChart) state.sourceItem = undefined;
  const inputs: Input[] = [];
  for (const file of files) {
    if (file.size > 50 * 1024 * 1024) { state.importMessages.push(`${file.name}: Exceeds the 50 MB limit`); continue; }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const id = await sha256(bytes);
    if (state.ledger.sources.documents[id] && !state.files.includes(id)) {
      await saveFile(bytes);
      state.files = [...state.files, id];
      showToast("Added the original file.");
    } else if (state.ledger.sources.documents[id] || state.pending.some((blob) => blob.documents[id])) state.importMessages.push(`${file.name}: Already imported`);
    else inputs.push({ filename: file.name, bytes, id });
  }
  for (const { input, result } of await parseAll(inputs))
    if (result instanceof Error) state.importMessages.push(`${input.filename}: ${result.message}`);
    else {
      state.pending = [...state.pending, result];
      state.pendingFiles.push(input.bytes);
    }
}

function organizeItem(item?: string) {
  state.organize = { tab: state.organize?.tab ?? "trips", item };
}

/** Selects a saved item. On a phone its editor is a dialog, which closes and leaves the focus on the item in the list. */
function organizeSaved(item?: string) {
  organizeItem(state.compactChart ? undefined : item);
  return state.compactChart && item ? `[data-organize-item="${CSS.escape(item)}"]` : undefined;
}

// A click on a dialog's backdrop closes it as Escape does; a press that starts inside, such as selecting text, does not.
let pressed: EventTarget | null = null;
root.addEventListener("pointerdown", (event) => { pressed = event.target; });
root.addEventListener("click", (event) => {
  const dialog = event.target;
  if (!(dialog instanceof HTMLDialogElement) || pressed !== dialog || !dialog.open) return;
  const box = dialog.getBoundingClientRect();
  if (event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom) return;
  dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
});

root.addEventListener("cancel", (event) => {
  const dialog = event.target as HTMLDialogElement;
  event.preventDefault();
  if (state.busy) return;
  if (dialog.matches(".link-dialog")) closeLink();
  else if (dialog.matches(".organize-dialog")) actions["close-organize"]();
  else if (dialog.matches(".source-dialog")) actions["close-source"]();
  else if (dialog.matches(".flow-dialog")) actions["clear-flow"]();
  else cancelEditor();
}, true);

const actions: Record<string, () => void> = {
  refresh: () => void refreshSharedLedger(),
  "close-organize": () => {
    const item = state.organize?.item;
    organizeItem();
    render(item ? `[data-organize-item="${CSS.escape(item)}"]` : undefined);
  },
  "close-source": () => {
    const item = state.sourceItem;
    state.sourceItem = undefined;
    render(`[data-source-item="${item}"]`);
  },
  "dark-mode": () => {
    state.dark = !state.dark;
    const theme = state.dark ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
    savePreference("theme", theme);
    render();
  },
  "hide-amounts": () => {
    state.hideAmounts = !state.hideAmounts;
    savePreference("hide-amounts", state.hideAmounts ? "1" : "0");
    render();
  },
  "remove-orphans": () => void save((current) => removeOrphanedEdits(current, sourceIssues(current).orphans), "Deleted the edits of missing payments."),
  [undoLastImport]: () => void act(async () => {
    state.undo = await loadUndo();
    state.editing = undoLastImport;
  }),
  "download-backup": () => Object.assign(document.createElement("a"), { href: "/api/backup", download: "" }).click(),
  [restoreLedger]: chooseBackup,
  "sign-out": () => void act(async () => {
    await signOut();
    state.user = undefined;
    try { sessionStorage.removeItem(filterKey()); } catch { /* Without storage there is nothing to remove. */ }
    window.location.assign("/login");
  }),
  basis: () => {
    state.basis = state.basis === "booked" ? "allocated" : "booked";
    resetReporting();
  },
  "net-repayments": () => {
    state.netRepayments = !state.netRepayments;
    resetReporting();
  },
  dismiss: () => {
    clearImport();
    render();
  },
  "clear-flow": () => {
    const widget = state.flowWidget ?? "sankey";
    const focus = `[data-widget="${widget}"] [data-flow="${CSS.escape(state.flowSelection)}"]`;
    state.flowSelection = "";
    render(focus);
  },
  "save-import": () =>
    void act(async () => {
      const firstImport = !allTransactions(state.ledger).length;
      let skipped = 0;
      state.ledger = await updateLedger((current) => {
        const preview = current === state.ledger ? importEntries(state) : previewImport(current, state.pending);
        const result = applyImportDraft(preview.ledger, state.draftAnnotations, state.draftTrips);
        skipped = result.skipped;
        return withRates(labelImport(result.ledger));
      }, state.pendingFiles);
      state.files = await loadFileIds().catch(() => { state.banks = undefined; return state.files; });
      if (firstImport) selectDefaultMonth();
      clearImport();
      state.transactionResults = undefined;
      showToast(skipped ? `Imported. Kept saved labels for ${plural(skipped, "overlapping draft edit")}.` : "Imported.");
      state.page = 0;
    }),
};
root.addEventListener("submit", (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  event.preventDefault();
  if (state.busy) return;
  const fields = new FormData(form);
  const text = (name: string) => String(fields.get(name) ?? "");
  const person = form.dataset.personEditor;
  const business = form.dataset.businessEditor;
  if (person !== undefined || business !== undefined) {
    const id = person || business;
    const name = text("name");
    const aliases = text("aliases").split("\n");
    return void save((current) => {
      const next = person !== undefined
        ? identifyPeople(savePerson(current, name, aliases, id || undefined)[0])
        : saveBusiness(current, name, aliases, id || undefined, text("location"))[0];
      return id ? savePayeeDefaults(next, id, {
        expense: { category: text("expense"), cadence: cadence(fields) },
        income: { category: text("income"), cadence: "once" },
      }) : next;
    }, person !== undefined ? "Person saved." : "Business saved.", form,
      () => organizeSaved(id || (person !== undefined ? ensurePerson : ensureBusiness)(state.ledger, name)[1]));
  }
  const trip = form.dataset.tripEditor;
  if (trip !== undefined)
    return void save((current) => trip ? renameTrip(current, trip, text("name")) : ensureTrip(current, text("name"))[0], "Trip saved.", form,
      () => organizeSaved(trip || ensureTrip(state.ledger, text("name"))[1]));
  const place = form.dataset.placeEditor;
  if (place !== undefined) {
    const definition = { name: text("name"), country: text("country"), region: text("region"), lat: Number(text("lat")), lon: Number(text("lon")), aliases: text("aliases").split("\n") };
    let id = place;
    return void save((current) => {
      const [next, saved] = savePlace(current, definition, place || undefined);
      id = saved;
      return next;
    }, "Place saved.", form, () => organizeSaved(id));
  }
  const rule = form.dataset.ruleEditor;
  if (rule) {
    const category = text("category");
    return void save((current) => saveRule(current, rule, category === "remove" ? undefined : { category, cadence: cadence(fields) }),
      category === "remove" ? "Statement default removed." : "Statement default saved.", form,
      // One listed on its own; those inside a business stay with it.
      () => state.organize?.item === rule ? organizeSaved(category === "remove" ? undefined : rule) : undefined);
  }
  const { confirmed } = form.dataset;
  if (confirmed === undoLastImport) return void undo(form);
  if (confirmed === restoreLedger) return void restore(form);
  if (confirmed?.startsWith(replaceToken)) return void connectAgent(confirmed.slice(replaceToken.length) as Agent, form);
  const removed = form.dataset.organizeDelete;
  if (removed && state.organize) {
    const { tab } = state.organize;
    const into = text("into");
    return void save((current) => ({
      trips: () => removeTrip(current, removed, into),
      categories: () => removeCategory(current, removed, into),
      people: () => removePerson(current, removed, into),
      businesses: () => removeBusiness(current, removed, into),
      places: () => removePlace(current, removed),
    })[tab](), removed === "holiday" ? "Payments moved." : `${singular[tab][0].toUpperCase()}${singular[tab].slice(1)} deleted.`, form, () => {
      if (tab === "categories" && state.draftAnnotations)
        state.draftAnnotations = mergeAnnotations(state.draftAnnotations, { from: removed, into });
      if (tab === "trips" && state.draftAnnotations)
        state.draftAnnotations = { ...state.draftAnnotations, transactions: Object.fromEntries(Object.entries(state.draftAnnotations.transactions)
          .map(([key, annotation]) => [key, moveTrip(annotation, removed, into)])) };
      return organizeSaved(into || undefined);
    });
  }
  if (form.dataset.transferRule !== undefined)
    return void save((current) => addTransferRule(current, { from: text("from"), to: text("to"), text: text("text"), since: text("since") }), "Transfer rule added.", form);
  if (form.matches(".category-form")) {
    const existingId = form.dataset.categoryId;
    return void save((current) => {
      const existing = existingId ? categoryIndex(current).get(existingId) : undefined;
      const direction = existing?.direction ?? fields.get("direction");
      if (!isDirection(direction)) throw new Error("Choose a valid direction.");
      const group = fields.get("spending-group");
      return saveCategory(current, {
        name: text("name"), icon: text("icon"), direction, ...(isSpendingGroup(group) ? { spendingGroup: group } : {}),
      }, existingId);
    }, "Category saved.", form, () => {
      const direction = fields.get("direction");
      return organizeSaved(existingId ?? (isDirection(direction)
        ? categories(state.ledger, direction).find(category => normalizeLabel(category.name) === normalizeLabel(text("name")))?.id : undefined));
    });
  }
  const key = form.dataset.annotation;
  if (!key) return;
  const repeats = cadence(fields);
  const annotate = (ledger: Ledger, transaction: Transaction | undefined, previous: AppState["draftAnnotations"]) => {
    if (!transaction) throw new Error("This transaction is no longer available.");
    let trip = text("trip");
    if (trip.startsWith("new:")) [ledger, trip] = ensureTrip(ledger, trip.slice(4));
    return labelPayment(ledger, transaction, { category: text("category"), cadence: repeats, description: text("description"), trip, month: text("month") }, previous);
  };
  if (form.hasAttribute("data-draft")) {
    let focus: string | undefined;
    // A draft edit saves nothing, so act() does not clear an earlier error.
    state.notice = "";
    try {
      const trips = { ...state.draftTrips, ...state.ledger.trips };
      const draft = annotate(
        { ...state.ledger, trips },
        importEntries(state).newTransactions.find((transaction) => transaction.id === key),
        state.draftAnnotations,
      );
      state.draftAnnotations = draft.annotations;
      const added = Object.entries(draft.trips ?? {}).find(([id]) => !Object.hasOwn(trips, id));
      if (added) state.draftTrips = { ...state.draftTrips, [added[0]]: added[1] };
      focus = closeEditor();
    } catch (error) {
      state.notice = errorMessage(error);
    }
    render(focus);
  } else {
    const openNext = openAfterSave;
    const original = state.ledger;
    const editState = (ledger: Ledger, transaction: Transaction) => JSON.stringify([
      resolveAnnotation(ledger, transaction).annotation,
      payeeFor(ledger, transaction),
    ]);
    const originalTransaction = transactionById(original, key);
    void save(
      (current) => {
        const transaction = transactionById(current, key);
        if (!transaction) throw new Error("Transaction no longer exists.");
        if (originalTransaction && editState(current, transaction) !== editState(original, originalTransaction)) {
          state.ledger = current;
          throw new Error("This transaction changed on another device. Review the updated fields before saving again.");
        }
        let annotated: Ledger = annotate(current, transaction, current.annotations);
        let payee = text("payee");
        if (payee.startsWith("new:")) [annotated, payee] = ensurePerson(annotated, payee.slice(4));
        else if (payee.startsWith("new-business:")) [annotated, payee] = ensureBusiness(annotated, payee.slice(13));
        const printed = text("printed").trim();
        if (printed && payee.startsWith("business:")) annotated = rememberName(annotated, payee, transaction, printed);
        return payee === payeeFor(current, transaction) ? annotated : setPayee(annotated, key, payee);
      },
      "",
      form,
    ).then((saved) => {
      if (saved) openNext?.();
    });
  }
});

/** Shows another variant of a card; a different variant draws different items, so its open selection closes. */
function chooseVariant(id: DashboardWidget, value: string) {
  setWidgetChoice(state, id, value);
  if ((state.flowWidget ?? "sankey") === id) state.flowSelection = "";
  render();
}

const saveCurrencies = (codes: string) => save((current) => withRates({ ...current, currencies: codes.split(" ") }), "Main currencies saved.");

root.addEventListener("click", (event) => {
  const element = (event.target as Element).closest<HTMLElement>("button, [data-flow]");
  // The browser handles the menu's own button.
  if (!element?.matches("[popovertarget]")) root.querySelector<HTMLElement>(".actions:popover-open")?.hidePopover();
  if (!element || state.busy || element.hasAttribute("disabled")) return;
  const agent = element.dataset.agent as Agent | undefined;
  if (agent) {
    // Only a token that exists can stop working.
    if (!state.agents?.includes(agent)) return void connectAgent(agent);
    state.editing = replaceToken + agent;
    return render();
  }
  if (element.dataset.currencies) return void saveCurrencies(element.dataset.currencies);
  const value = (element as HTMLButtonElement).value;
  const { removeRepayment: repayment, openLink, linkPick, linkTrip: linkedTrip, openEditor, openTrip, widgetChoice: choice } = element.dataset;
  if (repayment) return void save((current) => removeRepayment(current, element.dataset.key!, repayment), "Payment unlinked.");
  if (openLink) return leaveEditor(() => openLinkPicker(openLink));
  if (openTrip) return leaveEditor(() => {
    closeEditor();
    Object.assign(state, { view: "organize", organize: { tab: "trips", item: openTrip }, organizeQuery: "", flowSelection: "", notice: "" });
    render();
    scrollTo(0, 0);
  });
  if (element.hasAttribute("data-close-link")) return closeLink();
  if (state.linking && element.hasAttribute("data-link-dates")) {
    state.linking = { ...state.linking, allDates: !state.linking.allDates };
    return render("[data-link-dates]");
  }
  if (state.linking && element.hasAttribute("data-link-type") && isLinkType(value)) {
    state.linking = { ...state.linking, type: value };
    return render(`[data-link-type][value="${value}"]`);
  }
  if (state.linking && (linkPick || linkedTrip)) {
    const { key, type } = state.linking;
    // Closing the picker shows the payment's editor again. It stays open while the payment has money left to link.
    return void save((current) => linkPick ? linkPayments(current, key, linkPick, type) : linkTrip(current, key, linkedTrip!),
      linkPick ? `${typeNames[type]} linked.` : "Repayment linked to the trip.", undefined, () => {
        const receipt = transactionById(state.ledger, key);
        if (!receipt || receipt.amount.minor < 0 || type === "transfer" || unlinkedAmount(state.ledger, receipt) <= 0) state.linking = undefined;
      });
  }
  if (openEditor) {
    const first = element.closest(".editor-dialog") ? firstEdited ?? state.editing : undefined;
    return leaveEditor(() => {
      firstEdited = first;
      state.editing = openEditor;
      state.notice = "";
      render();
    });
  }
  if (element.hasAttribute("data-close-editor")) return cancelEditor();
  if (isDashboardWidget(choice)) return chooseVariant(choice, value);
  if (element.hasAttribute("data-import")) return fileInput.click();
  const { removeTransferRule: transferRule } = element.dataset;
  if (transferRule) return void save((current) => removeTransferRule(current, transferRule), "Transfer rule removed.");
  const { bankAction: onBank, copy } = element.dataset;
  if (onBank) return void actOnBank(onBank, { bank: value }, onBank === "disconnect" ? "Bank disconnected. Its payments stay." : "");
  if (element.hasAttribute("data-bank-key")) return chooseBankKey();
  const { sourceItem } = element.dataset;
  if (sourceItem) {
    state.sourceItem = sourceItem;
    return render();
  }
  if (copy) return void navigator.clipboard.writeText(copy).then(() => showToast("Copied."), () => showToast("Couldn’t copy. Select the text instead."));
  const { view, confirm, separate, flow, organizeTab, organizeItem: item, organizeShow, join, joinOther, page } = element.dataset;
  const period = element.dataset.dashboardMonth ?? element.dataset.period, transfer = confirm ?? separate;
  if (period !== undefined) {
    state.period = period;
    resetReporting(element.closest("#period-menu") ? "#period" : undefined);
  } else if (join && joinOther) void save((current) => joinMovements(current, join, joinOther), "Joined as one movement.");
  else if (view) {
    state.view = view as AppState["view"];
    state.transactionResults = undefined;
    state.page = 0;
    state.notice = "";
    state.agentCommand = undefined;
    render();
    void refreshSharedLedger();
  } else if (organizeTab && organizeTab in organizeTabs) {
    state.organize = { tab: organizeTab as OrganizeTab };
    state.organizeQuery = "";
    state.notice = "";
    render();
  } else if (item) {
    organizeItem(item);
    state.notice = "";
    render();
  } else if (organizeShow) {
    const [filter, id] = organizeShow.split(/:(.*)/);
    Object.assign(state, { view: "activity", period: "", query: "", source: "", categoryFilter: filter === "category" ? id : "", personFilter: filter === "person" ? id : "" });
    resetReporting();
    scrollTo(0, 0);
  } else if (flow) {
    // Each widget opens its own selections in the popup; the popup's own rows open the Sankey diagram's.
    const origin = element.closest<HTMLElement>("[data-widget]")?.dataset.widget;
    const widget = isDashboardWidget(origin) ? origin : "sankey";
    state.flowSelection = state.flowSelection === flow && state.flowWidget === widget ? "" : flow;
    state.flowWidget = widget;
    state.flowPage = 0;
    render();
  } else if (transfer) void save(current => decideTransfer(current, transfer, confirm ? "confirmed" : "rejected"), "Transfer updated.");
  else if (page !== undefined) {
    const list = element.dataset.list as "page" | "importPage" | "flowPage";
    state[list] = Number(page);
    render();
    if (list === "page") scrollTo(0, 0);
    else if (list === "flowPage") root.querySelector("#flow-details .flow-dialog-body")!.scrollTop = 0;
  } else actions[element.id]?.();
});
root.addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement;
  if ((event.key === "Enter" || event.key === " ") && target.matches("[data-flow]:not(button)")) {
    event.preventDefault();
    target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }
});

// On Organize, typing anywhere outside a field searches the list.
document.addEventListener("keydown", (event) => {
  if (state.view !== "organize" || state.busy || event.key.length !== 1 || event.key === " " || event.ctrlKey || event.metaKey || event.altKey) return;
  const active = document.activeElement;
  if (active?.matches("input, textarea, select, [contenteditable]") || root.querySelector("dialog[open], :popover-open")) return;
  const search = root.querySelector<HTMLInputElement>("#organize-search");
  if (!search) return;
  event.preventDefault();
  search.focus();
  search.setRangeText(event.key, search.value.length, search.value.length, "end");
  search.dispatchEvent(new Event("input", { bubbles: true }));
});

root.addEventListener("input", (event) => {
  const input = event.target as HTMLInputElement;
  if (input.id === "search") {
    state.query = input.value;
    state.transactionResults = undefined;
    state.page = 0;
    renderResults();
  } else if (input.id === "import-search") {
    state.importQuery = input.value;
    state.importPage = 0;
    renderResults();
  } else if (input.id === "link-search") {
    linkQuery = input.value;
    const results = root.querySelector(".link-results")!;
    filterList(results, linkQuery);
    results.scrollTop = 0;
  } else if (input.id === "organize-search") {
    state.organizeQuery = input.value;
    const list = input.closest(".organize-list")!;
    filterList(list, input.value);
    for (const rows of list.querySelectorAll("ul")) rows.scrollTop = 0;
  }
});
function resetReporting(focus?: string) {
  state.transactionResults = undefined;
  state.page = 0;
  state.flowSelection = "";
  render(focus);
}

root.addEventListener("change", (event) => {
  const input = event.target as HTMLInputElement;
  if (input.matches('.category-form select[name="direction"]')) return syncCategoryDirection(input.form!);
  if (input.matches('.annotation-form select[name="payee"]')) {
    // A business that none of its names recognize here can learn the one printed.
    const field = input.form!.querySelector<HTMLInputElement>('input[name="printed"]')!;
    const transaction = transactionById(state.ledger, input.form!.dataset.annotation!)!;
    const added = input.value.startsWith("new-business:") ? input.value.slice(13) : "";
    const business = state.ledger.connections?.businesses?.[added ? businessNamed(state.ledger, added) : input.value];
    const names = business ? [business.name, ...business.aliases] : added ? [added] : [];
    const known = !names.length || names.some((name) => startsPayeeText(transaction, name));
    field.value = known ? "" : printedName(transaction);
    field.closest("label")!.hidden = known;
    return;
  }
  if (input.matches('.annotation-form select[name="cadence"]')) {
    const month = input.form!.querySelector<HTMLSelectElement>('select[name="month"]')!;
    if (isCadence(input.value)) setSelectValue(month, monthFor(month.dataset.paid!, input.value));
    return syncSelect(month);
  }
  const choice = input.dataset.widgetChoice;
  if (isDashboardWidget(choice)) return chooseVariant(choice, input.value);
  if (input.id === "add-currency") return void saveCurrencies(input.value);
  if (input.id === "currency") state.currency = input.value;
  else if (input.id === "source") state.source = isSourceId(input.value) ? input.value : "";
  else if (input.id === "category-filter") state.categoryFilter = input.value;
  else if (input.id === "person-filter") state.personFilter = input.value;
  else return;
  resetReporting();
});

fileInput.addEventListener("change", () => {
  const files = Array.from(fileInput.files ?? []);
  fileInput.value = "";
  if (files.length) void act(() => importFiles(files));
});
compactChart.addEventListener("change", ({ matches }) => {
  state.compactChart = matches;
  if (state.view === "flow" || state.view === "organize") render();
});

let refreshing = false;
let refreshedAt = 0;
let disconnected = false;
const loadSources = () => Promise.all([loadBanks(), loadFileIds(), loadAgents()]);
render();
// The ledger shows even if the banks or files fail to load; the next refresh gets those.
Promise.all([loadLedger(), loadSources().catch(() => undefined)]).then(([ledger, sources]) => {
  state.ledger = ledger;
  state.user = signedInUser;
  if (sources) [state.banks, state.files, state.agents] = sources;
  selectDefaultMonth();
  try {
    const saved = sessionStorage.getItem(filterKey());
    if (saved) Object.assign(state, JSON.parse(saved));
    if (sessionStorage.getItem(bankReturn)) state.view = "statements";
  } catch { /* Without storage the filters start empty. */ }
}).catch((error) => {
  disconnected = true;
  state.user = signedInUser;
  state.notice = errorMessage(error);
}).finally(() => {
  state.busy = false;
  render();
  try {
    const address = state.user && sessionStorage.getItem(bankReturn);
    if (!address) return;
    sessionStorage.removeItem(bankReturn);
    void actOnBank("finish", { address }, "Bank connected.");
  } catch { /* Without storage no bank login could start either. */ }
});

function deferSharedRefresh() {
  return state.busy || document.hidden || (state.view === "flow" && Boolean(state.dashboardEdit)) || state.pending.length > 0
    // A refresh replaces the page under an open menu, such as a searchable select or the main one.
    || Boolean(root.querySelector(".editor-dialog, .link-dialog, :popover-open")) || [...formControls(root)].some(fieldChanged);
}
async function refreshSharedLedger() {
  if (refreshing || deferSharedRefresh()) return;
  refreshing = true;
  refreshedAt = Date.now();
  const previous = state.ledger;
  try {
    const ledger = await loadLedger(), shown = state.banks;
    // The bank connections change with the ledger, or while you look at them.
    const [banks, files, agents] = !shown || ledger !== previous ? await loadSources()
      : [state.view === "statements" ? await loadBanks() : shown, state.files, state.agents];
    if (!deferSharedRefresh() && state.ledger === previous && state.banks === shown) {
      const changed = ledger !== previous || JSON.stringify(banks) !== JSON.stringify(shown);
      state.banks = banks;
      state.files = files;
      state.agents = agents;
      state.ledger = ledger;
      // Payments that arrive in an empty ledger, from another device or after a failed first load.
      if (!allTransactions(previous).length) selectDefaultMonth();
      if (disconnected) {
        state.user = signedInUser;
        state.notice = "";
        showToast("Shared server reconnected.");
      }
      if (changed || disconnected) render();
      disconnected = false;
    }
  } catch {
    if (!deferSharedRefresh() && !disconnected) {
      disconnected = true;
      state.notice = "Shared server unavailable. Reconnect to save changes.";
      render();
    }
  } finally {
    refreshing = false;
  }
}
// Another device's edits can wait half a minute, which lets a phone's radio rest. Sources shows banks as they load.
setInterval(() => {
  if (disconnected || !state.banks || state.view === "statements" || Date.now() - refreshedAt > 29_000) void refreshSharedLedger();
}, 5000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void refreshSharedLedger();
});

// The installed app works without the cached shell, so a failed registration needs no notice.
if ("serviceWorker" in navigator && import.meta.env.PROD) navigator.serviceWorker.register("/sw.js").catch(() => {});

attachMap(root);
attachTooltips(root);
attachSelectMenus(root);
attachPeriodPicker(root);
