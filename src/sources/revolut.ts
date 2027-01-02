import { shift } from "../core/dates";
import type { PdfLine } from "../core/model";
import { documentBlob, identify } from "../core/sources";
import { csv, currencyOf, document, isoDate, kindOf, minor, observation, oneCurrency, rawAccount, records, type Input } from "./common";

/** Revolut's account in a currency. Its number changes when Revolut moves you to another country, so the currency alone names it. */
export const revolutAccount = (currency: string, ibans?: string[]) => rawAccount("revolut", "current", currency, "current", ibans);
const counterpartyName = (description: string) =>
  /^(?:SWIFT transfer to|Transfer to|Transfer from|Payment from|To|From) (.+)$/.exec(description)?.[1];
// Card charges are payments, except Revolut's own card fees.
const kind = (description: string, card: boolean) => /^(Transfer (from|to) |To )/.test(description) ? "transfer"
  : card && kindOf(description) !== "fee" ? "payment" : kindOf(description);
// Not read: Product, always "Current".
const csvColumns = ["Type", "Product", "Started Date", "Completed Date", "Description", "Amount", "Fee", "Currency", "State", "Balance"];

/** Revolut's per-account CSV: start and completion times, type, fee and running balance, but no town, card or FX. */
export function revolutCsv(input: Input) {
  const rows = records(csv(input), csvColumns)
    .filter(({ cells }) => !["PENDING", "REVERTED"].includes(cells.State)); // neither moved any money
  const [, from, to] = /(\d{4}-\d{2}-\d{2})(?:_| to )(\d{4}-\d{2}-\d{2})/.exec(input.filename) ?? [];
  if (!from) throw new Error("Keep Revolut's file name, which carries the statement period");
  const currency = oneCurrency(rows.map(({ cells }) => cells.Currency), "A Revolut account CSV") ?? "";
  const owner = revolutAccount(currency);
  const observations = rows.map(({ row, cells }) => {
    const fee = minor(cells.Fee || "0");
    if (cells.State !== "COMPLETED") throw new Error(`Unknown Revolut state ${cells.State} at row ${row}`);
    const name = counterpartyName(cells.Description), card = /^Card (Payment|Refund)$/.test(cells.Type);
    return observation(`row ${row}`, {
      account: owner.id, amount: minor(cells.Amount) - fee,
      kind: cells.Type === "Exchange" ? "exchange" : /^(Topup|Deposit)$/.test(cells.Type) ? "transfer" : kind(cells.Description, card),
      dates: { started: cells["Started Date"].replace(" ", "T"), completed: cells["Completed Date"].replace(" ", "T") },
      type: cells.Type, description: cells.Description,
      merchant: card || cells.Type === "ATM" ? { name: cells.Description } : undefined,
      counterparty: name ? { name } : undefined,
      fee: fee ? { minor: fee, currency: owner.currency } : undefined,
      balanceAfter: cells.Balance ? minor(cells.Balance) : undefined,
    });
  });
  return documentBlob(document(input, "revolut-csv", `Revolut ${currency}`, to, rows.length ? [{ account: owner.id, from, to }] : []), [owner], identify(observations, "revolut"));
}

const text = (line: PdfLine, from: number, to = Infinity) => line.cells.filter(({ x }) => x >= from && x < to).map((c) => c.text).join(" ").trim();
const accountNumber = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$|^\*\d{4}$/;

