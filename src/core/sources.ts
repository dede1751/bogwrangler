import type { Money, SourceId } from "./model";
import { daysBetween, shift } from "./dates";
import { hash } from "./identity";
import { getOrAdd } from "./memo";

/** One file format. Each format is read by exactly one parser, which does all format-specific work. Where formats differ, earlier ones win in the merged view. */
const formats = ["revolut-pdf", "revolut-csv", "intesa-pdf", "intesa-xlsx", "ubs-csv", "ubs-card-csv", "paypal-csv", "wise-csv",
  "intesa-api", "paypal-api", "revolut-api"] as const;
export type Format = typeof formats[number];
export const isFormat = (value: unknown): value is Format => formats.some((format) => value === format);

export interface RawAccount {
  id: string; // institution:product:currency, the same whichever format reports it
  institution: SourceId;
  currency: string;
  kind: "current" | "card" | "wallet";
  identifiers: string[]; // the IBANs, account and card numbers a document prints
}
interface RawDocument {
  id: string; // SHA-256 of the file
  format: Format;
  filename: string; // what the parser names it: source, kind of statement and period
  generated: string; // ISO date the institution produced the file; a newer document's values win
  /** Per account, the anchor dates for which this document lists every completed movement. */
  coverage: { account: string; from: string; to: string }[];
  accounts: RawAccount[];
  observations: Observation[];
  balances: Record<string, number>; // end-of-day balance, keyed by account and date
}
export type DocumentHeader = Omit<RawDocument, "accounts" | "observations" | "balances">;
/** Whether a document holds what a bank connection fetched instead of a file. It has no end: each fetch adds to it. */
export const isFeed = ({ format }: { format: Format }) => format.endsWith("-api");
export interface Seen { document: string; position: string }

/**
 * What a document says about one movement, normalized: signed minor units, ISO dates, split merchant
 * and town. Parsers read every column and printed line of an entry into these fields.
 */
export interface Observation {
  entry: string; // the movement's ID, the same from every document that reports it
  position: string; // where the document lists it
  account: string;
  amount: number; // signed minor units: the total effect on the balance, fees included
  kind: "payment" | "transfer" | "exchange" | "fee" | "interest";
  dates: { started?: string; booked?: string; value?: string; completed?: string }; // date or local date-time
  type?: string; // the institution's own transaction type
  description: string; // the main line as printed
  details?: string[]; // further printed lines
  merchant?: { name: string; town?: string; country?: string; sector?: string };
  counterparty?: { name?: string; type?: "person" | "business"; account?: string; bank?: string; email?: string; address?: string };
  card?: string;
  reference?: string; // remittance text or payment reference
  ids?: Record<string, string>; // the institution's own references: transaction number, mandate, order code
  related?: string[]; // other movements' own references (PayPal funding, Wise fee rows)
  original?: Money; // amount in the currency it was charged or exchanged in
  rate?: string;
  fee?: Money; // included in amount
  balanceAfter?: number;
  category?: string; // the institution's own category
  extra?: Record<string, string>; // printed facts no other field holds
}
type Movement = Omit<Observation, "position">;
/** What all documents together say about one movement. */
export type Entry = Movement & { formats: Format[]; seen: Seen[] };

/** What an import added and what that made redundant: whole files, and of a bank connection only the movements. */
interface Import { added: string[]; replaced: RawDocument[] }

export interface Blob {
  documents: Record<string, RawDocument>;
  aliases: Record<string, string>; // an entry ID that turned out to be the same movement as an older one
  imports: Import[]; // the last ones, which can be undone
}
const undoLimit = 5;
export const emptyBlob = (): Blob => ({ documents: {}, aliases: {}, imports: [] });

/**
 * How an institution names its movements. The anchor is a date every format of the institution prints; the
 * discriminator separates movements with the same anchor and amount; equal ones are numbered in date-time order.
 */
