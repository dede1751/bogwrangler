import type { Ledger, Transaction } from "../core/model";
import {
  categoryIndex, categories, assignedCategory, directionOf, isPermanentCategory, payeeDefault, payeeDefaultKey, payeeDirections, payeeFor, paymentLabel, resolveAnnotation, ruleKey,
} from "../core/categories";
import { allTransactions, recentTransactions } from "../core/ledger";
import { internalTransactionIds } from "../core/transfers";
import { personTotals, repaidPurchases } from "../core/people";
import { paymentPlaces } from "../core/places";
import { countryName } from "../core/gazetteer";
import { transactionDate } from "../core/dates";
import { transactionValueIn } from "../core/fx";
import { sumKnown } from "../core/money";
import { derived, getOrAdd } from "../core/memo";
import { fold } from "../core/identity";
import { annotationToggle, transactionDetails, categoryForm, categoryOptions, repeatsField } from "./annotations";
import { namesFields, payeeForm } from "./people";
import { addIcon, amountLabel, amountsHidden, empty, escape, moneyLabel, option, plain, plural, totals } from "./html";

export const organizeTabs = { trips: "Trips", categories: "Categories", people: "People", businesses: "Businesses", places: "Places" };
export type OrganizeTab = keyof typeof organizeTabs;
export const singular: Record<OrganizeTab, string> = { trips: "trip", categories: "category", people: "person", businesses: "business", places: "place" };
export interface OrganizeSelection { tab: OrganizeTab; item?: string }

/** The editor key of the dialog that deletes the selected item. */
export const organizeDelete = "organize:delete";

interface Item { id: string; name: string; note: string; group?: string; fixed?: boolean; statement?: boolean }

const shownPayments = 50;

function groupPayments(ledger: Ledger, tab: "payees" | "categories" | "trips" | "places") {
  const internal = internalTransactionIds(ledger);
  const rules = ledger.annotations?.rules ?? {};
  const places = tab === "places" ? paymentPlaces(ledger, allTransactions(ledger), internal) : undefined;
  const statementMatches = new Map<string, { transaction: Transaction; owner: string }>();
  const groups = new Map<string, Transaction[]>();
  const add = (group: string, transaction: Transaction) => {
    getOrAdd(groups, group, () => []).push(transaction);
  };
  for (const transaction of recentTransactions(ledger)) {
    const rule = tab === "payees" ? ruleKey(transaction) : undefined;
    if (rule && rules[rule]) {
      const payee = payeeFor(ledger, transaction);
      const match = statementMatches.get(rule);
      if (!match) statementMatches.set(rule, { transaction, owner: payee });
      else if (match.owner !== payee) match.owner = "";
    }
    if (internal.has(transaction.id)) continue;
    if (tab === "categories") add(assignedCategory(ledger, transaction)?.id ?? "uncategorized", transaction);
    else if (tab === "trips") {
      const { annotation } = resolveAnnotation(ledger, transaction);
      const trip = annotation?.tripId ?? (annotation?.holiday ? "holiday" : "");
      if (trip && transaction.amount.minor < 0) add(trip, transaction);
      for (const repayment of ledger.connections?.transactions[transaction.id]?.repayments ?? [])
        if (repayment.trip) add(`trip-repayments:${repayment.trip}`, transaction);
    } else if (places) {
      const place = places.get(transaction.id)?.place;
      if (place) add(place.id, transaction);
    } else {
      const payee = payeeFor(ledger, transaction);
      if (payee) add(payee, transaction);
      if (rule && rules[rule] && resolveAnnotation(ledger, transaction).annotation === rules[rule]) add(rule, transaction);
    }
  }
  const payees = tab === "payees" ? Object.keys({ ...ledger.connections?.people, ...ledger.connections?.businesses }) : [];
  const defaults = new Set(payees.flatMap(id => payeeDirections.map(direction => payeeDefaultKey(id, direction))));
  const statementRules = tab === "payees" ? Object.entries(rules).filter(([id]) => !defaults.has(id)) : [];
  return { groups, statementMatches, statementRules };
}

