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
  identifiers: string[]; // IBANs, account and card numbers seen on any document
}
export interface RawDocument {
  id: string; // SHA-256 of the file
  format: Format;
  filename: string; // what the parser names it: source, kind of statement and period
  generated: string; // ISO date the institution produced the file; a newer document's values win
  /** Per account, the anchor dates for which this document lists every completed movement. */
  coverage: { account: string; from: string; to: string }[];
}
/** Whether a document holds what a bank connection fetched instead of a file. It has no end: each fetch adds to it. */
export const isFeed = ({ format }: { format: Format }) => format.endsWith("-api");
export interface Seen { document: string; position: string }

/**
 * What documents of one format say about one movement, normalized: signed minor units, ISO dates, split merchant
 * and town. Parsers read every column and printed line of an entry into these fields, so documents are not kept.
 */
export interface Observation {
  entry: string; // the movement's ID, the same from every format that reports it
  format: Format;
  fieldSources?: Record<string, string>; // fields carried forward from a document older than the most recent one
  seen: Seen[]; // the documents and positions that reported it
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
export type Parsed = Omit<Observation, "format" | "fieldSources">;
export type Entry = Parsed & { formats: Format[] };

export interface Blob {
  version: 1;
  accounts: Record<string, RawAccount>;
  documents: Record<string, RawDocument>;
  observations: Record<string, Observation>; // keyed by entry and format
  balances: Record<string, { amount: number; documents: string[] }>; // end-of-day balance, keyed by account and date
  aliases: Record<string, string>; // an entry ID that turned out to be the same movement as an older one
}
export const emptyBlob = (): Blob => ({ version: 1, accounts: {}, documents: {}, observations: {}, balances: {}, aliases: {} });

/**
 * How an institution names its movements. The anchor is a date every format of the institution prints; the
 * discriminator separates movements with the same anchor and amount; equal ones are numbered in date-time order.
 */
const identities: Record<SourceId, (o: Pick<Parsed, "dates" | "balanceAfter" | "ids">) => [anchor: string | undefined, discriminator: string]> = {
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
export function identify<T extends Parsed>(observations: T[], institution: SourceId): T[] {
  const groups = new Map<string, T[]>();
  for (const o of observations) {
    const [anchor, discriminator] = identities[institution](o);
    if (!anchor) throw new Error(`${institution} movement at ${o.seen[0].position} has no anchor date`);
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
export function documentBlob(document: RawDocument, accounts: RawAccount[], observations: Parsed[],
  balances: { account: string; date: string; amount: number }[] = []): Blob {
  const blob = emptyBlob();
  blob.documents[document.id] = document;
  for (const account of accounts) blob.accounts[account.id] = account;
  for (const o of observations) {
    const key = `${o.entry}|${document.format}`;
    if (blob.observations[key]) throw new Error(`Two movements share entry ${o.entry} in ${document.filename}`);
    blob.observations[key] = { ...o, format: document.format };
  }
  for (const b of balances) blob.balances[`${b.account}|${b.date}`] = { amount: b.amount, documents: [document.id] };
  return blob;
}

const nested = new Set(["dates", "merchant", "counterparty", "ids", "extra"]);
const union = <T>(a: T[] = [], b: T[] = []) =>
  [...new Map([...a, ...b].map((item) => [JSON.stringify(item), item])).entries()].sort(([x], [y]) => x.localeCompare(y)).map(([, item]) => item);

export type FieldValue = string | number | Money | string[];

function* fields(report: Parsed): IterableIterator<[string, FieldValue]> {
  for (const [field, value] of Object.entries(report)) {
    if (["seen", "entry", "format", "formats", "fieldSources"].includes(field) || value === undefined || value === "") continue;
    if (!nested.has(field)) yield [field, value as FieldValue];
    else for (const [name, item] of Object.entries(value))
      if (item !== undefined && item !== "") yield [`${field}.${name}`, item];
  }
}

function assignFields(header: Record<string, unknown>, values: Iterable<[string, unknown]>) {
  const result = { ...header };
  for (const [field, value] of values) {
    const dot = field.indexOf(".");
    if (dot < 0) result[field] = value;
    else result[field.slice(0, dot)] = { ...(result[field.slice(0, dot)] as object | undefined), [field.slice(dot + 1)]: value };
  }
  return result;
}

/** A field's document travels with it, so a missing field in a newer export does not make an older value win. */
export function merge(...blobs: Blob[]): Blob {
  const result = emptyBlob();
  for (const { accounts, documents, aliases } of blobs) {
    for (const account of Object.values(accounts)) {
      const existing = result.accounts[account.id];
      result.accounts[account.id] = { ...existing ?? account, identifiers: union(existing?.identifiers, account.identifiers) };
    }
    Object.assign(result.documents, documents);
    Object.assign(result.aliases, aliases);
  }
  const age = (id: string) => `${result.documents[id].generated}|${id}`;
  const latest = (ids: string[]) => ids.reduce((a, b) => age(a) >= age(b) ? a : b);
  const reports = new Map<string, Observation[]>();
  for (const blob of blobs) {
    for (const [key, o] of Object.entries(blob.observations)) getOrAdd(reports, key, () => []).push(o);
    for (const [key, balance] of Object.entries(blob.balances)) {
      const existing = result.balances[key];
      const newer = !existing || age(latest(balance.documents)) > age(latest(existing.documents));
      result.balances[key] = { amount: newer ? balance.amount : existing.amount, documents: union(existing?.documents, balance.documents) };
    }
  }
  for (const [key, group] of reports) {
    const [{ entry, format }] = group;
    const seen = union(group.flatMap((o) => o.seen));
    const newest = latest(seen.map(({ document }) => document));
    const values = new Map<string, { origin: string; value: unknown }>();
    const related = union(group.flatMap((o) => o.related ?? []));
    for (const o of group) {
      const fallback = latest(o.seen.map(({ document }) => document));
      for (const [field, value] of fields(o)) {
        if (field === "related") continue;
        const origin = o.fieldSources?.[field] ?? fallback;
        const prior = values.get(field);
        if (!prior || age(origin) > age(prior.origin) ||
          (origin === prior.origin && JSON.stringify(value) > JSON.stringify(prior.value))) values.set(field, { origin, value });
      }
    }
    const fieldSources = Object.fromEntries([...values].filter(([, { origin }]) => origin !== newest).map(([field, { origin }]) => [field, origin]));
    result.observations[key] = assignFields({
      entry, format, seen, ...(related.length ? { related } : {}), ...(Object.keys(fieldSources).length ? { fieldSources } : {}),
    }, [...values].map(([field, { value }]) => [field, value])) as unknown as Observation;
  }
  return result;
}

/** The days a file can miss before its end: a card payment made then may settle, and so be listed, days later. */
const settling = 7;
const name = (o: Parsed) => (o.merchant?.name ?? o.counterparty?.name ?? o.description).toLowerCase().replace(/[^\p{L}\d]/gu, "").slice(0, 5);

/**
 * Pairs what a bank connection reported with the movements statements list, for banks whose two sources name them
 * differently. A pair has the same account and amount, and the same PayPal code or a date between paying and
 * settling. The same shop goes first, then the nearest day.
 */
export function matchFeed(fed: Parsed[], stated: Parsed[]): Map<string, string> {
  if (!fed.length) return new Map();
  const key = (o: Parsed) => `${o.account}|${o.amount}`;
  const candidates = new Map<string, Parsed[]>();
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
  return (o: Parsed) => Boolean(ranges.get(o.account)?.some(({ from, to }) => bookedDate(o) >= from && bookedDate(o) <= shift(to, -settling)));
}
const onlyFed = (e: Entry) => e.formats.every((format) => isFeed({ format }));

/** Movements only a bank connection reported, on days the statements list completely. */
export function unlisted(blob: Blob, all = entries(blob)): Entry[] {
  const listed = listedDays(blob);
  return all.filter((e) => onlyFed(e) && listed(e));
}

/**
 * Drops files that a newer one of the same format makes redundant, because it covers their days and lists all their
 * movements. UBS exports always start when the account opened, so each one replaces the last.
 */
function dropSuperseded(blob: Blob): Blob {
  const listed = new Map<string, Set<string>>(), needed = new Set<string>();
  for (const [key, { seen, fieldSources }] of Object.entries(blob.observations)) {
    for (const { document } of seen) getOrAdd(listed, document, () => new Set()).add(key);
    // A detail that only the older file has keeps that file.
    for (const id of Object.values(fieldSources ?? {})) needed.add(id);
  }
  const all = Object.values(blob.documents);
  const replaces = (next: RawDocument, old: RawDocument) => next.format === old.format && next.generated > old.generated &&
    old.coverage.every((c) => next.coverage.some((n) => n.account === c.account && n.from <= c.from && n.to >= c.to)) &&
    [...listed.get(old.id) ?? []].every((key) => listed.get(next.id)?.has(key));
  const dropped = new Set(all.filter((old) => !isFeed(old) && !needed.has(old.id) && all.some((next) => replaces(next, old))).map(({ id }) => id));
  if (!dropped.size) return blob;
  // merge creates fresh observations and balances, so pruning them leaves the inputs intact.
  for (const id of dropped) delete blob.documents[id];
  for (const o of Object.values(blob.observations)) o.seen = o.seen.filter(({ document }) => !dropped.has(document));
  for (const [key, balance] of Object.entries(blob.balances)) {
    balance.documents = balance.documents.filter(id => !dropped.has(id));
    if (!balance.documents.length) delete blob.balances[key];
  }
  return blob;
}

/**
 * Merges files into a ledger's blob. Statements outrank bank connections: a movement both report becomes one under
 * the ID it already had, and what only a connection reported on days the files list is dropped, unless it has edits.
 * Files that a newer one makes redundant go too.
 */
export function addStatements(blob: Blob, files: Blob[], edited: ReadonlySet<string> = new Set()): Blob {
  const merged = merge(blob, ...files);
  if (!Object.values(merged.documents).some(isFeed)) return dropSuperseded(merged);
  const all = entries(merged), known = new Set(Object.values(blob.observations).map(({ entry }) => entry));
  for (const [fed, stated] of matchFeed(all.filter(onlyFed), all.filter((e) => !e.formats.some((format) => isFeed({ format }))))) {
    const [from, to] = known.has(stated) ? [fed, stated] : [stated, fed];
    merged.aliases[from] = to;
  }
  const dropped = new Set(unlisted(merged).map(({ entry }) => entry).filter((entry) => !edited.has(entry)));
  for (const [key, { entry }] of Object.entries(merged.observations)) if (dropped.has(entry)) delete merged.observations[key];
  // A balance worked out from a connection gives way where a file covers its day.
  for (const [key, { documents }] of Object.entries(merged.balances)) {
    const [account, day] = key.split("|");
    if (documents.every((id) => isFeed(merged.documents[id])) &&
      Object.values(merged.documents).some((d) => !isFeed(d) && d.coverage.some((c) => c.account === account && c.from <= day && day <= c.to))) delete merged.balances[key];
  }
  return dropSuperseded(merged);
}

/** An earlier blob with everything the bank feeds hold now, so undoing an import keeps what was fetched since. */
export function withFeeds(earlier: Blob, current: Blob): Blob {
  const documents = Object.fromEntries(Object.entries(current.documents).filter(([, document]) => isFeed(document)));
  const fed = <T>(records: Record<string, T>, keep: (value: T) => boolean) => Object.fromEntries(Object.entries(records).filter(([, value]) => keep(value)));
  const accounts = new Set(Object.values(documents).flatMap(({ coverage }) => coverage.map(({ account }) => account)));
  return {
    ...earlier,
    accounts: { ...earlier.accounts, ...fed(current.accounts, ({ id }) => accounts.has(id)) },
    documents: { ...earlier.documents, ...documents },
    observations: { ...earlier.observations, ...fed(current.observations, isFeed) },
    balances: { ...earlier.balances, ...fed(current.balances, (balance) => balance.documents.every((id) => id in documents)) },
  };
}

/** The day a movement affected its account balance. */
export const bookedDate = ({ dates }: Pick<Parsed, "dates">) => (dates.booked ?? dates.completed ?? dates.value ?? dates.started ?? "").slice(0, 10);

/** The day you paid wherever a statement gives it, else the day the money moved. */
export const reportDate = ({ dates }: Pick<Parsed, "dates">) => (dates.started ?? dates.value ?? dates.booked ?? dates.completed ?? "").slice(0, 10);

/** The merged view of each movement: every format's fields, the preferred format's first, under its oldest alias. */
export function entries(blob: Blob): Entry[] {
  // A joined ID points at the one it joined; the IDs of a loop all resolve to its smallest.
  const resolve = (id: string) => {
    const path: string[] = [];
    while (Object.hasOwn(blob.aliases, id) && !path.includes(id)) {
      path.push(id);
      id = blob.aliases[id];
    }
    return path.includes(id) ? path.slice(path.indexOf(id)).sort()[0] : id;
  };
  const groups = new Map<string, Observation[]>();
  for (const o of Object.values(blob.observations)) getOrAdd(groups, resolve(o.entry), () => []).push(o);
  return [...groups].map(([entry, group]) => {
    group.sort((a, b) => formats.indexOf(b.format) - formats.indexOf(a.format));
    const values = new Map<string, unknown>();
    for (const report of group) for (const [field, value] of fields(report)) {
      if (field === "related") continue;
      const prior = values.get(field);
      if (field.startsWith("dates.") && typeof prior === "string" && typeof value === "string" && prior.startsWith(value)) continue;
      values.set(field, value);
    }
    const related = union(group.flatMap((o) => o.related ?? []));
    return assignFields({
      entry, formats: union(group.map((o) => o.format)), seen: union(group.flatMap((o) => o.seen)), ...(related.length ? { related } : {}),
    }, values) as unknown as Entry;
  }).sort((a, b) => reportDate(b).localeCompare(reportDate(a)) || a.entry.localeCompare(b.entry));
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

/** Observations two documents of one format both reported though their periods do not overlap: likely twins given one ID. */
export function collisions(blob: Blob) {
  return Object.values(blob.observations).filter((o) => o.seen.some((a, i) => o.seen.slice(i + 1).some((b) =>
    a.document !== b.document && !overlapping(blob.documents[a.document], blob.documents[b.document], o.account))));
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
export function coverageGaps(blob: Blob, edge = 10) {
  const covered = new Map<string, Map<Format, { from: string; to: string }[]>>();
  // What a bank connection lacks says nothing, since files outrank it.
  for (const { format, coverage } of Object.values(blob.documents)) if (!isFeed({ format })) for (const range of coverage)
    getOrAdd(getOrAdd(covered, range.account, () => new Map()), format, () => []).push(range);
  const all = entries(blob);
  const gaps = new Set(unlisted(blob, all));
  for (const [account, formats] of covered) for (const [a, rangesA] of formats) for (const [b, rangesB] of formats) {
    if (a >= b) continue;
    for (const ra of joined(rangesA)) for (const rb of joined(rangesB)) {
      const from = shift(ra.from > rb.from ? ra.from : rb.from, edge), to = shift(ra.to < rb.to ? ra.to : rb.to, -edge);
      for (const entry of all) {
        if (entry.account !== account) continue;
        const anchor = identities[blob.accounts[account].institution](entry)[0];
        if (anchor && anchor >= from && anchor <= to && entry.formats.includes(a) !== entry.formats.includes(b)) gaps.add(entry);
      }
    }
  }
  return [...gaps];
}

/** Checks that the movements between consecutive balances in files add up to the change, per account. */
export function reconcile(blob: Blob) {
  const problems: { account: string; from: string; to: string; difference: number }[] = [];
  const all = entries(blob);
  const checkpoints = new Map<string, { date: string; amount: number }[]>();
  for (const [key, { amount, documents }] of Object.entries(blob.balances)) {
    if (documents.every((id) => isFeed(blob.documents[id]))) continue;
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
  return { checkpoints: Object.keys(blob.balances).length, problems };
}