const identities: Record<SourceId, (o: Pick<Observation, "dates" | "balanceAfter" | "ids">) => [anchor: string | undefined, discriminator: string]> = {
  // Both Revolut files print the completion date and the running balance, which tells equal payments apart. The bank
  // feed has no running balance but a reference.
  revolut: (o) => [o.dates.completed?.slice(0, 10), String(o.balanceAfter ?? o.ids?.api)],
  // Intesa's live export shows only the value date, which the quarterly statements also print. Quarterly statements
  // split by booking date, so twins valued the same day can sit in two files: the purchase time or the transfer's
  // code, which both formats print, keeps them apart.
  intesa: (o) => [o.dates.value, o.dates.started ?? o.ids?.disposition ?? o.ids?.p2p ?? o.ids?.operation ?? ""],
  ubs: (o) => [o.dates.booked, o.ids?.ubs ?? ""],
  paypal: (o) => [o.dates.started?.slice(0, 10), o.ids?.paypal ?? ""],
  wise: (o) => [o.dates.started?.slice(0, 10), o.ids?.wise ?? ""],
};

/** Gives each observation its entry ID; movements equal in every identifying field are numbered. */
export function identify(observations: Observation[], institution: SourceId) {
  const groups = new Map<string, Observation[]>();
  for (const o of observations) {
    const [anchor, discriminator] = identities[institution](o);
    if (!anchor) throw new Error(`${institution} movement at ${o.position} has no anchor date`);
    getOrAdd(groups, `${o.account}/${anchor}/${o.amount}/${discriminator}`, () => []).push(o);
  }
  for (const [key, group] of groups) {
    // Statements list a day in different orders, so twins are numbered by time when every one has a time.
    if (group.every((o) => (o.dates.started ?? "").length > 10)) group.sort((a, b) => a.dates.started!.localeCompare(b.dates.started!));
    group.forEach((o, n) => { o.entry = hash(`${key}#${n}`); });
  }
  return observations;
}

/** A blob holding one parsed document. */
export function documentBlob(document: DocumentHeader, accounts: RawAccount[], observations: Observation[],
  balances: { account: string; date: string; amount: number }[] = []): Blob {
  if (new Set(observations.map(({ entry }) => entry)).size < observations.length) throw new Error(`Two movements share an entry in ${document.filename}`);
  return {
    ...emptyBlob(), documents: { [document.id]: { ...document, accounts, observations, balances: Object.fromEntries(balances.map(({ account, date, amount }) => [`${account}|${date}`, amount])) } },
  };
}

const nested = new Set(["dates", "merchant", "counterparty", "ids", "extra"]);
const union = <T>(a: T[] = [], b: T[] = []) =>
  [...new Map([...a, ...b].map((item) => [JSON.stringify(item), item]))].sort(([x], [y]) => x.localeCompare(y)).map(([, item]) => item);

export type FieldValue = string | number | Money | string[];

function* fields(report: Movement): IterableIterator<[string, FieldValue]> {
  for (const [field, value] of Object.entries(report)) {
    if (["seen", "entry", "position", "formats"].includes(field) || value === undefined || value === "") continue;
    if (!nested.has(field)) yield [field, value as FieldValue];
    else for (const [name, item] of Object.entries(value))
      if (item !== undefined && item !== "") yield [`${field}.${name}`, item];
  }
}

/** The documents of all blobs. */
export function merge(...blobs: Blob[]): Blob {
  const result = emptyBlob();
  for (const { documents, aliases, imports } of blobs) {
    Object.assign(result.documents, documents);
    Object.assign(result.aliases, aliases);
    result.imports.push(...imports);
  }
  return result;
}

/** The days a file can miss before its end: a card payment made then may settle, and so be listed, days later. */
const settling = 7;
const name = (o: Movement) => (o.merchant?.name ?? o.counterparty?.name ?? o.description).toLowerCase().replace(/[^\p{L}\d]/gu, "").slice(0, 5);

/**
 * Pairs what a bank connection reported with the movements statements list, for banks whose two sources name them
 * differently. A pair has the same account and amount, and the same PayPal code or a date between paying and
 * settling. The same shop goes first, then the nearest day.
 */
export function matchFeed(fed: Movement[], stated: Movement[]): Map<string, string> {
  const key = (o: Movement) => `${o.account}|${o.amount}`;
  const candidates = new Map<string, Movement[]>();
  for (const s of stated) if (s.amount) getOrAdd(candidates, key(s), () => []).push(s);
  const pairs = fed.flatMap((f) => (candidates.get(key(f)) ?? []).flatMap((s) => {
    if (f.ids?.paypal && s.ids?.paypal) return f.ids.paypal === s.ids.paypal ? [{ f: f.entry, s: s.entry, other: false, days: 0 }] : [];
    const day = bookedDate(f), last = bookedDate(s), first = s.dates.started?.slice(0, 10) ?? shift(last, -settling);
    return day >= shift(first, -1) && day <= shift(last, 1)
      ? [{ f: f.entry, s: s.entry, other: name(f) !== name(s), days: Math.abs(daysBetween(day, last)) }] : [];
  })).sort((a, b) => Number(a.other) - Number(b.other) || a.days - b.days || a.f.localeCompare(b.f) || a.s.localeCompare(b.s));
  const result = new Map<string, string>(), taken = new Set<string>();
  for (const { f, s } of pairs) if (!result.has(f) && !taken.has(s)) {
    result.set(f, s);
    taken.add(s);
  }
  return result;
}