/** Revolut's per-account PDF: completion dates, towns, cards, fees, transaction IDs, exchange counter-amounts and rates. */
export function revolutPdf(input: Input, lines: PdfLine[]) {
  const currency = /^([A-Z]{3}) Statement$/.exec(lines[0]?.text ?? "")?.[1];
  if (!currency) throw new Error("Use a Revolut per-account statement");
  const generated = isoDate(/^Generated on (.+)$/.exec(lines[1].text)![1]);
  const ibans = lines.flatMap((l) => /\bIBAN ([A-Z]{2}\d{2}[A-Z0-9]+)/.exec(l.text)?.[1] ?? []);
  const owner = revolutAccount(currency, [...new Set(ibans)].sort());
  const movements: { line: PdfLine; details: PdfLine[] }[] = [];
  const balances: { account: string; date: string; amount: number }[] = [];
  const coverage: { account: string; from: string; to: string }[] = [];
  let completed = false, open: (typeof movements)[number] | undefined, summary: number[] | undefined;
  for (const line of lines) {
    const x = line.cells[0]?.x ?? 0;
    const range = /^(Account transactions|Reverted|Pending) from (.+) to (.+)$/.exec(line.text);
    if (range) {
      // Pending movements are skipped until they complete, and reverted ones moved no money.
      completed = range[1] === "Account transactions";
      open = undefined;
      if (completed) {
        const [from, to] = [isoDate(range[2]), isoDate(range[3])];
        coverage.push({ account: owner.id, from, to });
        // Sections meet on the same day, so only the first opening and the last closing balance are kept.
        if (!summary) continue;
        if (!balances.length) balances.push({ account: owner.id, date: shift(from, -1), amount: summary[0] });
        // A statement ending on the day it was made closes on the balance at that moment, not at the end of the day.
        balances.length = 1;
        if (to < generated) balances.push({ account: owner.id, date: to, amount: summary[3] });
      }
    } else if (/^Account \((Current Account|E-Money)\)$/.test(line.cells[0]?.text ?? "")) summary = line.cells.slice(1).map((c) => minor(c.text));
    // Page furniture: footers sit left of the description column, headers between it and the amounts.
    else if (x > 60 && x < 120 || x > 180 && x < 330 || /^(Date|Start date) Description|^[A-Z]{3} Statement$|^Generated on|^Revolut Bank UAB$|^©/.test(line.text)) open = undefined;
    else if (completed && x < 60 && /^[A-Z][a-z]+ \d{1,2}, \d{4}$/.test(line.cells[0].text)) movements.push(open = { line, details: [] });
    else if (x < 60) open = undefined;
    else open?.details.push(line);
  }
  const observations = movements.map(({ line, details }) => {
    const out = text(line, 330, 410), into = text(line, 410, 500), balance = text(line, 500);
    if (currencyOf(out || into) !== currency) throw new Error(`Unexpected currency at ${line.page}:${line.row} in ${input.filename}`);
    const date = isoDate(line.cells[0].text);
    const o = observation(`${line.page}:${line.row}`, {
      account: owner.id, amount: out ? -minor(out) : minor(into), kind: "payment",
      dates: { completed: date },
      description: text(line, 120, 330), balanceAfter: balance ? minor(balance) : undefined,
    });
    const fields: Record<string, string> = {};
    for (const [i, d] of details.entries()) {
      const detail = text(d, 120, 330), figure = text(d, 330);
      const field = /^(To|From|Card|Reference|Fee|Non-Revolut fee|Transaction Id): (.+)$/.exec(detail);
      if (field && fields[field[1]]) throw new Error(`Repeated ${field[1]} at ${d.page}:${d.row} in ${input.filename}`);
      if (field) fields[field[1]] = field[2];
      // An exchange prints the other leg's amount under its own; a card payment abroad prints the rate and original.
      else if (figure && (!detail || /^Revolut Rate /.test(detail))) {
        o.rate = detail || undefined;
        o.original = { minor: Math.sign(o.amount) * Math.abs(minor(figure)), currency: currencyOf(figure) };
      } else if (i === 0 && !figure) o.description += ` ${detail}`; // a description wrapped onto a second line
      else throw new Error(`Unread line at ${d.page}:${d.row} in ${input.filename}: ${d.text}`);
    }
    o.card = fields.Card;
    o.kind = kind(o.description, Boolean(o.card));
    o.reference = fields.Reference;
    if (fields["Transaction Id"]) o.ids = { revolut: fields["Transaction Id"] };
    const fees = [fields.Fee, fields["Non-Revolut fee"]].filter(Boolean);
    if (fees.length) o.fee = { minor: fees.reduce((sum, fee) => sum + minor(fee), 0), currency: currencyOf(fees[0]) };
    // "To: Example Shop, Zurich" names a shop and its town; "To: Name, IBAN" a transfer's other account.
    const party = fields.To ?? fields.From, parts = party?.split(", ") ?? [], last = parts.at(-1)?.replace(/\s/g, "") ?? "";
    const name = parts.length > 1 ? parts.slice(0, -1).join(", ") : party;
    if (accountNumber.test(last)) o.counterparty = { name: parts.length > 1 ? name : counterpartyName(o.description) ?? party, account: last };
    else if (party && (o.card || parts.length > 1)) o.merchant = { name, town: parts.length > 1 ? parts.at(-1) : undefined };
    else if (party || counterpartyName(o.description)) o.counterparty = { name: party ?? counterpartyName(o.description) };
    return o;
  });
  return documentBlob(document(input, "revolut-pdf", `Revolut ${currency}`, generated, coverage), [owner], identify(observations, "revolut"), balances);
}
