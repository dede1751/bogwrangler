import type { Ledger, Transaction } from "../core/model";
import { categoryIndex, assignedCategory, directionOf, isPermanentCategory, payeeFor, payeesOf, resolveAnnotation } from "../core/categories";
import { allTransactions, linksOf, recentTransactions } from "../core/ledger";
import { internalTransactionIds } from "../core/transfers";
import { personTotals, repaidPurchases } from "../core/people";
import { paymentPlaces } from "../core/places";
import { countryName } from "../core/gazetteer";
import { transactionDate } from "../core/dates";
import { totalValueIn } from "../core/fx";
import { derived, getOrAdd } from "../core/memo";
import { fold } from "../core/identity";
import { annotationToggle, transactionDetails, categoryForm } from "./annotations";
import { namesFields, payeeForm } from "./people";
import { amountLabel, amountsHidden, binIcon, confirmDialog, currencySelector, detailDialog, empty, escape, icon, iconButton, moneyLabel, option, plain, plural, totals } from "./html";

export const organizeTabs = { trips: "Trips", categories: "Categories", people: "People", businesses: "Businesses", places: "Places" };
export type OrganizeTab = keyof typeof organizeTabs;
export const singular: Record<OrganizeTab, string> = { trips: "trip", categories: "category", people: "person", businesses: "business", places: "place" };
export interface OrganizeSelection { tab: OrganizeTab; item?: string }

/** The editor key of the dialog that deletes the selected item. */
export const organizeDelete = "organize:delete";

interface Item { id: string; name: string; note: string; group?: string; fixed?: boolean }

const shownPayments = 50;

function groupPayments(ledger: Ledger, tab: "payees" | "categories" | "trips" | "places") {
  const internal = internalTransactionIds(ledger);
  const places = tab === "places" ? paymentPlaces(ledger, allTransactions(ledger), internal) : undefined;
  const groups = new Map<string, Transaction[]>();
  const add = (group: string, transaction: Transaction) => {
    getOrAdd(groups, group, () => []).push(transaction);
  };
  for (const transaction of recentTransactions(ledger)) {
    if (internal.has(transaction.id)) continue;
    if (tab === "categories") add(assignedCategory(ledger, transaction)?.id ?? "uncategorized", transaction);
    else if (tab === "trips") {
      const { annotation } = resolveAnnotation(ledger, transaction);
      const trip = annotation?.tripId ?? (annotation?.holiday ? "holiday" : "");
      if (trip && transaction.amount.minor < 0) add(trip, transaction);
      for (const link of linksOf(ledger, transaction.id)) if (link.trip) add(`trip-repayments:${link.trip}`, transaction);
    } else if (places) {
      const place = places.get(transaction.id)?.place;
      if (place) add(place.id, transaction);
    } else {
      const payee = payeeFor(ledger, transaction);
      if (payee) add(payee, transaction);
    }
  }
  return groups;
}

