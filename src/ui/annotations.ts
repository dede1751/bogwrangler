import {
  categories, assignedCategory, directionOf, isPermanentCategory, monthFor, payeeFor, paymentLabel, reportedOn, resolveAnnotation, spendingGroups, transactionDescriptionLimit,
  type Category,
} from "../core/categories";
import type { Cadence, Ledger, Transaction } from "../core/model";
import { amountLabel, bookingDateNote, displayedDate, escape, monthName, monthTitle, option, statementText } from "./html";
import { linkSection, payeeOptions } from "./people";
import { expenseContributions, transactionLabel } from "../core/people";
import { addMonths, monthRange, transactionDate } from "../core/dates";
import { derived } from "../core/memo";
import { accountIndex } from "../core/ledger";
import { internalTransactionIds } from "../core/transfers";

const cadences = { once: "One-time", monthly: "Monthly", advance: "Monthly, in advance", yearly: "Yearly" };
/** How often a payment repeats: payments marked monthly or yearly are the recurring ones. */
export const repeatsField = (selected: Cadence = "once", focus: string) =>
  `<label>Repeats<select name="cadence" data-focus="${focus}">${Object.entries(cadences).map(([value, name]) =>
    option(value, name, value === selected, value === "advance" ? 'data-short="Advance"' : "")).join("")}</select></label>`;
/** Alphabetical in each direction, so typing a letter lands near the wanted option, with the Others last. */
export const categoryOptions = (options: Category[], selected = "") => {
  const list = (direction: Category["direction"]) => options.filter((c) => c.direction === direction)
    .sort((a, b) => Number(isPermanentCategory(a.id)) - Number(isPermanentCategory(b.id)) || a.name.localeCompare(b.name))
    .map(({ id, icon, name }) => option(id, `${icon} ${name}`, id === selected)).join("");
  const [expense, income] = [list("expense"), list("income")];
  return expense && income ? `<optgroup label="Expenses">${expense}</optgroup><optgroup label="Income">${income}</optgroup>` : expense + income;
};

export function categoryForm(category?: Category) {
  const id = category ? "category:" + escape(category.id) : "category";
  return `<form class="category-form organize-form" ${category ? `data-category-id="${escape(category.id)}"` : ""}>
    <div class="field-grid category-grid">
      <label>Emoji<input class="emoji-input" name="icon" value="${escape(category?.icon)}" required maxlength="32" data-focus="${id}:icon"></label>
      <label>Name<input name="name" value="${escape(category?.name)}" required maxlength="60" data-focus="${id}:name"></label>
      ${category ? "" : '<label>Direction<select name="direction" data-focus="category:direction"><option value="expense">Expense</option><option value="income">Income</option></select></label>'}
      ${category?.direction !== "income" ? `<label>Spending group<select name="spending-group" data-focus="${id}:group">${Object.entries(spendingGroups).map(([group, { name }]) =>
        option(group, name, group === (category?.spendingGroup ?? "non-essential"))).join("")}</select></label>` : ""}
    </div>
    <div class="form-actions"><button type="submit" data-focus="${id}:save">${category ? "Save" : "Add category"}</button></div>
  </form>`;
}

const editorFocus = (transaction: Transaction, draft: boolean) => `annotation:${draft ? "import" : "saved"}:${escape(transaction.id)}`;
const contributionsOf = (ledger: Ledger) => derived(ledger, "ui:contributions", () => expenseContributions(ledger));

/** A line that opens to show what the statement says about a payment. */
export function transactionDetails(ledger: Ledger, transaction: Transaction, mode: "saved" | "import" | "organize" | "editor") {
  const { id, description, originalAmount, fee, seen: [source] } = transaction;
  const label = escape(transactionLabel(ledger, transaction));
  const file = ledger.sources.documents[source.document]?.filename;
  return `<details class="payment-details" data-focus="${mode}-transaction:${escape(id)}">
    <summary>${mode === "organize" ? `<span>${label}<small>${displayedDate(transaction)}</small></span>` : mode === "editor" ? "Statement text" : label}</summary>
    <pre>${statementText(description)}</pre>
    ${bookingDateNote(transaction)}
    ${mode === "import" || !file ? "" : `<small>${escape(file)} · ${escape(source.position)}</small>`}
    ${originalAmount ? `<small>Original amount ${amountLabel(originalAmount)}</small>` : ""}
    ${fee ? `<small>Included fee ${amountLabel(fee)}</small>` : ""}
  </details>`;
}

/** The current category, trip and links of a payment, as a button that opens its editor. */
export function annotationToggle(ledger: Ledger, transaction: Transaction, draft = false) {
  const direction = directionOf(transaction);
  const { annotation, automatic } = resolveAnnotation(ledger, transaction);
  const category = assignedCategory(ledger, transaction);
  const payee = payeeFor(ledger, transaction);
  const payeeName = ledger.connections?.people[payee]?.name ?? ledger.connections?.businesses?.[payee]?.name;
  const repayments = ledger.connections?.transactions[transaction.id]?.repayments;
  const trip = ledger.trips?.[annotation?.tripId ?? ""];
  // A purchase counts as shared once someone has paid back part of it.
  const repaid = direction === "expense" && [...contributionsOf(ledger).get(transaction.id)?.keys() ?? []].some(Boolean);
  const linked = repayments?.length ? repayments.some(({ person }) => person === undefined) ? "Refund linked" : "Repayment linked" : "";
  const title = [category ? `${category.icon} ${category.name}` : "Uncategorized",
    annotation?.cadence && annotation.cadence !== "once" && (annotation.cadence === "yearly" ? "Yearly" : "Monthly"),
    !trip && annotation?.holiday && direction === "expense" && "Holiday"].filter(Boolean).join(" · ");
  const month = reportedOn(ledger, transaction).slice(0, 7);
  const notes = [!transactionDate(transaction).startsWith(month) && `For ${monthTitle(month)}`, trip, automatic && "Payee default", payeeName !== transactionLabel(ledger, transaction) && payeeName, repaid && "Shared expense", linked].filter(Boolean);
  return editorButton(transaction, title, notes.filter((note) => typeof note === "string"), category?.color, "Edit", draft);
}

