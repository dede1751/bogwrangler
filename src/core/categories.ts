import { shift, transactionDate } from "./dates";
import { fold, newId, tidy } from "./identity";
import { derived, getOrAdd, perTransaction } from "./memo";
import { monthPeriod } from "./period";
import type { Annotation, Cadence, CategoryDefinition, Direction, Ledger, PayeeDefault, SpendingGroup, Transaction } from "./model";

export const spendingGroups = {
  essential: { name: "Essentials", color: "#347b50" },
  "non-essential": { name: "Non-essential", color: "#ad6e28" },
};

export const groupStyle = (group: string) => isSpendingGroup(group) ? spendingGroups[group] : { name: "Holiday", color: "#197e9c" };
export const isSpendingGroup = (value: unknown): value is SpendingGroup => value === "essential" || value === "non-essential";

export interface Category extends CategoryDefinition { id: string }

export const transactionDescriptionLimit = 200;

/** Reports fall back to these, so every ledger has them. */
export const permanentCategories = ["income:other", "expense:other", "expense:essential-other"];
export const isPermanentCategory = (id: string) => permanentCategories.includes(id);

export function isCategoryIcon(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 32 &&
    [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value)].length === 1;
}

/** A symbol such as ↩ is plain text in some fonts, so it asks for its emoji. */
const asEmoji = (icon: string) => /^\p{Extended_Pictographic}$/u.test(icon) && !/^\p{Emoji_Presentation}$/u.test(icon) ? `${icon}\uFE0F` : icon;

/** The categories of a direction, with the permanent ones last. */
export const categories = (ledger: Ledger, direction: Direction): Category[] => Object.entries(ledger.categories)
  .flatMap(([id, category]) => category.direction === direction ? [{ id, ...category }] : [])
  .sort((a, b) => Number(isPermanentCategory(a.id)) - Number(isPermanentCategory(b.id)));

export const allCategories = (ledger: Ledger) => [...categories(ledger, "expense"), ...categories(ledger, "income")];

export const categoryIndex = (ledger: Ledger) =>
  derived(ledger, "categories", () => new Map(allCategories(ledger).map(category => [category.id, category])));

/** Checks that a label's category exists, in the payment's direction when given, and that income happens once. */
export function annotationValidator(ledger: Ledger) {
  const byId = categoryIndex(ledger);
  return ({ category, cadence }: PayeeDefault, direction?: Direction) => {
    const kind = category ? byId.get(category)?.direction : direction;
    return isCadence(cadence) && (!category || kind !== undefined) && (!direction || kind === direction) && (kind !== "income" || cadence === "once");
  };
}

const palette = ["#4c6f91", "#735a92", "#5e7739", "#a25b3e"];

/** Adds or edits a category, returning its ID. */
export function saveCategory(ledger: Ledger, definition: Omit<CategoryDefinition, "color">, existingId?: string): [Ledger, string] {
  if (existingId && isPermanentCategory(existingId)) throw new Error("Other is a permanent category.");
  const name = tidy(definition.name);
  const { direction, spendingGroup } = definition;
  if (!isDirection(direction) || !name || name.length > 60 || !isCategoryIcon(definition.icon))
    throw new Error("Enter a category name and one emoji or symbol.");
  if (direction === "expense" && !isSpendingGroup(spendingGroup))
    throw new Error("Choose a valid spending group.");
  const available = categories(ledger, direction);
  const existing = available.find(({ id }) => id === existingId);
  if (existingId && !existing) throw new Error("Category no longer exists.");
  if (available.some((category) => category.id !== existingId && normalizeLabel(category.name) === normalizeLabel(name)))
    throw new Error("That category already exists.");
  const id = existingId ?? newId("custom", JSON.stringify([direction, normalizeLabel(name)]), ledger.categories);
  const color = existing?.color ?? palette[parseInt(id.at(-1)!, 16) % palette.length];
  const category = { direction, name, icon: asEmoji(definition.icon.trim()), color, ...(direction === "expense" ? { spendingGroup } : {}) };
  return [{ ...ledger, categories: { ...ledger.categories, [id]: category } }, id];
}

/** Labels with one category replaced by another, or by "" for none. */
export const moveCategory = (annotations: Ledger["annotations"], from: string, into: string): Ledger["annotations"] =>
  Object.fromEntries(Object.entries(annotations).map(([key, label]) => [key, label.category === from ? { ...label, category: into } : label]));

