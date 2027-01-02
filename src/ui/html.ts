import type { Money, Transaction } from "../core/model";
import { transactionDate } from "../core/dates";
import { format } from "../core/money";

export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
/** A bar length from 0 to 1 by square root, so one large amount does not shrink every other bar to nothing. */
export const rootShare = (minor: number, max: number) => max > 0 ? Math.sqrt(Math.abs(minor) / max) : 0;
let hidden = false;
/** Hides amounts in everything rendered after this, for showing the app to others. */
export const hideAmounts = (hide: boolean) => { hidden = hide; };
export const amountsHidden = () => hidden;
/**
 * Money as plain text, for tooltips that are escaped as a whole. With amounts hidden it is a share of `base`, the
 * total the widget compares amounts with, or dots without one.
 */
export const plain = (minor: number, currency: string, base?: number) =>
  !hidden ? format({ minor, currency }) : base ? share(minor, base) : "•••";
/** Money as markup; with amounts hidden and no `base`, a blurred stand-in that does not carry the amount. */
export const moneyLabel = (minor: number, currency: string, base?: number) => hidden && !base
  ? `<span class="hidden-amount" role="img" aria-label="Hidden amount">${escape(format({ minor: Math.sign(minor) * 88888 || 88888, currency }))}</span>`
  : escape(plain(minor, currency, base));
/** What a statement printed, as markup; with amounts hidden its digits are masked, since it often repeats the amount. */
export const statementText = (text: string) => escape(hidden ? text.replace(/\d/g, "•") : text);
/** A payment's own amount, as markup. */
export const amountLabel = ({ minor, currency }: Money) => moneyLabel(minor, currency);
/** A panel's title with its actions beside it. */
export const sectionHeading = (title: string, actions = "") => `<div class="widget-heading"><h2>${title}</h2>${actions}</div>`;
export const empty = (text: string) => `<p class="widget-empty">${text}</p>`;

/** A widget's caption: what it covers on the left and, as markup, its headline amount on the right. */
export const caption = (left: string, right = "") =>
  `<div class="trend-caption"><span>${left}</span>${right && `<span>${right}</span>`}</div>`;
/** Amounts side by side under their labels; a kind such as "income" colours the amount. */
export const totals = (items: (readonly [label: string, amount: string, kind?: string])[], className = "") =>
  `<dl class="totals ${className}">${items.map(([label, amount, kind]) =>
    `<div><dt>${label}</dt><dd${kind ? ` class="amount-${kind}"` : ""}>${amount}</dd></div>`).join("")}</dl>`;

/** A bar under a list row, filled to a fraction from 0 to 1. */
export const meter = (fraction: number) => `<span class="payee-meter" aria-hidden="true"><span style="width:${100 * fraction}%"></span></span>`;
/** A list row that opens its payments. The name and amount are markup; `more` follows them, such as a note and a meter. */
interface RankingRow { id: string; name: string; amount: string; more?: string; attributes?: string; className?: string }
/** A list of rows that open their payments; a compact list scrolls inside its card. */
export const ranking = (label: string, selected: string, rows: RankingRow[], listClass = "compact-ranking") =>
  `<ol class="payee-ranking ${listClass}" tabindex="0" data-scroll="${label}" aria-label="${label}">${rows.map(({ id, name, amount, more = "", attributes = "", className = "" }) => `<li>
    <button type="button" class="quiet-button payee-row ${className}" data-flow="${escape(id)}" aria-pressed="${selected === id}" ${attributes}>
      <span class="payee-name">${name}</span><strong>${amount}</strong>${more}
    </button></li>`).join("")}</ol>`;

const monthLabel = new Intl.DateTimeFormat("en", { month: "short", timeZone: "UTC" });
/** A month's short name, such as "Jan", from a YYYY-MM key or a date. */
export const monthName = (key: string) => monthLabel.format(new Date(key.slice(0, 7)));
/** A month with its year, such as "Jan 2026". */
export const monthTitle = (key: string) => `${monthName(key)} ${key.slice(0, 4)}`;
const scaleLabel = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const roundStep = (max: number) => {
  const magnitude = 10 ** Math.floor(Math.log10(max / 4));
  return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(tick => tick * magnitude * 4 >= max)! * magnitude;
};
/** A step for a chart axis with four steps up to at least `max`, round in money or, with amounts hidden, as a share of `base`. */
export const scaleStep = (max: number, base?: number) => hidden && base ? roundStep(100 * max / base) * base / 100 : roundStep(max);
/** The axis labels for a step, from the top of the chart down; with amounts hidden, shares of `base` or none. */
export const scaleLabels = (step: number, base?: number) => [4, 3, 2, 1, 0].map((tick) =>
  !hidden ? scaleLabel.format(tick * step / 100) : base ? `${Math.round(100 * tick * step / base)}%` : "");