/** Whether statements list every movement of an account's day, so that one only the bank connection has is not real. */
export function listedDays({ documents }: Blob) {
  const ranges = new Map<string, { from: string; to: string }[]>();
  for (const document of Object.values(documents)) if (!isFeed(document))
    for (const { account, from, to } of document.coverage) getOrAdd(ranges, account, () => []).push({ from, to });
  for (const [account, list] of ranges) ranges.set(account, joined(list));
  return (o: Movement) => Boolean(ranges.get(o.account)?.some(({ from, to }) => bookedDate(o) >= from && bookedDate(o) <= shift(to, -settling)));
}
const onlyFed = (e: Entry) => e.formats.every((format) => isFeed({ format }));

/**
 * Whether a newer file of the same format makes one redundant, because it covers its days and lists all its movements
 * with all their details. UBS exports always start when the account opened, so each one replaces the last.
 */
function replaces(next: RawDocument, old: RawDocument) {
  if (next.format !== old.format || next.generated <= old.generated ||
    !old.coverage.every((c) => next.coverage.some((n) => n.account === c.account && n.from <= c.from && n.to >= c.to))) return false;
  const listed = new Map(next.observations.map((o) => [o.entry, new Map(fields(o))]));
  return old.observations.every((o) => [...fields(o)].every(([field]) => listed.get(o.entry)?.has(field)));
}

/**
 * Adds files to a ledger's blob. Statements outrank bank connections: a movement both report becomes one under
 * the ID it already had, and what only a connection reported on days the files list goes, unless it has edits.
 * Files that a newer one makes redundant go too.
 */
export function addStatements(blob: Blob, files: Blob[], edited: ReadonlySet<string> = new Set()): Blob {
  const merged = merge(blob, ...files), found = entries(merged);
  const known = new Set(Object.values(blob.documents).flatMap(({ observations }) => observations.map(({ entry }) => entry)));
  const aliases = { ...merged.aliases };
  const matches = matchFeed(found.filter(onlyFed), found.filter((e) => !e.formats.some((format) => isFeed({ format })))), listed = listedDays(merged);
  for (const [fed, stated] of matches) {
    const [from, to] = known.has(stated) ? [fed, stated] : [stated, fed];
    aliases[from] = to;
  }
  const unreal = new Set(found.filter((e) => onlyFed(e) && listed(e) && !matches.has(e.entry) && !edited.has(e.entry)).flatMap(({ seen }) => seen.map(({ document, position }) => `${document}|${position}`)));
  const all = Object.values(merged.documents), documents = { ...merged.documents }, replaced: RawDocument[] = [];
  for (const document of all) {
    if (isFeed(document)) {
      const [gone, kept] = [true, false].map((out) => document.observations.filter(({ position }) => unreal.has(`${document.id}|${position}`) === out));
      if (!gone.length) continue;
      documents[document.id] = { ...document, observations: kept };
      replaced.push({ ...document, observations: gone });
    } else if (all.some((next) => replaces(next, document))) {
      delete documents[document.id];
      replaced.push(document);
    }
  }
  const added = Object.keys(documents).filter((id) => !blob.documents[id]);
  return { ...merged, documents, aliases,
    imports: added.length ? [...blob.imports, { added, replaced: replaced.filter(({ id }) => blob.documents[id]) }].slice(-undoLimit) : blob.imports };
}

/** Takes the last import out again. What bank connections fetched since stays, and so do joined movements. */
export function removeLastImport(blob: Blob): Blob {
  const { added, replaced } = blob.imports.at(-1)!;
  const documents = Object.fromEntries(Object.entries(blob.documents).filter(([id]) => !added.includes(id)));
  for (const document of replaced) {
    const now = documents[document.id]?.observations ?? [], positions = new Set(now.map(({ position }) => position));
    documents[document.id] = { ...document, ...documents[document.id], observations: [...now, ...document.observations.filter(({ position }) => !positions.has(position))] };
  }
  return { ...blob, documents, imports: blob.imports.slice(0, -1) };
}