/** Deletes a category, moving its labels and defaults to another one of the same direction, or clearing them. */
export function removeCategory(ledger: Ledger, id: string, into = ""): Ledger {
  if (isPermanentCategory(id)) throw new Error("Other is a permanent category.");
  const { [id]: removed, ...rest } = ledger.categories;
  if (!removed) throw new Error("Category no longer exists.");
  const { direction } = removed;
  if (into && rest[into]?.direction !== direction) throw new Error("Choose another category of the same kind.");
  const payees = Object.fromEntries(Object.entries(ledger.payees).map(([key, payee]) =>
    [key, payee[direction]?.category === id ? { ...payee, [direction]: { ...payee[direction], category: into } } : payee]));
  return { ...ledger, categories: rest, payees, annotations: moveCategory(ledger.annotations, id, into) };
}

export const normalizeLabel = (label: string) => tidy(label.normalize("NFKC")).toLowerCase();
export const directionOf = (transaction: Transaction): Direction => transaction.amount.minor > 0 ? "income" : "expense";

const namedTransfer = /^(?:Transfer|Payment) (?:from|to) (.+)$/i;

export function paymentLabel(transaction: Transaction): string {
  const lines = transaction.description.split("\n");
  const merchant = lines.find((line) => /^PRESSO /i.test(line));
  if (merchant) return merchant.replace(/^PRESSO /i, "").trim();
  if (transaction.counterparty) return transaction.counterparty;
  // Intesa names the other side of BANCOMAT Pay and outgoing bank transfers on the second line.
  const peer = /BANCOMAT Pay$/i.test(lines[0]) ? /^(?:verso|da)\s+(.+?)\s+data:/i.exec(lines[1] ?? "")?.[1]
    : /a favore di:$/i.test(lines[0]) ? lines[1]?.trim() : undefined;
  if (peer) return peer;
  const pos = /^Pagamento (?:su |Tramite )?POS\s+(.+)/i.exec(lines[0]);
  if (pos) return pos[1].replace(/\d{2}\/\d{2}-.*$/, "").trim();
  if (/^Pagamento Tramite POS$/i.test(lines[0]) && lines[1]) return lines[1].replace(/\d{2}\/\d{2}-.*$/, "").trim();
  return (namedTransfer.exec(lines[0])?.[1] ?? lines[0]).trim() || "Unknown payee";
}

/** The people or the businesses, with their IDs. */
export const payeesOf = (ledger: Ledger, kind: "person" | "business") => Object.entries(ledger.payees).filter(([id]) => id.startsWith(`${kind}:`));
export const isPerson = (payee: string) => payee.startsWith("person:");

const businessIndexes = new WeakMap<object, [string, string][]>();
const matchText = (value: string) => ` ${fold(value).replace(/[^a-z0-9]+/g, " ").trim()} `;
// Card processors and store numbers come before the merchant's own name.
const merchantText = (label: string) => matchText(label).replace(/^ (?:sumup|sq|zettle|sp|int|www)(?= )/, "").replace(/^(?: \d+)+(?= )/, "");

function businessNames(ledger: Ledger) {
  return getOrAdd(businessIndexes, ledger.payees, () => payeesOf(ledger, "business").flatMap(([id, { name, aliases }]) =>
    [name, ...aliases].map((alias): [string, string] => [matchText(alias), id])).sort((a, b) => b[0].length - a[0].length));
}

/** A business other than `except` that has this name or other name. */
export const businessNamed = (ledger: Ledger, name: string, except = "") =>
  businessNames(ledger).find(([alias, id]) => alias === matchText(name) && id !== except)?.[1] ?? "";

/** A payment's assigned business, or the one whose name or other names start the payee text, as whole words. */
export function businessFor(ledger: Ledger, transaction: Transaction): string {
  const chosen = ledger.annotations[transaction.id]?.payee;
  if (chosen !== undefined) return isPerson(chosen) ? "" : chosen;
  if (/^(?:Google|Apple) Pay (?:top[- ]?up|deposit)\b/i.test(transaction.description)) return "";
  const text = merchantText(paymentLabel(transaction));
  return businessNames(ledger).find(([alias]) => alias.trim() && text.startsWith(alias))?.[1] ?? "";
}

/** Whether a name starts a payment's payee text, which is how a business is recognized. */
export const startsPayeeText = (transaction: Transaction, name: string) =>
  matchText(name).trim() !== "" && merchantText(paymentLabel(transaction)).startsWith(matchText(name));

/** The shop's name as a payment prints it, without the address or store number after it. */
export function printedName(transaction: Transaction): string {
  const label = paymentLabel(transaction).replace(/^(?:(?:sumup|sq|zettle|sp|int|www)[^a-z0-9]+)?(?:\d+[^a-z0-9]+)*/i, "");
  const name = label.replace(/[^\p{L}\p{N}]+(?:(?:via|viale|piazza|corso)\b|\d).*$/iu, "");
  return [name, label].find((value) => value.length >= 3 && startsPayeeText(transaction, value)) ?? merchantText(paymentLabel(transaction)).trim();
}

const nameIndexes = new WeakMap<object, Map<string, string>>();

