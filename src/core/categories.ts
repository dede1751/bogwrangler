import { shift, transactionDate } from "./dates";
import { fold, hash, tidy } from "./identity";
import { derived, getOrAdd, perTransaction } from "./memo";
import { monthPeriod } from "./period";
import type { Annotation, Annotations, CategoryDefinition, Direction, Ledger, SpendingGroup, Transaction, TransactionAnnotation } from "./model";

const expenses = [
  ["rent", "Rent", "🏠", "#7561a1"],
  ["groceries", "Groceries / supermarket", "🛒", "#43794a"],
  ["gifts", "Gifts", "🎁", "#a45070"],
  ["transport", "Transport", "🚆", "#386c9b"],
  ["fuel", "Fuel", "⛽", "#4d5fa0"],
  ["phone", "Phone", "📱", "#397b81"],
  ["subscriptions", "Other subscriptions", "🔁", "#6756a1"],
  ["parties", "Going out / parties", "🎉", "#a14b76"],
  ["eating-out", "Eating out", "🍴", "#a85a28"],
  ["investments", "Investments", "📈", "#347668"],
  ["holidays", "Holidays", "🧳", "#368297"],
  ["sports", "Sports", "⚽", "#628235"],
  ["insurance", "Insurance", "🛡️", "#5b6b86"],
  ["medical", "Medical", "🩺", "#a74d53"],
  ["shopping", "Shopping", "🛍️", "#986137"],
  ["fees", "Bank fees", "🏦", "#746951"],
  ["cash", "Cash withdrawals", "💵", "#75764c"],
  ["essential-other", "Other essentials", "•", "#697681"],
  ["other", "Other", "•", "#697681"],
] as const;

const essentials = new Set(["rent", "groceries", "transport", "fuel", "phone", "insurance", "medical", "fees", "essential-other"]);
export const spendingGroups = {
  essential: { name: "Essentials", color: "#347b50" },
  "non-essential": { name: "Non-essential", color: "#ad6e28" },
};

export const groupStyle = (group: string) => isSpendingGroup(group) ? spendingGroups[group] : { name: "Holiday", color: "#197e9c" };
export const isSpendingGroup = (value: unknown): value is SpendingGroup => value === "essential" || value === "non-essential";

const income = [
  ["salary", "Salary", "💼", "#33724c"],
  ["personal-refunds", "Personal refunds", "↩", "#537695"],
  ["commercial-refund", "Commercial refund", "🧾", "#457d77"],
  ["other", "Other", "•", "#697681"],
] as const;

export interface Category extends CategoryDefinition {
  id: string;
  icon: string;
  color: string;
}

export const emptyAnnotations = (): Annotations => ({ categories: {}, transactions: {}, rules: {} });
export const transactionDescriptionLimit = 200;

export const isPermanentCategory = (id: string) =>
  id === "income:other" || id === "expense:other" || id === "expense:essential-other";

/** A copy of the annotations to edit, with labels of deleted categories cleared. */
export function mergeAnnotations(current?: Annotations, move?: { from: string; into: string }): Annotations {
  const annotations: Annotations = {
    categories: { ...current?.categories }, transactions: { ...current?.transactions }, rules: { ...current?.rules },
  };
  for (const record of [annotations.transactions, annotations.rules])
    for (const [key, annotation] of Object.entries(record))
      if (move && annotation.category === move.from) record[key] = { ...annotation, category: move.into };
      else if (!isPermanentCategory(annotation.category) && annotations.categories[annotation.category]?.deleted)
        record[key] = { ...annotation, category: "" };
  return annotations;
}

export function defaultCategories(direction: Direction): Category[] {
  return (direction === "income" ? income : expenses).map(([key, name, icon, color]) => ({
    id: `${direction}:${key}`, direction, name, icon, color,
    spendingGroup: direction === "expense" ? essentials.has(key) ? "essential" : "non-essential" : undefined,
  }));
}

export function isCategoryId(id: string, direction: Direction) {
  return /^custom:[a-f0-9]{1,16}$/.test(id) || defaultCategories(direction).some((category) => category.id === id);
}

export function isCategoryIcon(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 32 &&
    [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value)].length === 1;
}

/** A symbol such as ↩ is plain text in some fonts, so it asks for its emoji. */
const asEmoji = (icon: string) => /^\p{Extended_Pictographic}$/u.test(icon) && !/^\p{Emoji_Presentation}$/u.test(icon) ? `${icon}\uFE0F` : icon;