/** The Organize page, with the dialog that deletes the selected item open while `deleting`. */
export function organizePage(ledger: Ledger, currency: string, selection: OrganizeSelection, compact = false, query = "", deleting = false) {
  const { tab } = selection;
  const byCategory = categoryIndex(ledger);
  const grouping = tab === "people" || tab === "businesses" ? "payees" : tab;
  const groups = derived(ledger, `organize:${grouping}`, () => groupPayments(ledger, grouping));
  const payments = (id: string) => groups.get(id) ?? [];
  const summary = (id: string, withTotal = true) => {
    const rows = payments(id);
    const count = plural(rows.length, "payment");
    if (!withTotal || !rows.length || amountsHidden()) return count;
    return `${count} · ${plain(Math.abs(totalValueIn(ledger, rows, currency, ({ amount }) => amount.minor)), currency)}`;
  };
  const latest = (id: string) => {
    const [newest] = payments(id);
    return newest ? transactionDate(newest) : "";
  };

  const lists: Record<OrganizeTab, () => Item[]> = {
    trips: () => [
      ...(groups.has("holiday") ? [{ id: "holiday", name: "Unnamed holidays", note: summary("holiday") }] : []),
      ...Object.entries(ledger.trips).map(([id, name]) => ({ id, name, note: summary(id) }))
        .sort((a, b) => latest(b.id).localeCompare(latest(a.id)) || a.name.localeCompare(b.name)),
    ],
    categories: () => [
      { id: "uncategorized", name: "Uncategorized", note: summary("uncategorized"), fixed: true },
      ...[...byCategory.values()].map((category) => ({
        id: category.id, name: `${category.icon} ${category.name}`, note: summary(category.id),
        group: category.direction === "expense" ? "Expenses" : "Income", fixed: isPermanentCategory(category.id),
      })),
    ],
    people: () => payeesOf(ledger, "person").sort((a, b) => a[1].name.localeCompare(b[1].name))
      .map(([id, person]) => ({ id, name: person.name, note: summary(id, false) })),
    businesses: () => payeesOf(ledger, "business").sort((a, b) => a[1].name.localeCompare(b[1].name))
      .map(([id, business]) => {
        const category = byCategory.get(business.expense?.category ?? "");
        return { id, name: business.name, note: `${category?.name ?? "No default"} · ${summary(id)}` };
      }),
    places: () => Object.entries(ledger.places).sort((a, b) => a[1].name.localeCompare(b[1].name))
      .map(([id, place]) => ({ id, name: place.name, note: `${place.region ? `${place.region}, ` : ""}${countryName(place.country)} · ${summary(id)}` })),
  };
  const items = lists[tab]();
  const counts = { trips: Object.keys(ledger.trips).length, categories: byCategory.size, people: payeesOf(ledger, "person").length,
    businesses: payeesOf(ledger, "business").length, places: Object.keys(ledger.places).length };
  const named = organizeTabs[tab].toLowerCase();
  const item: Item | undefined = selection.item === "new" ? { id: "new", name: `New ${singular[tab]}`, note: "" }
    : items.find(({ id }) => id === selection.item) ?? (compact ? undefined : items[0]);

  const rail = `<div class="organize-tabs" role="group" aria-label="Organize">${Object.entries(organizeTabs).map(([id, label]) =>
    `<button type="button" data-organize-tab="${id}" aria-pressed="${id === tab}"><span>${label}</span><small>${counts[id as OrganizeTab]}</small></button>`).join("")}</div>`;
  const listRows = (rows: Item[]) => {
    let group: string | undefined;
    return `<ul data-scroll="${tab}">${rows.map((entry) => {
      const heading = entry.group && entry.group !== group ? `<li class="organize-group" data-search-heading>${(group = entry.group)}</li>` : "";
      return `${heading}<li data-search="${escape(fold(entry.name))}"><button type="button" data-organize-item="${escape(entry.id)}" aria-pressed="${entry.id === item?.id}">
        <span>${escape(entry.name)}</span><small>${escape(entry.note)}</small></button></li>`;
    }).join("")}</ul>`;
  };
  const list = `<div class="organize-list">
    <button type="button" class="add-button organize-new" data-organize-item="new" aria-pressed="${item?.id === "new"}">${icon('<path d="M12 5v14M5 12h14"/>', 16, 2)}New ${singular[tab]}</button>
    <div class="organize-filters"><input id="organize-search" type="search" placeholder="Search ${named}" aria-label="Search ${named}" value="${escape(query)}" autocomplete="off">${currencySelector(ledger.currencies, currency)}</div>
    ${items.length ? listRows(items) : empty(`No ${named} yet.`)}
    ${items.length ? '<p role="status" data-search-empty hidden>No matches.</p>' : ""}
  </div>`;
  if (!item) return `<section class="organize">${rail}${list}</section>`;

  const id = item.id === "new" ? "" : item.id;
  const holiday = id === "holiday";
  const rows = [...payments(item.id), ...payments(`trip-repayments:${item.id}`)]
    .sort((a, b) => transactionDate(b).localeCompare(transactionDate(a)));
  const amount = (minor: number, kind: string) => minor ? `<span class="amount-${kind}">${moneyLabel(minor, currency)}</span>` : "—";
  const tripTotals = () => {
    const { repaid } = repaidPurchases(ledger);
    const spent = totalValueIn(ledger, payments(item.id), currency, ({ amount }) => -amount.minor);
    const cost = totalValueIn(ledger, payments(item.id), currency, ({ id, amount }) => Math.max(0, -amount.minor - (repaid.get(id) ?? 0)));
    if (spent === cost) return "";
    return totals([["Spent", amount(spent, "expense")],
      ["Repaid", amount(spent - cost, "income")], ["Your cost", amount(cost, "expense")]], "trip-amounts");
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
        + payeeForm(ledger, "person", id);
    },
    businesses: () => payeeForm(ledger, "business", id),
    places: () => {
      const place = ledger.places[id];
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

  const targets = [
    { id: "", name: { trips: "No trip", categories: "Uncategorized", people: "Nobody", businesses: "No business", places: "" }[tab] },
    ...tab === "trips" && !holiday ? [{ id: "holiday", name: "Unnamed holiday" }] : [],
    ...items.filter(({ id, fixed, group }) => id !== item.id && id !== "holiday" && !(tab === "categories" && (fixed || group !== item.group))),
  ];
  const removable = id && !item.fixed;
  // A place's payments are matched by name, so they follow whichever place matches next.
  const moving = tab === "places" ? 0 : rows.length;
  const deleteDialog = removable && deleting ? confirmDialog(`data-organize-delete="${escape(item.id)}"`, holiday ? "Move unnamed holidays" : `Delete ${escape(item.name)}?`,
    moving ? `<label>Move ${moving === 1 ? "its payment" : `its ${moving} payments`} to<select name="into" data-focus="organize-into">${targets.map(({ id, name }) => option(id, name)).join("")}</select></label>`
      : tab === "places" ? "<p>Its payments lose this place.</p>" : "<p>No payments use it.</p>",
    holiday ? "Move payments" : "Delete") : "";
  const shown = rows.slice(0, shownPayments);
  const filter = tab === "categories" ? "category" : tab === "people" || tab === "businesses" ? "person" : "";
  const detail = `<div class="organize-detail">
    <div class="editor-heading organize-heading"><div><h2 id="organize-title">${escape(item.name)}</h2>${item.note ? `<small>${escape(item.note)}</small>` : ""}</div>
      ${!removable ? "" : holiday ? `<button type="button" data-open-editor="${organizeDelete}" aria-haspopup="dialog">Move all…</button>` : iconButton("Delete", binIcon, `data-open-editor="${organizeDelete}" aria-haspopup="dialog"`)}</div>
    ${editors[tab]()}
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
  return `<section class="organize">${rail}${list}${compact ? detailDialog("organize", item.name, detail) : detail}</section>`;
}