export const personNameKey = (name: string) => fold(name.replace(/,?\s*[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/gi, "")).match(/\p{L}+/gu)?.sort().join(" ") ?? "";
export function personFor(ledger: Ledger, transaction: Transaction): string {
  const chosen = ledger.annotations[transaction.id]?.payee;
  if (chosen !== undefined) return isPerson(chosen) ? chosen : "";
  if (transaction.accountId.startsWith("paypal:") && transaction.kind === "transfer") return "";
  return personByName(ledger, transaction.counterparty ?? paymentLabel(transaction));
}

/** The person a payment is with, or otherwise its business: a person or business ID, or "". */
export const payeeFor = (ledger: Ledger, transaction: Transaction) => perTransaction(ledger, "payee", transaction,
  () => personFor(ledger, transaction) || businessFor(ledger, transaction));

/** Each name key of a person's names and aliases, mapped to that person, or to "" when several people share it. */
export function personNames(ledger: Ledger) {
  return getOrAdd(nameIndexes, ledger.payees, () => {
    const index = new Map<string, string>();
    for (const [id, person] of payeesOf(ledger, "person")) for (const alias of [person.name, ...person.aliases]) {
      const key = personNameKey(alias);
      index.set(key, index.has(key) && index.get(key) !== id ? "" : id);
    }
    return index;
  });
}

export function personByName(ledger: Ledger, value: string): string {
  const name = personNameKey(value);
  return name ? personNames(ledger).get(name) ?? "" : "";
}

/** A payment's own label, then the payee's default. */
export const resolveAnnotation = (ledger: Ledger, transaction: Transaction) =>
  perTransaction(ledger, "annotation", transaction, () => annotationFor(ledger, transaction));
function annotationFor(ledger: Ledger, transaction: Transaction): { annotation: Annotation | undefined; automatic: boolean } {
  const own = ledger.annotations[transaction.id];
  if (own?.category !== undefined) return { annotation: own, automatic: false };
  const direction = directionOf(transaction);
  const annotation = ledger.payees[payeeFor(ledger, transaction)]?.[direction]
    // A business's expense default also applies when a person takes precedence as the payee.
    ?? (direction === "expense" ? ledger.payees[businessFor(ledger, transaction)]?.expense : undefined);
  return { annotation, automatic: annotation !== undefined };
}

/** The month a payment is for unless it names one: the month paid or, paid in advance, the one whose first day is nearest. */
export const monthFor = (paid: string, cadence?: Cadence) => (cadence === "advance" ? shift(paid, 15) : paid).slice(0, 7);

/** The day reports count a payment on: the day it was paid, or in the month it is for, the first day of a yearly bill or else the nearest day. */
export function reportedOn(ledger: Ledger, transaction: Transaction): string {
  const paid = transactionDate(transaction);
  const { cadence, month = monthFor(paid, cadence) } = resolveAnnotation(ledger, transaction).annotation ?? {};
  if (paid.startsWith(month)) return paid;
  const { from, to } = monthPeriod(month);
  return cadence === "yearly" || paid < from ? from : to;
}

const defaultCategory = (transaction: Transaction) =>
  transaction.amount.minor < 0 && transaction.kind === "fee" ? "expense:fees" : `${directionOf(transaction)}:other`;
/** Unlabelled payments stay uncategorized in editors and filters, except for fees. */
export function assignedCategory(ledger: Ledger, transaction: Transaction) {
  const { annotation } = resolveAnnotation(ledger, transaction);
  const id = annotation?.category ?? (transaction.kind === "fee" ? defaultCategory(transaction) : "");
  const category = categoryIndex(ledger).get(id);
  return category?.direction === directionOf(transaction) ? category : undefined;
}

/** The category a payment reports under: its label when that has the payment's direction, otherwise its default. */
export function reportedCategory(byId: Map<string, Category>, transaction: Transaction, label: string | undefined, direction: Direction) {
  const marked = byId.get(label ?? "");
  // Investments label only contributions, which report apart from expenses.
  if (marked?.direction === direction && marked.id !== "expense:investments") return marked;
  const fallback = byId.get(defaultCategory(transaction));
  return fallback?.direction === direction ? fallback : byId.get(`${direction}:other`)!;
}
/** A named trip, the holiday flag, or the Holidays category puts an expense in the holiday spending group. */
export const hasHolidayLabel = (annotation: Annotation | undefined) =>
  Boolean(annotation?.tripId || annotation?.holiday || annotation?.category === "expense:holidays");
export const isCadence = (value: unknown): value is Cadence => ["once", "monthly", "advance", "yearly"].includes(value as string);
export const directions = ["expense", "income"] as const satisfies Direction[];
export const isDirection = (value: unknown): value is Direction => directions.includes(value as Direction);
