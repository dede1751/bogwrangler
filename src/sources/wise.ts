import { documentBlob, identify } from "../core/sources";
import { csv, isoDate, kindOf, listing, minor, observation, oneCurrency, rawAccount, records, type Input } from "./common";

// Not read: Total fees, which repeats the separate fee rows; Card Holder Full Name, your own name; Attachment.
const columns = ["TransferWise ID", "Date", "Date Time", "Amount", "Currency", "Description", "Payment Reference", "Running Balance",
  "Exchange From", "Exchange To", "Exchange Rate", "Payer Name", "Payee Name", "Payee Account Number", "Merchant",
  "Card Last Four Digits", "Card Holder Full Name", "Attachment", "Note", "Total fees", "Exchange To Amount",
  "Transaction Type", "Transaction Details Type"];

/** Wise's balance CSV: IDs, times, payee accounts, exchange legs and rates. Fees are rows of their own. */
export function wiseCsv(input: Input) {
  const rows = records(csv(input), columns);
  const currency = oneCurrency(rows.map(({ cells }) => cells.Currency), "A Wise CSV") ?? "";
  const owner = rawAccount("wise", "balance", currency, "wallet");
  const observations = rows.map(({ row, cells }) => {
    const [date, time] = cells["Date Time"].split(" ");
    // The amount after exchange is in the target currency, so it is another currency's amount only on the source side.
    const target = cells["Exchange To"] !== currency && cells["Exchange To Amount"] ? cells["Exchange To"] : "";
    return observation(input, `row ${row}`, {
      account: owner.id, amount: minor(cells.Amount), 
      kind: cells["TransferWise ID"].startsWith("FEE-") ? "fee" : /^(?:Sent money|Received money|Topped up account)/.test(cells.Description) ? "transfer" : kindOf(cells.Description),
      dates: { started: `${isoDate(date)}T${time.slice(0, 8)}`, value: isoDate(cells.Date) },
      type: [cells["Transaction Type"], cells["Transaction Details Type"]].filter(Boolean).join(" "), description: cells.Description,
      merchant: cells.Merchant ? { name: cells.Merchant } : undefined,
      counterparty: cells["Payee Name"] || cells["Payer Name"] ? { name: cells["Payee Name"] || cells["Payer Name"], account: cells["Payee Account Number"] || undefined } : undefined,
      card: cells["Card Last Four Digits"] || undefined,
      reference: cells["Payment Reference"] || undefined,
      ids: { wise: cells["TransferWise ID"] },
      related: /for: (\S+)$/.exec(cells.Description)?.slice(1),
      original: target ? { minor: Math.sign(minor(cells.Amount)) * Math.abs(minor(cells["Exchange To Amount"])), currency: target } : undefined,
      rate: cells["Exchange Rate"] || undefined,
      balanceAfter: minor(cells["Running Balance"]),
      extra: cells.Note ? { note: cells.Note } : undefined,
    });
  });
  return documentBlob(listing(input, "wise-csv", `Wise ${currency}`, [owner.id], observations.map((o) => o.dates.started!.slice(0, 10))), [owner], identify(observations, "wise"));
}
