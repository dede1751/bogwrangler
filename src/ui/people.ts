import type { Ledger, Repayment, Transaction } from "../core/model";
import { categories, isPerson, resolveAnnotation } from "../core/categories";
import { categoryOptions, repeatsField } from "./annotations";
import { businessLocations, transactionLabel, unlinkedAmount } from "../core/people";
import { accountName, linksOf, transactionById } from "../core/ledger";
import { confirmedTransfers } from "../core/transfers";
import { amountLabel, displayedDate, escape, moneyLabel, option } from "./html";
import { fold } from "../core/identity";

/** People and businesses in one alphabetical list; a name used by both says which is which. */
export function payeeOptions(ledger: Ledger, selected = "") {
  const payees = Object.entries(ledger.payees);
  const counts = new Map<string, number>();
  for (const [, { name }] of payees) counts.set(fold(name), (counts.get(fold(name)) ?? 0) + 1);
  return payees.sort((a, b) => a[1].name.localeCompare(b[1].name) || a[0].localeCompare(b[0])).map(([id, { name }]) =>
    option(id, `${name}${counts.get(fold(name))! > 1 ? isPerson(id) ? " · person" : " · business" : ""}`, id === selected)).join("");
}
/** The payments linked to this one, each opening its own editor, with the button that links another. */
export function linkSection(ledger: Ledger, transaction: Transaction) {
  const { id, amount: { minor, currency } } = transaction;
  if (!minor) return "";
  const outgoing = minor < 0;
  const row = (type: string, name: string, amount: string, note: string, target: string, unlink: string) => {
    const text = `<span><span class="link-type">${type}</span>${escape(name)}${amount && ` · ${amount}`}${note && `<small>${note}</small>`}</span>`;
    return `<div class="connection-row">${target ? `<button type="button" class="linked-payment" ${target}>${text}<span aria-hidden="true">›</span></button>` : text}${unlink}</div>`;
  };
  const opens = (linked: Transaction) => `data-open-editor="${escape(linked.id)}" data-focus="linked:${escape(linked.id)}"`;
  const about = (linked: Transaction) => `${displayedDate(linked)} · ${amountLabel(linked.amount)}`;
  const unlink = (link: string) => `<button type="button" data-remove-repayment="${escape(link)}" class="danger-outline-button">Unlink</button>`;
  const kind = ({ type }: Repayment) => type === "repayment" ? "Repayment" : "Refund";
  const links = linksOf(ledger, id);
  const section = (rows: string[], add = "") => rows.length || add
    ? `<div class="link-section"><h3 class="section-label">Linked payments</h3>${rows.join("")}${add && `
    <button type="button" class="add-button link-open" data-open-link="${escape(id)}" data-focus="link-open:${escape(id)}"><span>${add}</span><span aria-hidden="true">›</span></button>`}</div>` : "";

  const pair = confirmedTransfers(ledger).find(({ debitId, creditId }) => debitId === id || creditId === id);
  if (pair) {
    const other = transactionById(ledger, outgoing ? pair.creditId : pair.debitId)!;
    return section([row("Transfer", `${outgoing ? "To" : "From"} ${accountName(ledger, other.accountId)}`, "", about(other), opens(other),
      `<button type="button" data-separate="${escape(pair.id)}" class="danger-outline-button">${pair.linked ? "Unlink" : "Separate"}</button>`)]);
  }
  const link = "Link a transfer, repayment or refund";
  if (outgoing) {
    const cost = links.reduce((sum, { settled }) => sum - settled, -minor);
    const shared = linksOf(ledger, resolveAnnotation(ledger, transaction).annotation?.tripId ?? "");
    const receipts = (rows: typeof links, note?: string) => rows.map((repayment) => {
      const incoming = transactionById(ledger, repayment.receipt)!;
      return row(kind(repayment), transactionLabel(ledger, incoming), note ? "" : moneyLabel(repayment.settled, currency),
        [about(incoming), note].filter(Boolean).join(" · "), opens(incoming), note ? "" : unlink(repayment.id));
    });
    return section([...links.length ? [`<div class="connection-row"><strong>Your cost · ${moneyLabel(cost, currency)}</strong></div>`] : [],
      ...receipts(links), ...receipts(shared, "for the whole trip")], link);
  }
  const left = unlinkedAmount(ledger, transaction);
  return section(links.map((repayment) => {
    const amount = moneyLabel(repayment.amount, currency);
    if (repayment.trip) return row("Repayment", ledger.trips[repayment.trip], amount, "A share of every payment on the trip",
      `data-open-trip="${escape(repayment.trip)}" data-focus="linked:${escape(repayment.trip)}"`, unlink(repayment.id));
    const expense = transactionById(ledger, repayment.expense!)!;
    const converted = expense.amount.currency === currency ? "" : ` · ${moneyLabel(repayment.settled, expense.amount.currency)}`;
    return row(kind(repayment), transactionLabel(ledger, expense), amount, about(expense) + converted, opens(expense), unlink(repayment.id));
  }), left > 0 ? links.length ? `Link the other ${moneyLabel(left, currency)}` : link : "");
}

/** The name of a person, business or place, and the other names statements use for it. */
export const namesFields = (field: string, named: { name: string; aliases: string[] } | undefined, label: string, hint: string) =>
  `<div class="field-grid names-grid">
    <label>Name<input name="name" value="${escape(named?.name)}" maxlength="100" required data-focus="${field}:name"></label>
    <label>${label}<textarea name="aliases" rows="2" data-focus="${field}:aliases" placeholder="One per line" aria-describedby="${field}:aliases-hint">${escape(named?.aliases.join("\n"))}</textarea>
      <small id="${field}:aliases-hint">${hint}</small></label>
  </div>`;

export function payeeForm(ledger: Ledger, kind: "person" | "business", id = "") {
  const field = `${kind}:${id}`;
  const payee = id ? ledger.payees[id] : undefined;
  return `<form class="organize-form" data-${kind}-editor="${escape(id)}">
    ${kind === "business" ? namesFields(field, payee, "Other statement names", "Matched against the start of the payee text.")
      : namesFields(field, payee, "Other names", "As they appear on your statements.")}
    ${id ? `<fieldset class="form-section"><legend>Defaults for unedited payments</legend><div class="field-grid">
      <label>Expense category<select name="expense" data-focus="${field}:expense"><option value="">None</option>${categoryOptions(categories(ledger, "expense"), payee?.expense?.category)}</select></label>
      ${repeatsField(payee?.expense?.cadence, `${field}:cadence`)}
      <label>Income category<select name="income" data-focus="${field}:income"><option value="">None</option>${categoryOptions(categories(ledger, "income"), payee?.income?.category)}</select></label>
      ${kind === "business" ? `<label>Place<select name="location" data-focus="${field}:location">${businessLocations.map(([value, label]) =>
        option(value, label, value === (payee?.location ?? ""))).join("")}</select></label>` : ""}
    </div></fieldset>` : ""}
    <div class="form-actions"><button type="submit" data-focus="${field}:save">${id ? "Save" : `Add ${kind}`}</button></div>
  </form>`;
}
