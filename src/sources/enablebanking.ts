import type { Bank } from "../core/banks";
import { shift } from "../core/dates";
import { bookedDate, documentBlob, entries, identify, joined, listedDays, matchFeed, type Blob, type Observation, type Parsed } from "../core/sources";
import { kindOf, minor, rawAccount } from "./common";
import { intesaAccount, intesaFields } from "./intesa";
import { revolutAccount } from "./revolut";

interface Party { name?: string | null; contact_details?: { email_address?: string | null } | null }
interface Amount { currency: string; amount: string }
/** The fields read from an Enable Banking transaction; banks leave many of them out. */
export interface ApiTransaction {
  entry_reference: string | null;
  transaction_amount: Amount;
  credit_debit_indicator: string;
  status: string;
  booking_date?: string | null;
  value_date?: string | null;
  transaction_date?: string | null;
  creditor?: Party | null;
  debtor?: Party | null;
  creditor_account?: { iban?: string | null } | null;
  debtor_account?: { iban?: string | null } | null;
  bank_transaction_code?: { code?: string | null } | null;
  remittance_information?: string[] | null;
  exchange_rate?: { exchange_rate?: string | null } | null;
}
export interface ApiBalance { balance_type: string; balance_amount: Amount }
/** What one fetch returned for one account: every movement from `since`, or as far back as the bank goes, to `day`. */
export interface Feed { bank: Bank; iban?: string; since?: string; day: string; transactions: ApiTransaction[]; balances: ApiBalance[] }

const signed = ({ transaction_amount: { amount }, credit_debit_indicator }: ApiTransaction) =>
  minor(amount.replace(/^-/, "")) * (credit_debit_indicator === "DBIT" ? -1 : 1);