/** The day a movement affected its account balance. */
export const bookedDate = ({ dates }: Pick<Observation, "dates">) => (dates.booked ?? dates.completed ?? dates.value ?? dates.started ?? "").slice(0, 10);

/** The day you paid wherever a statement gives it, else the day the money moved. */
export const reportDate = ({ dates }: Pick<Observation, "dates">) => (dates.started ?? dates.value ?? dates.booked ?? dates.completed ?? "").slice(0, 10);

/** Least preferred first: by format, then a newer document over an older one. */
const ranked = ({ documents }: Blob) => Object.values(documents).sort((a, b) => formats.indexOf(b.format) - formats.indexOf(a.format) ||
  a.generated.localeCompare(b.generated) || a.id.localeCompare(b.id));

const cache = new WeakMap<Blob, Entry[]>();
/** The merged view of each movement: of each field the preferred document's value, under its oldest alias. */
export const entries = (blob: Blob) => getOrAdd(cache, blob, () => mergeEntries(blob));

function mergeEntries(blob: Blob): Entry[] {
  // A joined ID points at the one it joined; the IDs of a loop all resolve to its smallest.
  const resolve = (id: string) => {
    const path: string[] = [];
    while (Object.hasOwn(blob.aliases, id) && !path.includes(id)) {
      path.push(id);
      id = blob.aliases[id];
    }
    return path.includes(id) ? path.slice(path.indexOf(id)).sort()[0] : id;
  };
  const groups = new Map<string, { document: RawDocument; o: Observation }[]>();
  for (const document of ranked(blob)) for (const o of document.observations) getOrAdd(groups, resolve(o.entry), () => []).push({ document, o });
  return [...groups].map(([entry, group]) => {
    const related = union(group.flatMap(({ o }) => o.related ?? []));
    const result: Record<string, any> = { formats: [...new Set(group.map(({ document }) => document.format))].sort(),
      seen: group.map(({ document, o }) => ({ document: document.id, position: o.position })).reverse() };
    for (const { o: { position: _, ...report } } of group) for (const [field, value] of Object.entries(report)) {
      if (value === undefined || value === "") continue;
      if (!nested.has(field)) result[field] = value;
      else for (const [name, item] of Object.entries(value)) {
        // A date with a time stays when a preferred document prints only the day.
        if (item === undefined || item === "" || field === "dates" && result.dates?.[name]?.startsWith(item)) continue;
        (result[field] ??= {})[name] = item;
      }
    }
    return { ...result, entry, ...(related.length ? { related } : {}) } as Entry;
  }).sort((a, b) => reportDate(b).localeCompare(reportDate(a)) || a.entry.localeCompare(b.entry));
}

/** Every account the documents name by ID, with the numbers any of them prints. */
export function accounts({ documents }: Blob) {
  const result = new Map<string, RawAccount>();
  for (const account of Object.values(documents).flatMap(({ accounts }) => accounts).sort((a, b) => a.id.localeCompare(b.id)))
    result.set(account.id, { ...account, identifiers: union(result.get(account.id)?.identifiers, account.identifiers) });
  return result;
}

/**
 * End-of-day balances, keyed by account and date. One worked out from a bank connection (`fed`) gives way where a file
 * covers its day.
 */
export function balances(blob: Blob) {
  const result = new Map<string, { amount: number; fed: boolean }>(), documents = ranked(blob);
  for (const document of documents) for (const [key, amount] of Object.entries(document.balances)) {
    const [account, day] = key.split("|"), fed = isFeed(document);
    if (!fed || !documents.some((d) => !isFeed(d) && d.coverage.some((c) => c.account === account && c.from <= day && day <= c.to))) result.set(key, { amount, fed });
  }
  return result;
}

