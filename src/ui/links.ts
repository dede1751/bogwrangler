import { linkMatches, linkTypes, tripMatches, type LinkMatch, type LinkType } from "../core/links";
import { accountIndex, transactionById } from "../core/ledger";
import type { Ledger, Transaction } from "../core/model";
import { transactionDate } from "../core/dates";
import { format } from "../core/money";
import { transactionLabel, unlinkedAmount } from "../core/people";
import { fold } from "../core/identity";
import { amountLabel, displayedDate, escape, plural, segmented } from "./html";

export interface LinkSelection { key: string; type: LinkType; allDates?: boolean }

export const typeNames: Record<LinkType, string> = { transfer: "Transfer", repayment: "Repayment", refund: "Refund" };
const help = (type: LinkType, outgoing: boolean) => ({
  transfer: "Money moving between your own accounts. Both payments leave income and spending.",
  repayment: outgoing ? "Someone paid you back their share. The purchase then counts as shared." : "Your share of a purchase someone else paid back. The purchase then counts as shared.",
  refund: outgoing ? "A shop or service returned money for this purchase." : "Money a shop or service returned for an earlier purchase.",
})[type];

/** The full-size picker for the payment on the other side of a transfer, repayment, or refund. */
export function linkDialog(ledger: Ledger, { key, type, allDates = false }: LinkSelection) {
  const self = transactionById(ledger, key);
  if (!self) return "";
  const accounts = accountIndex(ledger);
  const outgoing = self.amount.minor < 0;
  const left = outgoing ? self.amount : { ...self.amount, minor: unlinkedAmount(ledger, self) };
  const matches = linkMatches(ledger, key, type, allDates);
  const best = matches.filter(({ score }) => score >= 3).slice(0, 5);
  const distance = ({ transaction }: LinkMatch) => Math.abs(Date.parse(transaction.bookedOn) - Date.parse(self.bookedOn));
  const rest = matches.filter((match) => !best.includes(match)).sort((a, b) => distance(a) - distance(b));
  const accountName = ({ accountId }: Transaction) => accounts.get(accountId)?.label ?? accountId;
  const row = (search: string, target: string, name: string, note: string, amount = "") => `<li data-search="${escape(fold(search))}">
    <button type="button" ${target}><span><strong>${escape(name)}</strong><small>${escape(note)}</small></span>${amount}</button></li>`;
  const list = (title: string, rows: string[]) => rows.length
    ? `<div class="link-group" data-search-group><h3 class="section-label">${title}</h3><ul class="link-list">${rows.join("")}</ul></div>` : "";
  const payments = (title: string, items: LinkMatch[]) => list(title, items.map(({ transaction, reasons }) => {
    const { id, amount } = transaction;
    const [date, account, label] = [transactionDate(transaction), accountName(transaction), transactionLabel(ledger, transaction)];
    return row(`${label} ${account} ${format(amount)} ${Math.abs(amount.minor) / 100} ${date}`, `data-link-pick="${escape(id)}"`,
      label, [date, account, ...reasons].join(" · "), `<span class="amount-${outgoing ? "income" : "expense"}">${amountLabel(amount)}</span>`);
  }));
  // Pooled trip costs are paid back as a whole, so an incoming repayment can also go to a trip.
  const trips = type === "repayment" && !outgoing ? tripMatches(ledger, key, allDates) : [];
  const tripList = list("Trips", trips.map(({ id, name, from, to, count }) => row(`${name} trip ${from} ${to}`, `data-link-trip="${escape(id)}"`,
    name, `${from === to ? from : `${from} to ${to}`} · ${plural(count, "payment")} · a share of each`)));
  return `<dialog class="flow-dialog link-dialog" aria-labelledby="link-title">
    <div class="editor-heading link-heading"><button type="button" class="icon-button" data-close-link aria-label="Back to the payment">←</button>
      <div><h2 id="link-title">Link ${amountLabel(left)} to</h2><small>${escape(transactionLabel(ledger, self))} · ${displayedDate(self)} · ${escape(accountName(self))}</small></div></div>
    ${segmented("Link type", "data-link-type", linkTypes.map((option) => [option, typeNames[option]]), type)}
    <p class="link-help">${help(type, outgoing)}</p>
    <input id="link-search" type="search" placeholder="Search amount, name or account" aria-label="Search payments" data-focus="link-search">
    <div class="link-results"><button type="button" class="link-dates" data-link-dates aria-pressed="${allDates}" data-focus="link-dates">${allDates
      ? `Only show payments ${type === "transfer" ? "within a week" : "near the purchase"}` : "Show payments further apart"}</button>
      ${payments("Best matches", best)}${tripList}${payments(best.length ? "Other payments" : "Payments", rest)}
      <p class="widget-empty" data-search-empty ${matches.length || trips.length ? "hidden" : ""}>No matching payments${allDates ? "" : type === "transfer" ? " within a week" : " in the four months after the purchase"}.</p></div>
  </dialog>`;
}
