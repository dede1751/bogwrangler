import { shift } from "../core/dates";
import type { PdfLine } from "../core/model";
import { documentBlob, identify, type Parsed, type RawAccount } from "../core/sources";
import { document, isoDate, kindOf, listing, minor, observation, rawAccount, records, xlsxRows, type Input } from "./common";

const account = (number: string, identifiers: string[]) => rawAccount("intesa", number, "EUR", "current", identifiers);
// The live export names the account "Conto 1000/00012345"; the IBAN ends in the same branch and number.
const accountNumber = (text: string) => /(\d{4})\/?(\d{8})$/.exec(text.replace(/\s/g, ""))?.slice(1).join("/");
/** The account an IBAN names. */
export function intesaAccount(iban: string) {
  const number = accountNumber(iban);
  if (!number) throw new Error("No IBAN found");
  return account(number, [iban]);
}

/**
 * Fields every Intesa format prints in the same words. The quarterly PDF keeps punctuation and line breaks; the live
 * export drops the punctuation inside numbers and joins the lines, and the bank feed is one line too, so each pattern accepts both styles.
 */
export function intesaFields(o: Parsed, text: string) {
  // Day and month without a year belong to the latest year that keeps them before the value date.
  const value = o.dates.value!, year = Number(value.slice(0, 4));
  const yearOf = (day: string, month: string) => String(`${year}-${month}-${day}` > value ? year - 1 : year);
  const time = (day: string, month: string, y: string, hours: string, minutes: string) => `${y}-${month}-${day}T${hours}:${minutes}`;
  // Visa debit: "EFFETTUATO IL 01/02/2026 ALLE ORE 12:00 MEDIANTE LA CARTA 4000 XXXX XXXX XX00 PRESSO Bar Centrale Roma"
  const visa = /EFFETTUATO IL (\d{2})\/(\d{2})\/(\d{4}) ALLE ORE (\d{2}):?(\d{2})/i.exec(text);
  // Bancomat: "BAR CENTRALE VIA ROMA 01/02- 12:00 - Carta n.4000" or "...ROMA 01/021200 Carta N.4000"
  const bancomat = /^(?:Pagamento (?:su|tramite) POS )?(.*?) ?(\d{2})\/(\d{2})-? ?(\d{2}):?(\d{2})(?: -)? ?Carta n\./i.exec(text);
  // BANCOMAT Pay: "Verso MARIO ROSSI data: 01.02 ore: 12:00 IBAN Benef.IT80..."
  const p2p = /\b(Verso|Da) (.+?) data:? (\d{2})\.(\d{2})(?: ore:? (\d{2}):(\d{2}))?/i.exec(text);
  if (visa) o.dates.started = time(visa[1], visa[2], visa[3], visa[4], visa[5]);
  else if (bancomat) o.dates.started = time(bancomat[2], bancomat[3], yearOf(bancomat[2], bancomat[3]), bancomat[4], bancomat[5]);
  else if (p2p) o.dates.started = p2p[5] ? time(p2p[3], p2p[4], yearOf(p2p[3], p2p[4]), p2p[5], p2p[6]) : `${yearOf(p2p[3], p2p[4])}-${p2p[4]}-${p2p[3]}`;
  const card = /CARTA (?:N\. ?)?(\d{4} ?X{4} ?X{4} ?XX\d{2})/i.exec(text);
  if (card) o.card = card[1].toUpperCase();
  if (bancomat) o.merchant = { name: bancomat[1].trim() };
  if (p2p) o.counterparty = { name: p2p[2], account: /IBAN Benef\.? ?([A-Z]{2}\d{2}[A-Z0-9]+)/i.exec(text)?.[1] };
  const p2pId = /transazione ?(P2P\w+)/i.exec(text)?.[1];
  const disposition = /COD\.? ?DISP\.?:? ?(\d{16})/i.exec(text)?.[1] ?? /(?:^| )(01\d{14}) /.exec(text)?.[1];
  const mandate = /MANDATO:? ?(\w{8,})/i.exec(text)?.[1];
  // A BANCOMAT Pay fee names the transfer it charges for: "a favore di: per l'operazione 0126000000000001".
  const operation = /per l['’]operazione (\d{16})/i.exec(text)?.[1];
  o.ids = { ...o.ids, ...p2pId && { p2p: p2pId }, ...disposition && { disposition }, ...mandate && { mandate }, ...operation && { operation } };
  if (!Object.keys(o.ids).length) delete o.ids;
  const sender = /MITT\.:? (.+?) (?:COD\.? ?DISP|BENEF)/i.exec(text)?.[1];
  const payee = /a favore di:? (?!per l['’]operazione)(.+?)(?: \d{16}| null| per l['’]operazione|$)/i.exec(text)?.[1];
  const direct = /NOME:? (.+?) MANDATO/i.exec(text)?.[1];
  const beneficiary = /BENEF\.:? (.+?) BIC/i.exec(text)?.[1];
  const name = sender ?? direct ?? payee ?? beneficiary;
  if (name) o.counterparty = { ...o.counterparty, name: name.trim() };
  const bank = /BIC\.? ?ORD\.?:? ?([A-Z0-9]{8,11})\b/i.exec(text)?.[1];
  if (bank) o.counterparty = { ...o.counterparty, bank };
  const purpose = /COD\.? ?DISP\.?:? ?\d{16} ((?:CASH|NOT ?PROVIDED)(?: (?:CASH|NOT ?PROVIDED))*)/i.exec(text)?.[1];
  if (purpose) o.extra = { purpose: purpose.replace(/NOT PROVIDED/gi, "NOTPROVIDED") };
  // The reason sits between the disposition code and the beneficiary, after the CASH / NOTPROVIDED markers.
  const reason = /COD\.? ?DISP\.?:? ?\d{16} (?:CASH )?(?:NOT ?PROVIDED )?(.*?) (?:Bonifico A Vostro Favore|BENEF\.)/i.exec(text)?.[1];
  if (reason) o.reference = reason.trim();
  // Foreign card payments: "(CTV. DI 10, 20 CHF AL CAMBIO DI 1,020000)", or "(CTV. DI 1020 CHF AL CAMBIO DI 1020000)".
  const fx = /CTV\.? DI ([\d., ]+?) ?([A-Z]{3}) AL CAMBIO DI ([\d,.]+)/i.exec(text);
  if (fx) {
    const original = Number(fx[1].replace(/\D/g, ""));
    o.original = { minor: Math.sign(o.amount) * original, currency: fx[2] };
    // Without its decimal comma the rate is only digits; the comma goes where it makes the conversion closest.
    const digits = fx[3].replace(/\D/g, "");
    const rates = [...Array(digits.length - 1).keys()].map((n) => `${digits.slice(0, n + 1)}.${digits.slice(n + 1)}`);
    o.rate = rates.sort((a, b) => Math.abs(original * Number(a) - Math.abs(o.amount)) - Math.abs(original * Number(b) - Math.abs(o.amount)))[0];
  }
  // "EUR 0,41", "EUR 0, 41" or "EUR 041": like the counter-value, the digits are the amount in cents.
  const fees = [...text.matchAll(/Commissione di conversione (?:applicata dal circuito |valuta )EUR (\d[\d.]*,? ?\d{2})/gi)]
    .reduce((sum, m) => sum + Number(m[1].replace(/\D/g, "")), 0);
  if (fees) o.fee = { minor: fees, currency: "EUR" };
}

// Lines the PDF repeats at a page break, inside the row they interrupt.
const pageFurniture = /^(ESTRATTO CONTO N\.|AL \d{2}\.\d{2}\.\d{4}$|C\/C N\.)/;

/** Intesa's quarterly statement: booking and value dates, balances, and the full printed detail with line breaks. */
export function intesaPdf(input: Input, lines: PdfLine[]) {
  const summary = (label: string) => {
    const m = /al (\d{2}\.\d{2}\.\d{4}).*?([+-]?\s*\d[\d .]*,\s*\d{2})/.exec(lines.find((l) => l.text.startsWith(label))?.text ?? "");
    if (!m) throw new Error("Intesa balance summary missing");
    return { date: isoDate(m[1]), amount: minor(m[2], ",") };
  };
  const [opening, closing] = [summary("Saldo iniziale al"), summary("Saldo finale al")];
  const start = lines.findIndex((l) => l.text.startsWith("Dettaglio movimenti"));
  if (start < 0) throw new Error("Intesa transaction detail section missing");
  const iban = /\bIBAN\s+([A-Z]{2}\d{2}[A-Z0-9 ]+)/.exec(lines.slice(0, start).find((l) => /\bIBAN\s+[A-Z]{2}\d{2}/.test(l.text))?.text ?? "")?.[1].replace(/\s/g, "");
  const owner = intesaAccount(iban ?? "");
  const movements: { line: PdfLine; details: string[] }[] = [];
  let open: (typeof movements)[number] | undefined;
  for (const line of lines.slice(start)) {
    if (/^Totali\b/.test(line.text)) break;
    if (/^\d{2}\.\d{2}\.\d{4} \d{2}\.\d{2}\.\d{4} /.test(line.text)) movements.push(open = { line, details: [] });
    else if (/^\d{2}\.\d{2}\.\d{4}\b/.test(line.text)) throw new Error(`Unrecognized Intesa dates at ${line.page}:${line.row}`);
    else if (open && line.cells[0]?.x >= 155 && line.cells[0].x < 390 && !pageFurniture.test(line.text)) open.details.push(line.text);
  }
  const observations = movements.map(({ line, details }) => {
    const amounts = line.cells.filter((c) => c.x >= 390 && /\d,\s*\d{2}/.test(c.text));
    if (amounts.length !== 1) throw new Error(`Unrecognized Intesa row at ${line.page}:${line.row}`);
    const description = line.cells.filter((c) => c.x >= 155 && c.x < 390).map((c) => c.text).join(" ");
    const [booked, value] = line.text.split(" ", 2).map(isoDate);
    // Debits print left of the credit column.
    const o = observation(input, `${line.page}:${line.row}`, {
      account: owner.id, amount: minor(amounts[0].text, ",") * (amounts[0].x < 480 ? -1 : 1), kind: kindOf(description),
      dates: { booked, value }, description, details,
    });
    intesaFields(o, [description, ...details].join(" "));
    // A Visa payment's shop is the line after PRESSO and its town the line after that.
    const at = details.findIndex((line) => /^PRESSO /.test(line));
    if (at >= 0 && !/^PRESSO ABI/.test(details[at])) {
      const town = details[at + 1] && !/^\(CTV|^Commissione/.test(details[at + 1]) ? details[at + 1] : undefined;
      o.merchant = { name: details[at].replace(/^PRESSO /, ""), town };
    }
    return o;
  });
  if (opening.amount + observations.reduce((sum, o) => sum + o.amount, 0) !== closing.amount) throw new Error("Intesa statement does not reconcile");
  return documentBlob(document(input, "intesa-pdf", "Intesa quarterly", closing.date, [{ account: owner.id, from: shift(opening.date, 1), to: closing.date }]),
    [owner], identify(observations, "intesa"), [{ account: owner.id, ...opening }, { account: owner.id, ...closing }]);
}

// Every column is read; pending rows are skipped until they book.
const xlsxColumns = ["Data", "Operazione", "Dettagli", "Conto o carta", "Contabilizzazione", "Categoria", "Valuta", "Importo"];

/** Intesa's live movements export: value dates and the bank's category, but no balances. */
export function intesaXlsx(input: Input) {
  const rows = records(xlsxRows(input.bytes), xlsxColumns).filter(({ cells }) => cells.Contabilizzazione !== "NON CONTABILIZZATO");
  const owners = new Map<string, RawAccount>();
  const observations = rows.map(({ row, cells }) => {
    const number = accountNumber(cells["Conto o carta"]);
    if (!number || cells.Valuta !== "EUR" || cells.Contabilizzazione !== "CONTABILIZZATO") throw new Error(`Unexpected Intesa row ${row}`);
    const owner = owners.get(number) ?? account(number, [cells["Conto o carta"].replace(/^Conto /, "")]);
    owners.set(number, owner);
    const { Operazione: operation, Dettagli: detail } = cells;
    const o = observation(input, `row ${row}`, {
      account: owner.id, amount: minor(cells.Importo), kind: kindOf(operation),
      dates: { value: isoDate(cells.Data) }, description: operation, details: detail && detail !== "N.D" ? [detail] : [],
      category: cells.Categoria.trim(),
    });
    intesaFields(o, detail);
    // Transfers name the other side in the operation column; in the detail column the name runs into the reason.
    const party = /(?:Disposto Da|A Favore Di) (?!Per L['’]operazione)(.+?)(?: MANDATO.*)?$/i.exec(operation)?.[1];
    if (party) {
      o.counterparty = { ...o.counterparty, name: party };
      const marker = `a favore di ${party} `.toLowerCase(), start = detail.toLowerCase().indexOf(marker);
      const after = start < 0 ? "" : detail.slice(start + marker.length);
      if (after && !/^null$/i.test(after)) o.reference = after;
    }
    const at = /PRESSO (.+?)(?: \(CTV|$)/i.exec(detail);
    // The export joins the shop's name and town; reporting finds the town in the name.
    if (at && !/^ABI /.test(at[1])) o.merchant = { name: at[1].trim() };
    return o;
  });
  return documentBlob(listing(input, "intesa-xlsx", "Intesa running", [...owners.values()].map((owner) => owner.id), observations.map((o) => o.dates.value!)),
    [...owners.values()], identify(observations, "intesa"));
}