/** The button in a payment's row that opens its editor; on a phone it covers the whole card. */
export const editorButton = (transaction: Transaction, title: string, notes: string[] = [], color = "#7a886b", action = "Edit", draft = false) =>
  `<div class="annotation" style="--category-color:${escape(color)}">
    <button type="button" class="annotation-toggle" data-open-editor="${escape(transaction.id)}" data-focus="${editorFocus(transaction, draft)}:toggle" aria-haspopup="dialog">
      <span>${escape(title)}${notes.length ? ` <small class="annotation-notes">${notes.map((note, index) => `<span>${escape(note)}${index < notes.length - 1 ? " ·" : ""}</span>`).join(" ")}</small>` : ""}</span><span class="edit-label">${action}</span></button>
  </div>`;

/**
 * The editor of a payment's category, payee, description, trip, repeats and month, with its linked payments and
 * statement text. A transfer between your own accounts has no labels, so it shows only the last two.
 */
export function annotationDialog(ledger: Ledger, transaction: Transaction, draft: boolean) {
  const direction = directionOf(transaction);
  const account = accountIndex(ledger).get(transaction.accountId)?.label ?? transaction.accountId;
  const internal = internalTransactionIds(ledger).has(transaction.id);
  const heading = `<div class="editor-heading"><h2>${escape(transactionLabel(ledger, transaction))}</h2><small>${displayedDate(transaction)} · ${escape(account)} · <span class="amount-${internal ? "neutral" : direction}">${amountLabel(transaction.amount)}</span></small></div>`;
  const about = `${draft ? "" : linkSection(ledger, transaction)}${transactionDetails(ledger, transaction, "editor")}`;
  if (internal) return `<dialog class="editor-dialog" aria-label="Internal transfer">${heading}${about}
    <div class="dialog-actions"><button type="button" data-close-editor>Close</button></div></dialog>`;
  const { annotation } = resolveAnnotation(ledger, transaction);
  const selected = assignedCategory(ledger, transaction)?.id ?? "";
  const focus = editorFocus(transaction, draft);
  const tripId = annotation?.tripId ?? (annotation?.holiday ? "holiday" : "");
  const date = transactionDate(transaction);
  const paid = date.slice(0, 7);
  const chosen = annotation?.month ?? monthFor(date, annotation?.cadence);
  const months = [...new Set([...monthRange(addMonths(paid, -11), addMonths(paid, 3)), chosen])].sort();
  return `<dialog class="editor-dialog" aria-label="Edit transaction">
    ${heading}
    <form class="annotation-form" data-annotation="${escape(transaction.id)}" data-close-on-save ${draft ? "data-draft" : ""}>
      <div class="annotation-fields">
        <label>Category<select name="category" data-focus="${focus}:category">
          <option value="" ${selected ? "" : "selected"}>Uncategorized</option>
          ${categoryOptions(categories(ledger, direction), selected)}
        </select></label>
        ${draft ? "" : `<label>Person or business<select name="payee" data-searchable data-focus="${focus}:payee"><option value="">None</option>${payeeOptions(ledger, payeeFor(ledger, transaction))}<option data-create="new:">Add person</option><option data-create="new-business:">Add business</option></select></label>
        <label class="wide-field" hidden>Recognize later payments that start with<input name="printed" type="text" maxlength="100" data-focus="${focus}:printed">
          <small>The statement says “${statementText(paymentLabel(transaction))}”. Clear this to assign only this payment.</small></label>`}
        <label class="wide-field">Description<input name="description" type="text" maxlength="${transactionDescriptionLimit}" value="${escape(annotation?.description)}" data-focus="${focus}:description"></label>
        ${direction === "expense" ? `<label>Trip<select name="trip" data-searchable data-focus="${focus}:trip">
          <option value="">None</option>
          ${option("holiday", "Unnamed holiday", tripId === "holiday")}
          ${Object.entries(ledger.trips ?? {}).sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => option(id, name, id === tripId)).join("")}
          <option data-create>Add trip</option>
        </select></label>
        ${repeatsField(annotation?.cadence, `${focus}:cadence`)}
        <label class="month-field">For month<select name="month" data-paid="${date}" data-focus="${focus}:month">${months.map((month) =>
          option(month, monthTitle(month), month === chosen, `data-short="${monthName(month)} ’${month.slice(2, 4)}"`)).join("")}</select></label>` : ""}
      </div>
      ${about}
      <div class="dialog-actions"><button type="button" data-close-editor>Cancel</button><button type="submit" data-focus="${focus}:apply">Save</button></div>
    </form>
  </dialog>`;
}