export const grid = (labels: string[]) => `<div class="trend-grid" aria-hidden="true">${labels.map((label) => `<div><span>${label}</span></div>`).join("")}</div>`;
export const legend = (groups: { name: string; color: string; marker?: "line" | "dashed" }[]) => `<div class="chart-legend">${groups.map(({ name, color, marker }) =>
  `<span><i aria-hidden="true"${marker ? ` class="legend-${marker}"` : ""} style="--series:${escape(color)}"></i>${escape(name)}</span>`).join("")}</div>`;
/** Buttons of which one is pressed; each carries `attribute` and its option as its value. */
export const segmented = (label: string, attribute: string, options: readonly (readonly [value: string, text: string])[], current: string) =>
  `<div class="segmented-control" role="group" aria-label="${escape(label)}">${options.map(([value, text]) =>
    `<button type="button" ${attribute} value="${escape(value)}" data-focus="${escape(`${label}:${value}`)}" aria-pressed="${value === current}">${text}</button>`).join("")}</div>`;

/** A hover card, which should add what the chart can't show, such as a breakdown, rather than repeat its labels. */
export interface Tip {
  title?: string;
  sub?: string;
  rows?: (readonly [label: string, value: string, color?: string])[];
  total?: readonly [label: string, value: string];
  note?: string;
}
const tipText = ({ title, sub, rows = [], total, note }: Tip) =>
  [title, sub, ...[...rows, ...total ? [total] : []].map(([label, value]) => `${label} ${value}`), note].filter(Boolean).join(" · ");
/** The attributes that show a card on hover and, unless the element has its own name, read it to screen readers. */
export const tip = (card: Tip, label = true) =>
  `data-tooltip="${escape(JSON.stringify(card))}"${label ? ` aria-label="${escape(tipText(card))}"` : ""}`;
/** A percentage without decimals, with the minus sign that amounts have. */
export const wholePercent = (value: number) => `${Math.round(value) < 0 ? "−" : ""}${Math.abs(Math.round(value))}%`;
/** A share of a total as a whole percentage, or "<1%" for a sliver. */
export const share = (value: number, total: number) => {
  const percent = total ? 100 * value / total : 0;
  return Math.abs(percent) > 0 && Math.abs(percent) < 1 ? `${percent < 0 ? "−" : ""}<1%` : wholePercent(percent);
};

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (character) => entities[character]);

export const displayedDate = (transaction: Transaction) => escape(transactionDate(transaction));

export const bookingDateNote = (transaction: Transaction) =>
  transactionDate(transaction) !== transaction.bookedOn ? `<small>Booking date ${escape(transaction.bookedOn)}</small>` : "";

export const option = (value: string, label: string, selected = false, attributes = "") =>
  `<option value="${escape(value)}"${attributes && ` ${attributes}`}${selected ? " selected" : ""}>${escape(label)}</option>`;
/** Asks before something that can't be taken back. `attribute` tells the submit listener what was confirmed. */
export const confirmDialog = (attribute: string, title: string, body: string, button: string) => `<dialog class="editor-dialog" aria-labelledby="confirm-title">
    <div class="editor-heading"><h2 id="confirm-title">${title}</h2></div>
    <form class="annotation-form" ${attribute} data-close-on-save>${body}
      <div class="dialog-actions"><button type="button" data-close-editor>Cancel</button><button type="submit" class="danger-button" data-focus="confirm">${button}</button></div></form></dialog>`;
/** What a phone shows for the selected item of a list; a wider screen shows it beside the list. */
export const detailDialog = (kind: "organize" | "source" | "agent", name: string, detail: string) => `<dialog class="flow-dialog ${kind}-dialog" aria-labelledby="${kind}-title"><div class="flow-dialog-body" data-scroll="${kind}:${escape(name)}">${detail}</div>
      <div class="dialog-actions"><button type="button" id="close-${kind}" autofocus>Close</button></div></dialog>`;
/** A page header's filter, whose ID is its label in lower case. */
export const filterSelect = (label: string, options: string) =>
  `<label><span class="visually-hidden">${label}</span><select id="${label.toLowerCase()}" aria-label="${label}">${options}</select></label>`;
export const currencySelector = (currencies: string[], currency: string) =>
  filterSelect("Currency", currencies.map((code) => option(code, code, code === currency)).join(""));

export const icon = (shapes: string, size = 20, stroke = 1.8) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes}</svg>`;
export const refreshIcon = icon('<path d="M21 12a9 9 0 1 1-9-9c2.5 0 4.9 1 6.7 2.7L21 8"/><path d="M21 3v5h-5"/>', 18);
export const copyIcon = icon('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2"/>', 18);
export const binIcon = icon('<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6"/>', 18);
export const unlinkIcon = icon('<path d="m9 15 3-3m2-2 1-1M11 6l.5-.5a5 5 0 0 1 7 7l-.5.5M13 18l-.4.5a5 5 0 0 1-7.1 0 5 5 0 0 1 0-7l.5-.5M5 5l14 14"/>', 22);
/** A button whose icon says enough; `label` is its name and its tooltip. */
export const iconButton = (label: string, shapes: string, attributes: string, style = "danger-outline-button") =>
  `<button type="button" class="icon-button ${style}" ${attributes} aria-label="${escape(label)}" title="${escape(label)}">${shapes}</button>`;