/** The fields each bank's movements fill, beyond those every one has. */
const readers: Record<Bank, (o: Parsed, t: ApiTransaction) => void> = {
  // The same words as the statements, on one line and cut at 140 characters.
  intesa(o, t) {
    o.dates = { booked: t.booking_date ?? undefined, value: t.value_date ?? t.booking_date ?? undefined };
    intesaFields(o, o.description.replace(/^PAGAM\. TRAMITE POS /i, ""));
    if (/^COMM\b/i.test(o.description)) o.kind = "fee";
    else if (/^(?:PAGAM|PREL)/i.test(o.description)) o.kind = "payment";
    else if (/^ACCR/i.test(o.description)) o.kind = "transfer"; // whatever words its reason holds
    // The sender comes last, so a cut text often ends in it.
    const sender = /MITT\.:? (.+)$/i.exec(o.description)?.[1];
    if (sender && !o.counterparty?.name) o.counterparty = { ...o.counterparty, name: sender };
    const shop = /PRESSO (?!ABI )(.+?)(?: \(CTV|$)/i.exec(o.description)?.[1];
    if (shop) o.merchant = { name: shop.trim() };
  },
  // No description, time or bank top-ups.
  paypal(o, t) {
    const party = o.amount < 0 ? t.creditor : t.debtor;
    o.dates = { started: t.transaction_date ?? t.booking_date ?? undefined };
    o.description = party?.name ?? "PayPal";
    o.counterparty = { name: party?.name ?? undefined, email: party?.contact_details?.email_address ?? undefined };
    o.ids = { paypal: t.entry_reference! };
  },
  revolut(o, t) {
    const [party, account] = o.amount < 0 ? [t.creditor, t.creditor_account] : [t.debtor, t.debtor_account];
    const code = t.bank_transaction_code?.code ?? "";
    o.dates = { completed: t.booking_date ?? t.value_date ?? undefined };
    o.type = code;
    o.ids = { api: t.entry_reference! };
    // Into the currency you paid in, which the bank leaves out.
    o.rate = t.exchange_rate?.exchange_rate ?? undefined;
    o.kind = /EXCHANGE/.test(code) ? "exchange" : /FEE/.test(code) ? "fee" : /TRANSFER|TOPUP|DEPOSIT/.test(code) ? "transfer" : "payment";
    if (o.kind === "payment") o.merchant = { name: o.description };
    else if (o.kind === "transfer" && party?.name) {
      if (o.description) o.reference = o.description;
      o.description = `Transfer ${o.amount < 0 ? "to" : "from"} ${party.name}`;
      o.counterparty = { name: party.name, account: account?.iban ?? undefined };
    }
  },
};

/**
 * Adds one fetch to the ledger's blob. Each account has one document that grows with every fetch, and a movement's
 * position in it is the bank's own reference, so fetching it again updates it under the ID it already has.
 */
export function addFeed(blob: Blob, { bank, iban, since, day, transactions, balances }: Feed): Blob {
  const format = `${bank}-api` as const;
  const observations = Object.values(blob.observations), all = entries(blob), listed = listedDays(blob);
  const currencies = new Set([...transactions.map((t) => t.transaction_amount.currency),
    ...balances.filter(({ balance_amount }) => Number(balance_amount.amount)).map(({ balance_amount }) => balance_amount.currency)]);
  let next = blob;
  for (const currency of currencies) {
    const owner = bank === "intesa" ? intesaAccount(iban ?? "") : bank === "paypal" ? rawAccount("paypal", "wallet", currency, "wallet")
      : revolutAccount(currency, iban ? [iban] : []);
    const id = `${format}:${owner.id}`;
    const mine = observations.filter((o) => o.account === owner.id);
    // A feed joins a shop's name and town; one a statement printed apart is split the same way, so its defaults apply.
    const shops = new Map<string, Parsed["merchant"]>(mine.flatMap(({ merchant }) => merchant?.town ? [[`${merchant.name} ${merchant.town}`, merchant] as const] : []));
    const read = (t: ApiTransaction): Parsed => {
      if (!t.entry_reference) throw new Error("The bank sent a payment without a reference.");
      const description = (t.remittance_information ?? []).join(" ").trim();
      const o: Parsed = { entry: "", seen: [{ document: id, position: t.entry_reference }], account: owner.id, amount: signed(t),
        kind: kindOf(description), dates: {}, description };
      readers[bank](o, t);
      o.merchant = shops.get(o.merchant?.name ?? "") ?? o.merchant;
      return o;
    };
    const reference = (o: Parsed) => o.seen[0].position;
    const own = transactions.filter((t) => t.transaction_amount.currency === currency);
    const known = new Map(mine.filter((o) => o.format === format).map(({ format: _, ...o }) => [reference(o), o]));
    // Pending movements are skipped until they book.
    const rows = new Map([...known, ...own.filter((t) => t.status === "BOOK").map(read).map((o) => [reference(o), o] as const)].map(([key, o]) => [key, { ...o }]));
    const stated = all.filter((e) => e.account === owner.id && !e.formats.includes(format)), ids = new Set(stated.map(({ entry }) => entry));
    let named = identify([...rows.values()], bank);
    for (const o of named) o.entry = known.get(reference(o))?.entry ?? o.entry;
    // A movement a statement already lists goes under its ID, and one it should list but doesn't is left out.
    const fresh = named.filter((o) => !known.has(reference(o)) && !ids.has(o.entry));
    const matches = matchFeed(fresh, stated), extra = new Set(fresh.filter((o) => !matches.has(o.entry) && listed(o)));
    named = named.filter((o) => !extra.has(o));
    for (const o of fresh) o.entry = matches.get(o.entry) ?? o.entry;

    const first = own.map((t) => t.booking_date ?? t.transaction_date ?? day).sort()[0] ?? day;
    const from = since ?? first;
    const coverage = joined([...blob.documents[id]?.coverage ?? [], ...from <= day ? [{ from, to: day }] : []]).map((range) => ({ account: owner.id, ...range }));
    // The bank reports the balance now, so yesterday's closing balance leaves out what moved since. Only an available balance counts pending payments.
    const balance = balances.filter((b) => b.balance_amount.currency === currency).sort((a, b) => Number(b.balance_type === "CLBD") - Number(a.balance_type === "CLBD"))[0];
    const yesterday = shift(day, -1), key = `${owner.id}|${yesterday}`;
    const closing: { account: string; date: string; amount: number }[] = [];
    if (balance && (blob.balances[key]?.documents ?? []).every((document) => document === id)) {
      const today = named.filter((o) => bookedDate(o) > yesterday).reduce((sum, o) => sum + o.amount, 0);
      const pending = balance.balance_type === "ITAV" ? own.filter((t) => t.status === "PDNG").reduce((sum, t) => sum + signed(t), 0) : 0;
      const { amount } = balance.balance_amount;
      closing.push({ account: owner.id, date: yesterday, amount: minor(amount.replace(/^-/, "")) * (amount.startsWith("-") ? -1 : 1) - today - pending });
    }
    const feed = documentBlob({ id, format, filename: "Bank connection", generated: day, coverage }, [owner], named, closing);
    const identifiers = [...new Set([...blob.accounts[owner.id]?.identifiers ?? [], ...owner.identifiers])].sort();
    next = {
      ...next,
      accounts: { ...next.accounts, [owner.id]: { ...next.accounts[owner.id] ?? owner, identifiers } },
      documents: { ...next.documents, ...feed.documents },
      observations: { ...next.observations, ...feed.observations as Record<string, Observation> },
      balances: { ...next.balances, ...feed.balances },
    };
  }
  return next;
}
