import type { Business, Ledger, Person, Transaction } from "../core/model";
import { categories, payeeDefault } from "../core/categories";
import { categoryOptions, repeatsField } from "./annotations";
import { businessLocations, expenseContributions, transactionLabel, unlinkedAmount } from "../core/people";
import { transactionById } from "../core/ledger";
import { amountLabel, displayedDate, escape, moneyLabel, option } from "./html";
import { fold } from "../core/identity";

/** People and businesses in one alphabetical list; a name used by both says which is which. */
export function payeeOptions(ledger: Ledger, selected = "") {
  const payees = [...Object.entries(ledger.connections?.people ?? {}), ...Object.entries(ledger.connections?.businesses ?? {})];
  const counts = new Map<string, number>();
  for (const [, { name }] of payees) counts.set(fold(name), (counts.get(fold(name)) ?? 0) + 1);
  return payees.sort((a, b) => a[1].name.localeCompare(b[1].name) || a[0].localeCompare(b[0])).map(([id, { name }]) =>
    option(id, `${name}${counts.get(fold(name))! > 1 ? id.startsWith("person:") ? " · person" : " · business" : ""}`, id === selected)).join("");
}
/** Repayments and refunds linked to a payment, with the button that opens the payment picker. */
export function linkSection(ledger: Ledger, transaction: Transaction, contributions: ReturnType<typeof expenseContributions>) {
  if (!transaction.amount.minor) return "";
  const currency = transaction.amount.currency;
  const people = ledger.connections?.people ?? {};
  const repayments = ledger.connections?.transactions[transaction.id]?.repayments ?? [];
  const paid = contributions.get(transaction.id);
  const outgoing = transaction.amount.minor < 0;
  const left = outgoing ? 0 : unlinkedAmount(ledger, transaction);
  const row = (content: string) => `<div class="connection-row">${content}</div>`;
  const rows = outgoing
    ? paid ? [`<strong>Your cost · ${moneyLabel(-transaction.amount.minor - [...paid.values()].reduce((sum, amount) => sum + amount, 0), currency)}</strong>`,
      ...[...paid].map(([person, amount]) => `<span>${person ? `Repaid by ${escape(people[person].name)}` : "Refunded"} · ${moneyLabel(amount, currency)}</span>`)] : []
    : repayments.map((repayment) => {
      const linked = (type: string, name: string, note = "") =>
        `<span><span class="link-type">${type}</span>${escape(name)} · ${moneyLabel(repayment.amount, currency)}${note && `<small>${note}</small>`}</span>
        <button type="button" data-remove-repayment="${escape(repayment.id)}" data-key="${escape(transaction.id)}" class="danger-outline-button">Unlink</button>`;
      if (repayment.trip) return linked("Repayment", ledger.trips?.[repayment.trip] ?? "Trip", "A share of every payment on the trip");
      const type = repayment.person ? "Repayment" : "Refund";
      const expense = transactionById(ledger, repayment.expense!);
      // The purchase can drop out of the imported files; the receipt can still be unlinked.
      if (!expense) return linked(type, "Payment no longer available");
      const converted = expense.amount.currency === currency ? "" : ` · ${moneyLabel(repayment.settled, expense.amount.currency)}`;
      return linked(type, transactionLabel(ledger, expense), `${displayedDate(expense)} · ${amountLabel(expense.amount)}${converted}`);
    });
  return `<div class="link-section"><h3 class="section-label">Linked payments</h3>${rows.map(row).join("")}
    ${outgoing || left > 0 ? `<button type="button" class="add-button link-open" data-open-link="${escape(transaction.id)}" data-focus="link-open:${escape(transaction.id)}"><span>${repayments.length ? `Link the other ${moneyLabel(left, currency)}` : "Link a transfer, repayment or refund"}</span><span aria-hidden="true">›</span></button>` : ""}
  </div>`;
}

/** The name of a person, business or place, and the other names statements use for it. */
export const namesFields = (field: string, named: { name: string; aliases: string[] } | undefined, label: string, hint: string) =>
  `<div class="field-grid names-grid">
    <label>Name<input name="name" value="${escape(named?.name)}" maxlength="100" required data-focus="${field}:name"></label>
    <label>${label}<textarea name="aliases" rows="2" data-focus="${field}:aliases" placeholder="One per line" aria-describedby="${field}:aliases-hint">${escape(named?.aliases.join("\n"))}</textarea>
      <small id="${field}:aliases-hint">${hint}</small></label>
  </div>`;

export function payeeForm(ledger: Ledger, kind: "person" | "business", id = "", payee?: Person | Business) {
  const field = `${kind}:${id}`;
  const expense = id ? payeeDefault(ledger, id, "expense") : undefined;
  const income = id ? payeeDefault(ledger, id, "income") : undefined;
  return `<form class="organize-form" data-${kind}-editor="${escape(id)}">
    ${kind === "business" ? namesFields(field, payee, "Other statement names", "Matched against the start of the payee text.")
      : namesFields(field, payee, "Other names", "As they appear on your statements.")}
    ${id ? `<fieldset class="form-section"><legend>Defaults for unedited payments</legend><div class="field-grid">
      <label>Expense category<select name="expense" data-focus="${field}:expense"><option value="">None</option>${categoryOptions(categories(ledger, "expense"), expense?.category)}</select></label>
      ${repeatsField(expense?.cadence, `${field}:cadence`)}
      <label>Income category<select name="income" data-focus="${field}:income"><option value="">None</option>${categoryOptions(categories(ledger, "income"), income?.category)}</select></label>
      ${kind === "business" ? `<label>Place<select name="location" data-focus="${field}:location">${businessLocations.map(([value, label]) =>
        option(value, label, value === ((payee as Business | undefined)?.location ?? ""))).join("")}</select></label>` : ""}
    </div></fieldset>` : ""}
    <div class="form-actions"><button type="submit" data-focus="${field}:save">${id ? "Save" : `Add ${kind}`}</button></div>
  </form>`;
}