/** The Organize page, with the dialog that deletes the selected item open while `deleting`. */
export function organizePage(ledger: Ledger, currency: string, selection: OrganizeSelection, compact = false, query = "", deleting = false) {
  const { tab } = selection;
  const byCategory = categoryIndex(ledger);
  const people = ledger.connections?.people ?? {};
  const businesses = ledger.connections?.businesses ?? {};
  const rules = ledger.annotations?.rules ?? {};
  const grouping = tab === "people" || tab === "businesses" ? "payees" : tab;
  const { groups, statementMatches, statementRules } = derived(ledger, `organize:${grouping}`, () => groupPayments(ledger, grouping));
  const payments = (id: string) => groups.get(id) ?? [];
  const summary = (id: string, withTotal = true) => {
    const rows = payments(id);
    const count = plural(rows.length, "payment");
    if (!withTotal || !rows.length || amountsHidden()) return count;
    const values = rows.map((transaction) => transactionValueIn(transaction, currency, ledger.quotes));
    const total = Math.abs(values.reduce<number>((sum, value) => sum + (value ?? 0), 0));
    return `${count} · ${values.includes(undefined) ? "rates needed" : plain(total, currency)}`;
  };
  const latest = (id: string) => {
    const [newest] = payments(id);
    return newest ? transactionDate(newest) : "";
  };

  const lists: Record<OrganizeTab, () => Item[]> = {
    trips: () => [
      ...(groups.has("holiday") ? [{ id: "holiday", name: "Unnamed holidays", note: summary("holiday") }] : []),
      ...Object.entries(ledger.trips ?? {}).map(([id, name]) => ({ id, name, note: summary(id) }))
        .sort((a, b) => latest(b.id).localeCompare(latest(a.id)) || a.name.localeCompare(b.name)),
    ],
    categories: () => [
      { id: "uncategorized", name: "Uncategorized", note: summary("uncategorized"), fixed: true },
      ...[...byCategory.values()].map((category) => ({
        id: category.id, name: `${category.icon} ${category.name}`, note: summary(category.id),
        group: category.direction === "expense" ? "Expenses" : "Income", fixed: isPermanentCategory(category.id),
      })),
    ],
    people: () => Object.entries(people).sort((a, b) => a[1].name.localeCompare(b[1].name))
      .map(([id, person]) => ({ id, name: person.name, note: summary(id, false) })),
    businesses: () => Object.entries(businesses).sort((a, b) => a[1].name.localeCompare(b[1].name))
      .map(([id, business]) => {
        const category = byCategory.get(payeeDefault(ledger, id, "expense")?.category ?? "");
        return { id, name: business.name, note: `${category?.name ?? "No default"} · ${summary(id)}` };
      }),
    places: () => Object.entries(ledger.places ?? {}).sort((a, b) => a[1].name.localeCompare(b[1].name))
      .map(([id, place]) => ({ id, name: place.name, note: `${place.region ? `${place.region}, ` : ""}${countryName(place.country)} · ${summary(id)}` })),
  };
  const statements = statementRules.map(([id, rule]): Item => {
    const match = statementMatches.get(id);
    const category = byCategory.get(rule.category)?.name ?? "Uncategorized";
    return { id, name: match ? paymentLabel(match.transaction) : "Unmatched statement name", note: `${category} · ${summary(id, false)}`, statement: true };
  }).sort((a, b) => a.name.localeCompare(b.name));
  const standalone = tab === "businesses" ? statements.filter(({ id }) => !statementMatches.get(id)?.owner) : [];
  const items = lists[tab]();
  const counts = { trips: Object.keys(ledger.trips ?? {}).length, categories: byCategory.size, people: Object.keys(people).length,
    businesses: Object.keys(businesses).length, places: Object.keys(ledger.places ?? {}).length };
  const named = organizeTabs[tab].toLowerCase();
  const item: Item | undefined = selection.item === "new" ? { id: "new", name: `New ${singular[tab]}`, note: "" }
    : items.find(({ id }) => id === selection.item) ?? standalone.find(({ id }) => id === selection.item) ?? (compact ? undefined : items[0]);

  const rail = `<div class="organize-tabs" role="group" aria-label="Organize">${Object.entries(organizeTabs).map(([id, label]) =>
    `<button type="button" data-organize-tab="${id}" aria-pressed="${id === tab}"><span>${label}</span><small>${counts[id as OrganizeTab]}</small></button>`).join("")}</div>`;
  const listRows = (rows: Item[]) => {
    let group: string | undefined;
    return `<ul data-scroll="${rows === standalone ? "statements" : tab}">${rows.map((entry) => {
      const heading = entry.group && entry.group !== group ? `<li class="organize-group" data-search-heading>${(group = entry.group)}</li>` : "";
      return `${heading}<li data-search="${escape(fold(entry.name))}"><button type="button" data-organize-item="${escape(entry.id)}" aria-pressed="${entry.id === item?.id}">
        <span>${escape(entry.name)}</span><small>${escape(entry.note)}</small></button></li>`;
    }).join("")}</ul>`;
  };
  const list = `<div class="organize-list">
    <button type="button" class="add-button organize-new" data-organize-item="new" aria-pressed="${item?.id === "new"}">${addIcon}New ${singular[tab]}</button>
    <input id="organize-search" type="search" placeholder="Search ${named}" aria-label="Search ${named}" value="${escape(query)}" autocomplete="off">
    ${standalone.length ? `<details class="statement-defaults" data-focus="statement-defaults" data-search-group ${item?.statement ? "open" : ""}>
      <summary>Statement-only defaults <small>${standalone.length}</small></summary>${listRows(standalone)}
    </details>` : ""}
    ${items.length ? listRows(items) : empty(`No ${named} yet.`)}
    ${items.length || standalone.length ? '<p role="status" data-search-empty hidden>No matches.</p>' : ""}
  </div>`;
  if (!item) return `<section class="organize">${rail}${list}</section>`;

  const id = item.id === "new" ? "" : item.id;
  const holiday = id === "holiday";
  const rows = [...payments(item.id), ...payments(`trip-repayments:${item.id}`)]
    .sort((a, b) => transactionDate(b).localeCompare(transactionDate(a)));
  const amount = (minor: number | undefined, kind: string) => minor === undefined ? "Rate needed"
    : minor ? `<span class="amount-${kind}">${moneyLabel(minor, currency)}</span>` : "—";
  const tripTotals = () => {
    const { repaid } = repaidPurchases(ledger);
    const values = (minor: (transaction: Transaction) => number) =>
      sumKnown(payments(item.id).map((transaction) => transactionValueIn(transaction, currency, ledger.quotes, minor(transaction))));
    const spent = values(({ amount }) => -amount.minor);
    const cost = values(({ id, amount }) => Math.max(0, -amount.minor - (repaid.get(id) ?? 0)));
    if (spent === cost) return "";
    return totals([["Spent", amount(spent, "expense")],
      ["Repaid", amount(spent === undefined || cost === undefined ? undefined : spent - cost, "income")], ["Your cost", amount(cost, "expense")]], "trip-amounts");
  };
  const editors: Record<OrganizeTab, () => string> = {
    trips: () => holiday
      ? "<p>Payments marked as a holiday without a trip. Open one to choose its trip, or move them all at once.</p>"
      : `${tripTotals()}<form class="organize-form" data-trip-editor="${escape(id)}">
        <div class="field-grid"><label>Name<input name="name" value="${id && escape(item.name)}" required maxlength="100" placeholder="Lisbon 05/27" data-focus="trip-name:${escape(item.id)}"></label></div>
        <div class="form-actions"><button type="submit" data-focus="trip-save:${escape(item.id)}">${id ? "Save" : "Add trip"}</button></div>
      </form>`,
    categories: () => item.fixed ? "" : categoryForm(byCategory.get(id)),
    people: () => {
      if (!id) return payeeForm(ledger, "person");
      const byPerson = derived(ledger, `people:${currency}`, () =>
        personTotals(ledger, currency, allTransactions(ledger), internalTransactionIds(ledger)));
      const { paid, received } = byPerson.get(id) ?? { paid: 0, received: 0 };
      return totals([["Paid", amount(paid && -paid, "expense")], ["Received", amount(received, "income")]], "person-amounts")
        + payeeForm(ledger, "person", id, people[id]);
    },
    businesses: () => payeeForm(ledger, "business", id, businesses[id]),
    places: () => {
      const place = ledger.places?.[id];
      const focus = `place:${escape(id)}`;
      const field = (name: "country" | "region" | "lat" | "lon", label: string, attributes: string) =>
        `<label>${label}<input name="${name}" value="${escape(place?.[name])}" ${attributes} data-focus="${focus}:${name}"></label>`;
      return `<form class="organize-form" data-place-editor="${escape(id)}">
        ${namesFields(focus, place, "Other names", "Spellings statements print, such as a truncated name.")}
        <div class="field-grid">
          ${field("country", "Country code", 'maxlength="2" pattern="[A-Za-z]{2}" required placeholder="CH"')}
          ${field("region", "Region", 'maxlength="100" placeholder="Optional"')}
          ${field("lat", "Latitude", 'type="number" step="any" min="-90" max="90" required')}
          ${field("lon", "Longitude", 'type="number" step="any" min="-180" max="180" required')}
        </div>
        <div class="form-actions"><button type="submit" data-focus="${focus}:save">${id ? "Save" : "Add place"}</button></div>
      </form>`;
    },
  };

  const statementForm = ({ id, name }: Item) => {
    const rule = rules[id];
    const match = statementMatches.get(id);
    const direction = match ? directionOf(match.transaction) : byCategory.get(rule.category)?.direction ?? "expense";
    return `<form class="organize-form statement-default" data-rule-editor="${escape(id)}">
      <strong>${escape(name)} <small>· ${direction === "expense" ? "Expense" : "Income"}</small></strong>
      <div class="field-grid"><label>Category<select name="category" data-focus="rule-category:${escape(id)}">
        ${option("", "Uncategorized")}${categoryOptions(categories(ledger, direction), rule.category)}${option("remove", "Remove default")}
      </select></label>
      ${direction === "expense" ? repeatsField(rule.cadence, `rule-cadence:${escape(id)}`) : ""}</div>
      <div class="form-actions"><button type="submit" data-focus="rule-save:${escape(id)}">Save</button></div>
    </form>`;
  };
  const exceptions = statements.filter(({ id }) => statementMatches.get(id)?.owner === item.id);
  const editor = item.statement ? statementForm(item) : editors[tab]() + (exceptions.length ? `<details class="statement-defaults" data-focus="exceptions:${escape(item.id)}">
    <summary>Statement-name defaults <small>${exceptions.length}</small></summary>
    <p>These take precedence when the statement name matches.</p>
    ${exceptions.map(statementForm).join("")}
  </details>` : "");

  const targets = [
    { id: "", name: { trips: "No trip", categories: "Uncategorized", people: "Nobody", businesses: "No business", places: "" }[tab] },
    ...tab === "trips" && !holiday ? [{ id: "holiday", name: "Unnamed holiday" }] : [],
    ...items.filter(({ id, fixed, group }) => id !== item.id && id !== "holiday" && !(tab === "categories" && (fixed || group !== item.group))),
  ];
  const removable = id && !item.fixed && !item.statement;
  // A place's payments are matched by name, so they follow whichever place matches next.
  const moving = tab === "places" ? 0 : rows.length;
  const deleteDialog = removable && deleting ? `<dialog class="editor-dialog" aria-labelledby="organize-delete-title">
    <div class="editor-heading"><h2 id="organize-delete-title">${holiday ? "Move unnamed holidays" : `Delete ${escape(item.name)}?`}</h2></div>
    <form class="annotation-form" data-organize-delete="${escape(item.id)}" data-close-on-save>
      ${moving ? `<label>Move ${moving === 1 ? "its payment" : `its ${moving} payments`} to<select name="into" data-focus="organize-into">${targets.map(({ id, name }) => option(id, name)).join("")}</select></label>` : tab === "places" ? "<p>Its payments lose this place.</p>" : "<p>No payments use it.</p>"}
      <div class="dialog-actions"><button type="button" data-close-editor>Cancel</button><button type="submit" class="danger-button" data-focus="organize-confirm">${holiday ? "Move payments" : "Delete"}</button></div>
    </form>
  </dialog>` : "";
  const shown = rows.slice(0, shownPayments);
  const filter = item.statement ? "" : tab === "categories" ? "category" : tab === "people" || tab === "businesses" ? "person" : "";
  const detail = `<div class="organize-detail">
    <div class="editor-heading organize-heading"><div><h2 id="organize-title">${escape(item.name)}</h2>${item.note ? `<small>${escape(item.note)}</small>` : ""}</div>
      ${removable ? `<button type="button" class="${holiday ? "" : "danger-outline-button"}" data-open-editor="${organizeDelete}" aria-haspopup="dialog">${holiday ? "Move all…" : "Delete…"}</button>` : ""}</div>
    ${editor}
    ${shown.length ? `<h3 class="section-label">Payments</h3><ul class="organize-payments" aria-label="Payments">${shown.map((transaction) => `<li>
        ${transactionDetails(ledger, transaction, "organize")}
        <span class="amount-${directionOf(transaction)}">${amountLabel(transaction.amount)}</span>
        ${annotationToggle(ledger, transaction)}
      </li>`).join("")}</ul>
      ${rows.length > shown.length ? filter
        ? `<button type="button" class="link-button" data-organize-show="${filter}:${escape(item.id)}">Show all ${rows.length} in Transactions <span aria-hidden="true">›</span></button>`
        : `<small>Showing the latest ${shown.length} of ${rows.length} payments.</small>` : ""}` : ""}
    ${deleteDialog}
  </div>`;
  return `<section class="organize">${rail}${list}${compact
    ? `<dialog class="flow-dialog organize-dialog" aria-labelledby="organize-title"><div class="flow-dialog-body">${detail}</div>
      <div class="dialog-actions"><button type="button" id="close-organize" autofocus>Close</button></div></dialog>`
    : detail}</section>`;
}