export function categories(ledger: Ledger, direction: Direction): Category[] {
  const definitions = ledger.annotations?.categories ?? {};
  const palette = ["#4c6f91", "#735a92", "#5e7739", "#a25b3e"];
  const defaults = defaultCategories(direction).map((category) => {
    if (isPermanentCategory(category.id)) return category;
    const edit = definitions[category.id];
    return {
      ...category,
      name: edit?.name ?? category.name,
      icon: asEmoji(edit?.icon ?? category.icon),
      spendingGroup: edit?.spendingGroup ?? category.spendingGroup,
    };
  });
  const added = Object.entries(definitions)
    .filter(([id, category]) => id.startsWith("custom:") && category.direction === direction)
    .map<Category>(([id, category]) => ({
      id, direction, name: category.name, icon: asEmoji(category.icon ?? "◆"),
      spendingGroup: direction === "expense" ? category.spendingGroup ?? "non-essential" : undefined,
      color: palette[parseInt(id.at(-1)!, 16) % palette.length],
    }));
  return [...defaults, ...added]
    .filter((category) => isPermanentCategory(category.id) || !definitions[category.id]?.deleted)
    .sort((a, b) => Number(isPermanentCategory(a.id)) - Number(isPermanentCategory(b.id)));
}

export const allCategories = (ledger: Ledger) => [...categories(ledger, "expense"), ...categories(ledger, "income")];

export const categoryIndex = (ledger: Ledger) =>
  derived(ledger, "categories", () => new Map(allCategories(ledger).map(category => [category.id, category])));

/** Checks that a label's category exists, in the payment's direction when given, and that income happens once. */
export function annotationValidator(ledger: Ledger) {
  const byId = categoryIndex(ledger);
  return ({ category, cadence }: { category: string; cadence: unknown }, direction?: Direction) => {
    const kind = category ? byId.get(category)?.direction : direction;
    return isCadence(cadence) && (!category || kind !== undefined) && (!direction || kind === direction) && (kind !== "income" || cadence === "once");
  };
}

export function saveCategory(ledger: Ledger, definition: CategoryDefinition, existingId?: string): Ledger {
  if (existingId && isPermanentCategory(existingId)) throw new Error("Other is a permanent category.");
  const name = tidy(definition.name);
  const icon = definition.icon?.trim() ?? "";
  const { direction, spendingGroup } = definition;
  if (!isDirection(direction) || !name || name.length > 60 || !isCategoryIcon(icon))
    throw new Error("Enter a category name and one emoji or symbol.");
  if (direction === "expense" && !isSpendingGroup(spendingGroup))
    throw new Error("Choose a valid spending group.");
  const available = categories(ledger, direction);
  if (existingId && !available.some((category) => category.id === existingId))
    throw new Error("Category no longer exists.");
  if (available.some((category) => category.id !== existingId && normalizeLabel(category.name) === normalizeLabel(name)))
    throw new Error("That category already exists.");
  const annotations = mergeAnnotations(ledger.annotations);
  let id = existingId ?? categoryId(direction, name);
  if (!existingId && annotations.categories[id]) id = categoryId(direction, crypto.randomUUID());
  annotations.categories[id] = {
    name, icon, direction,
    ...(direction === "expense" ? { spendingGroup } : {}),
  };
  return { ...ledger, annotations };
}

/** Move labels and defaults to a compatible category, or clear them on deletion. */
export function removeCategory(ledger: Ledger, id: string, into = ""): Ledger {
  if (isPermanentCategory(id)) throw new Error("Other is a permanent category.");
  const category = categoryIndex(ledger).get(id);
  if (!category) throw new Error("Category no longer exists.");
  const { name, direction, icon, spendingGroup } = category;
  if (into && (into === id || categoryIndex(ledger).get(into)?.direction !== direction))
    throw new Error("Choose another category of the same kind.");
  const annotations = mergeAnnotations(ledger.annotations, { from: id, into });
  annotations.categories[id] = { name, direction, icon, spendingGroup, deleted: true };
  return { ...ledger, annotations };
}