/** Fields gained or changed on movements the ledger already knew. */
export function changes(before: Blob, after: Blob) {
  const old = new Map(entries(before).map((e) => [e.entry, new Map(fields(e))]));
  const enriched: { entry: Entry; fields: string[] }[] = [], changed: { entry: Entry; field: string; from: FieldValue; to: FieldValue }[] = [];
  for (const entry of entries(after)) {
    const was = old.get(entry.entry);
    if (!was) continue;
    const gained: string[] = [];
    for (const [field, to] of fields(entry)) {
      const from = was.get(field);
      if (from === to || typeof to === "object" && JSON.stringify(from) === JSON.stringify(to)) continue;
      if (from === undefined || field.startsWith("dates.") && String(to).startsWith(String(from))) gained.push(field);
      else changed.push({ entry, field, from, to });
    }
    if (gained.length) enriched.push({ entry, fields: gained });
  }
  return { enriched, changed };
}

// The same movement in two documents of one format is expected only where their periods overlap.
const overlapping = (a: RawDocument, b: RawDocument, account: string) => a.coverage.some((x) => x.account === account &&
  b.coverage.some((y) => y.account === account && x.from <= y.to && y.from <= x.to));

/** Movements that two documents of one format list though their periods do not overlap: likely twins given one ID. */
export function collisions(blob: Blob) {
  const { documents } = blob;
  return entries(blob).flatMap((e) => {
    const twin = e.seen.find((a, i) => e.seen.slice(i + 1).some((b) => a.document !== b.document && documents[a.document].format === documents[b.document].format &&
      !overlapping(documents[a.document], documents[b.document], e.account)));
    return twin ? [{ ...e, formats: [documents[twin.document].format] }] : [];
  });
}

/** Date ranges joined where they touch. */
export function joined(ranges: { from: string; to: string }[]) {
  const result: { from: string; to: string }[] = [];
  for (const r of [...ranges].sort((a, b) => a.from.localeCompare(b.from))) {
    const last = result.at(-1);
    if (last && shift(last.to, 1) >= r.from) last.to = r.to > last.to ? r.to : last.to;
    else result.push({ ...r });
  }
  return result;
}

/**
 * Movements that one format lists and another omits, on days both formats cover completely. The edges of the shared
 * range are skipped, since a movement can carry a date a few days before the statement that lists it.
 */
export function coverageGaps(blob: Blob) {
  const edge = 10;
  const covered = new Map<string, Map<Format, { from: string; to: string }[]>>();
  // What a bank connection lacks says nothing, since files outrank it.
  for (const { format, coverage } of Object.values(blob.documents)) if (!isFeed({ format })) for (const range of coverage)
    getOrAdd(getOrAdd(covered, range.account, () => new Map()), format, () => []).push(range);
  const all = entries(blob), named = accounts(blob);
  const listed = listedDays(blob), gaps = new Set(all.filter((e) => onlyFed(e) && listed(e)));
  for (const [account, formats] of covered) for (const [a, rangesA] of formats) for (const [b, rangesB] of formats) {
    if (a >= b) continue;
    for (const ra of joined(rangesA)) for (const rb of joined(rangesB)) {
      const from = shift(ra.from > rb.from ? ra.from : rb.from, edge), to = shift(ra.to < rb.to ? ra.to : rb.to, -edge);
      for (const entry of all) {
        if (entry.account !== account) continue;
        const anchor = identities[named.get(account)!.institution](entry)[0];
        if (anchor && anchor >= from && anchor <= to && entry.formats.includes(a) !== entry.formats.includes(b)) gaps.add(entry);
      }
    }
  }
  return [...gaps];
}

/** Checks that the movements between consecutive balances in files add up to the change, per account. */
export function reconcile(blob: Blob) {
  const problems: { account: string; from: string; to: string; difference: number }[] = [];
  const all = entries(blob), printed = balances(blob);
  const checkpoints = new Map<string, { date: string; amount: number }[]>();
  for (const [key, { amount, fed }] of printed) {
    if (fed) continue;
    const [account, date] = key.split("|");
    getOrAdd(checkpoints, account, () => []).push({ date, amount });
  }
  for (const [account, points] of checkpoints) {
    points.sort((a, b) => a.date.localeCompare(b.date));
    for (let i = 1; i < points.length; i++) {
      const moved = all.filter((e) => e.account === account && bookedDate(e) > points[i - 1].date && bookedDate(e) <= points[i].date).reduce((sum, e) => sum + e.amount, 0);
      const difference = points[i - 1].amount + moved - points[i].amount;
      if (difference) problems.push({ account, from: points[i - 1].date, to: points[i].date, difference });
    }
  }
  return { checkpoints: printed.size, problems };
}
