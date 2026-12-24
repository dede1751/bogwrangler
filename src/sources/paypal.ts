import { documentBlob, identify, type RawAccount } from "../core/sources";
import { csv, isoDate, listing, minor, observation, rawAccount, records, type Input } from "./common";

// Not read: Fuso orario, Lordo, Importo per spedizione e imballaggio, IVA.
const columns = ["Data", "Ora", "Fuso orario", "Descrizione", "Valuta", "Lordo", "Tariffa", "Netto", "Saldo", "Codice transazione",
  "Indirizzo email mittente", "Nome", "Nome banca", "Conto bancario", "Importo per spedizione e imballaggio", "IVA",
  "N. fattura pro-forma", "Codice transazione di riferimento"];

/** PayPal's activity CSV: time, counterparty email, and the reference linking each bank top-up to its purchase. */
export function paypalCsv(input: Input) {
  const rows = records(csv(input), columns);
  const accounts = new Map<string, RawAccount>();
  const observations = rows.map(({ row, cells }) => {
    const { Valuta: currency, Descrizione: description, Nome: name, "Indirizzo email mittente": email } = cells;
    const owner = rawAccount("paypal", "wallet", currency, "wallet");
    accounts.set(owner.id, owner);
    const fee = minor(cells.Tariffa, ",");
    const kind = /^(Bonifico bancario sul conto PayPal|Versamento generico con carta|Trasferimento avviato)/.test(description) ? "transfer"
      : description === "Conversione di valuta generica" ? "exchange" : "payment";
    return observation(input, `row ${row}`, {
      account: owner.id, amount: minor(cells.Netto, ","), kind,
      dates: { started: `${isoDate(cells.Data)}T${cells.Ora}` },
      description,
      counterparty: name || email ? { name: name || undefined, email: email || undefined,
        type: name && kind === "payment" ? /^Pagamento (da cellulare|generico)$/.test(description) ? "person" : "business" : undefined,
        account: [cells["Nome banca"], cells["Conto bancario"]].filter(Boolean).join(" ") || undefined } : undefined,
      ids: { paypal: cells["Codice transazione"], ...cells["N. fattura pro-forma"] && { invoice: cells["N. fattura pro-forma"] } },
      related: cells["Codice transazione di riferimento"] ? [cells["Codice transazione di riferimento"]] : undefined,
      fee: fee ? { minor: -fee, currency } : undefined,
      balanceAfter: minor(cells.Saldo, ","),
    });
  });
  // A bank top-up names no payee; it is the payee of the purchase it funded.
  const byId = new Map(observations.map((o) => [o.ids!.paypal, o]));
  for (const o of observations) if (!o.counterparty?.name && o.related) {
    const name = byId.get(o.related[0])?.counterparty?.name;
    if (name) o.counterparty = { ...o.counterparty, name };
  }
  // Paying in another currency converts between two balances; each leg carries the other's amount, so they pair as an
  // exchange and only the purchase counts as spending, at the amount that left the other balance.
  for (const o of observations) if (o.kind === "exchange" && o.related) {
    const [purchase] = o.related;
    const other = observations.find((leg) => leg !== o && leg.kind === "exchange" && leg.related?.[0] === purchase && leg.account !== o.account);
    if (!other) continue;
    o.original = { minor: other.amount, currency: accounts.get(other.account)!.currency };
    const paid = byId.get(purchase);
    if (paid?.account === o.account && paid.amount === -o.amount) paid.original = o.original;
  }
  const owners = [...accounts.values()];
  return documentBlob(listing(input, "paypal-csv", "PayPal activity", owners.map((a) => a.id), observations.map((o) => o.dates.started!.slice(0, 10))),
    owners, identify(observations, "paypal"));
}