export function categoryId(direction: Direction, name: string) {
  return `custom:${hash(JSON.stringify([direction, normalizeLabel(name)]))}`;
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

export function ruleKey(transaction: Transaction): string | undefined {
  const label = normalizeLabel(paymentLabel(transaction));
  if (label.length < 3 || (!transaction.counterparty && transaction.kind !== "payment" && !namedTransfer.test(transaction.description.split("\n")[0])) ||
    /^(payment|card payment|bank transfer|transfer|bonifico|pagamento|cash withdrawal|unknown|revolut user|bank account|personal account)(?:$|[ :\d-])/i.test(label))
    return;
  return hash(JSON.stringify([directionOf(transaction), transaction.kind, label]));
}

const businessIndexes = new WeakMap<object, [string, string][]>();
const matchText = (value: string) => ` ${fold(value).replace(/[^a-z0-9]+/g, " ").trim()} `;
// Card processors and store numbers come before the merchant's own name.
const merchantText = (label: string) => matchText(label).replace(/^ (?:sumup|sq|zettle|sp|int|www)(?= )/, "").replace(/^(?: \d+)+(?= )/, "");

function businessNames(ledger: Ledger) {
  const businesses = ledger.connections?.businesses ?? {};
  return getOrAdd(businessIndexes, businesses, () => Object.entries(businesses).flatMap(([id, { name, aliases }]) =>
    [name, ...aliases].map((alias): [string, string] => [matchText(alias), id])).sort((a, b) => b[0].length - a[0].length));
}

/** A business other than `except` that has this name or other name. */
export const businessNamed = (ledger: Ledger, name: string, except = "") =>
  businessNames(ledger).find(([alias, id]) => alias === matchText(name) && id !== except)?.[1] ?? "";

/** A payment's assigned business, or the one whose name or other names start the payee text, as whole words. */
export function businessFor(ledger: Ledger, transaction: Transaction): string {
  const explicit = ledger.connections?.transactions[transaction.id]?.businessId;
  if (explicit !== undefined) return explicit;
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
  const explicit = ledger.connections?.transactions[transaction.id]?.personId;
  if (explicit !== undefined) return explicit;
  if (transaction.accountId.startsWith("paypal:") && transaction.kind === "transfer") return "";
  return personByName(ledger, transaction.counterparty ?? paymentLabel(transaction));
}

/** The person a payment is with, or otherwise its business: a person or business ID, or "". */
export const payeeFor = (ledger: Ledger, transaction: Transaction) => perTransaction(ledger, "payee", transaction,
  () => personFor(ledger, transaction) || businessFor(ledger, transaction));

/** Each name key of a person's names and aliases, mapped to that person, or to "" when several people share it. */
export function personNames(ledger: Ledger) {
  const people = ledger.connections?.people ?? {};
  return getOrAdd(nameIndexes, people, () => {
    const index = new Map<string, string>();
    for (const [id, person] of Object.entries(people)) for (const alias of [person.name, ...person.aliases]) {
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

export const payeeDirections = ["expense", "income"] as const;

export const payeeDefaultKey = (payee: string, direction: Direction) => hash(JSON.stringify(["payee", payee, direction]));

export const payeeDefault = (ledger: Ledger, payee: string, direction: Direction): Annotation | undefined =>
  ledger.annotations?.rules[payeeDefaultKey(payee, direction)];

/** A payment's own label, then a statement-name default, then the payee's default. */
export const resolveAnnotation = (ledger: Ledger, transaction: Transaction) =>
  perTransaction(ledger, "annotation", transaction, () => annotationFor(ledger, transaction));
function annotationFor(ledger: Ledger, transaction: Transaction): { annotation: TransactionAnnotation | undefined; automatic: boolean } {
  const exact = ledger.annotations?.transactions[transaction.id];
  if (exact) return { annotation: exact, automatic: false };
  const rule = ruleKey(transaction);
  const statement = rule ? ledger.annotations?.rules[rule] : undefined;
  if (statement) return { annotation: statement, automatic: true };
  const direction = directionOf(transaction);
  const payee = payeeFor(ledger, transaction);
  const annotation = (payee ? payeeDefault(ledger, payee, direction) : undefined)
    // A business's expense default also applies when a person takes precedence as the payee.
    ?? (direction === "expense" && payee.startsWith("person:") ? payeeDefault(ledger, businessFor(ledger, transaction), direction) : undefined);
  return { annotation, automatic: annotation !== undefined };
}

/** The month a payment is for unless it names one: the month paid or, paid in advance, the one whose first day is nearest. */
export const monthFor = (paid: string, cadence?: Annotation["cadence"]) => (cadence === "advance" ? shift(paid, 15) : paid).slice(0, 7);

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
export const hasHolidayLabel = (annotation: TransactionAnnotation | undefined) =>
  Boolean(annotation?.tripId || annotation?.holiday || annotation?.category === "expense:holidays");
export const isCadence = (value: unknown): value is Annotation["cadence"] => ["once", "monthly", "advance", "yearly"].includes(value as string);
export const isDirection = (value: unknown): value is Direction => value === "income" || value === "expense";
