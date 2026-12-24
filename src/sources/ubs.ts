import { shift } from "../core/dates";
import { documentBlob, identify } from "../core/sources";
import { csv, document, isoDate, kindOf, listing, minor, observation, oneCurrency, rawAccount, records, type Input } from "./common";

/** "Key: value; Key: value" detail text as a record. */
const pairs = (text: string) => Object.fromEntries(text.split(/; (?=[A-Z][\w .-]*:)/).map((part) => {
  const at = part.indexOf(": ");
  return at < 0 ? ["Text", part] : [part.slice(0, at), part.slice(at + 2)];
}));

const accountColumns = ["Trade date", "Trade time", "Booking date", "Value date", "Currency", "Debit", "Credit", "Individual amount",
  "Balance", "Transaction no.", "Description1", "Description2", "Description3", "Footnotes"];
// Not read: Account/Cardholder, your own name.
const cardColumns = ["Account number", "Card number", "Account/Cardholder", "Purchase date", "Booking text", "Sector", "Amount",
  "Original currency", "Rate", "Currency", "Debit", "Credit", "Booked"];

/** UBS's account CSV: trade, booking and value dates, balance on every row, and the counterparty's full address. */
export function ubsCsv(input: Input) {
  const rows = csv(input, ";");
  const meta = Object.fromEntries(rows.slice(0, 9).filter((r) => r[0]?.endsWith(":")).map((r) => [r[0].slice(0, -1), r[1]]));
  const owner = rawAccount("ubs", "current", meta["Valued in"], "current", [meta.IBAN.replace(/\s/g, ""), meta["Account number"]]);
  const observations = records(rows, accountColumns).map(({ row, cells }) => {
    // The first description field holds name, street, town and country, or a TWINT payee and the payment kind.
    const party = cells.Description1.split(";").map((part) => part.trim());
    const details = pairs(cells.Description3);
    const twint = /UBS TWINT$/.test(party.at(-1)!);
    const amount = minor(cells.Debit || cells.Credit || cells["Individual amount"]);
    const name = party[0].replace(/^, /, "");
    return observation(input, `row ${row}`, {
      account: owner.id, amount, 
      kind: /^Interest calculation\b/i.test(cells.Description1) ? "interest"
        : /\b(?:TWINT|e-banking|SIC-payment|salary payment)\b|(?:^|; )Credit$/i.test(`${cells.Description1}; ${cells.Description2}`) ? "transfer" : kindOf(cells.Description1),
      dates: { started: `${isoDate(cells["Trade date"])}${cells["Trade time"] && `T${cells["Trade time"]}`}`, booked: isoDate(cells["Booking date"]), value: isoDate(cells["Value date"]) },
      type: twint ? party.at(-1) : cells.Description2 || undefined, description: cells.Description1, details: [cells.Description2, cells.Description3].filter(Boolean),
      counterparty: { name, account: details["Account no. IBAN"]?.replace(/\s/g, ""), address: twint ? undefined : party.slice(1).join(", ") || undefined },
      merchant: twint && /Payment|Reversal/.test(party.at(-1)!) ? { name } : undefined,
      reference: details["Reason for payment"] ?? details["Reference no. QRR"],
      ids: { ubs: cells["Transaction no."], ...details["Reference no. QRR"] && { qrr: details["Reference no. QRR"] } },
      balanceAfter: cells.Balance ? minor(cells.Balance) : undefined,
      extra: cells.Footnotes ? { footnotes: cells.Footnotes } : undefined,
    });
  });
  const [from, to] = [isoDate(meta.From), isoDate(meta.Until)];
  return documentBlob(document(input, "ubs-csv", "UBS account", to, [{ account: owner.id, from, to }]), [owner], identify(observations, "ubs"),
    [{ account: owner.id, date: shift(from, -1), amount: minor(meta["Opening balance"]) },
      { account: owner.id, date: to, amount: minor(meta["Closing balance"]) }]);
}

/** UBS's credit card CSV: purchase and booking dates, merchant, town and country in fixed columns, and the sector. */
export function ubsCardCsv(input: Input) {
  // UBS writes this file in Windows-1252. Unbooked rows are pending, and the totals at the end name no card.
  const items = records(csv(input, ";", "windows-1252"), cardColumns).filter(({ cells }) => cells["Card number"] && cells.Booked);
  const currency = oneCurrency(items.map(({ cells }) => cells.Currency), "A UBS card CSV") ?? "CHF";
  const owner = rawAccount("ubs", "card", currency, "card", [...new Set(items.flatMap(({ cells }) => [cells["Account number"], cells["Card number"]]))]);
  const observations = items.map(({ row, cells }) => {
    // The booking text is the card network's merchant field: name, town and country in columns padded with spaces.
    const parts = cells["Booking text"].split(/\s{2,}/).map((part) => part.trim());
    // A wallet such as TWINT pads its own name before the merchant's, as in "TWINT  *BAR CENTRALE  Zurich  CHE".
    const [name, town, country] = parts[1]?.startsWith("*") ? [parts[1].slice(1).trim(), ...parts.slice(2)] : parts;
    const amount = cells.Debit ? -minor(cells.Debit) : minor(cells.Credit);
    return observation(input, `row ${row}`, {
      account: owner.id, amount, kind: "payment",
      dates: { started: isoDate(cells["Purchase date"]), booked: isoDate(cells.Booked) },
      description: cells["Booking text"].replace(/\s{2,}/g, " ").trim(),
      merchant: { name, town, country, sector: cells.Sector || undefined },
      card: cells["Card number"],
      original: cells["Original currency"] && cells["Original currency"] !== currency ? { minor: Math.sign(amount) * minor(cells.Amount), currency: cells["Original currency"] } : undefined,
      rate: cells.Rate || undefined,
    });
  });
  return documentBlob(listing(input, "ubs-card-csv", "UBS card", [owner.id], observations.map((o) => o.dates.booked!)), [owner], identify(observations, "ubs"));
}
