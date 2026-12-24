import { test } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { emptyLedger, type PdfLine } from "../src/core/model";
import { validateLedger } from "../src/core/ledger-state";
import { entries, merge, reconcile, type Blob } from "../src/core/sources";
import { isoDate, kindOf, minor, type Input } from "../src/sources/common";
import { revolutCsv, revolutPdf } from "../src/sources/revolut";
import { intesaPdf, intesaXlsx } from "../src/sources/intesa";
import { ubsCardCsv, ubsCsv } from "../src/sources/ubs";
import { parseAll } from "../src/sources";
import { wiseCsv } from "../src/sources/wise";
import { paypalCsv } from "../src/sources/paypal";
import { allTransactions } from "../src/core/ledger";
import { ledgerTransfers } from "../src/core/transfers";
import { transactionValueIn } from "../src/core/fx";

const input = (filename: string, text: string | Uint8Array): Input =>
  ({ filename, bytes: new Uint8Array(typeof text === "string" ? strToU8(text) : text), id: filename });
/** Lines of "cell|cell" text; each cell sits at the given x, or 125 (the description column) by default. */
const pdf = (rows: (string | [string, number[]])[]): PdfLine[] => rows.map((row, i) => {
  const [text, xs] = typeof row === "string" ? [row, [125]] : row;
  const cells = text.split("|").map((cell, j) => ({ text: cell, x: xs[j] ?? xs[0], width: 20 }));
  return { text: cells.map((c) => c.text).join(" "), cells, page: 1, row: i + 1, y: 700 - i * 8 };
});
const xlsx = (rows: (string | number)[][]) => zipSync({
  "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData>${rows.map((row, r) => `<row>${row.map((cell, c) =>
    `<c r="${String.fromCharCode(65 + c)}${r + 1}"${typeof cell === "string" ? ` t="inlineStr"><is><t>${cell}</t></is>` : `><v>${cell}</v>`}</c>`).join("")}</row>`).join("")}</sheetData></worksheet>`),
});
const serial = (date: string) => Date.parse(date) / 864e5 + 25569;

const revolutCsvText = `Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance
Card Payment,Current,2026-01-05 12:30:00,2026-01-06 10:00:00,Example Shop,-12.50,0.00,CHF,COMPLETED,487.50
Transfer,Current,2026-01-07 09:00:00,2026-01-07 09:00:05,SWIFT transfer to Example Housing Cooperative,-400.00,1.50,CHF,COMPLETED,86.00
Card Payment,Current,2026-01-08 12:00:00,,Pending Shop,-5.00,0.00,CHF,PENDING,
`;
const revolutPdfRows = (extra: string[] = []) => pdf([
  ["CHF Statement", [43]], ["Generated on Feb 1, 2026", [43]],
  ["Account (Current Account)|500.00 CHF|414.00 CHF|0.00 CHF|86.00 CHF", [43, 200, 300, 400, 500]],
  ["Account transactions from January 1, 2026 to January 31, 2026", [43]],
  ["Jan 6, 2026|Example Shop|12.50 CHF|487.50 CHF", [43, 125, 335, 517]],
  "To: Example Shop, Zurich", "Card: 400000******0000", "Transaction Id: 0a1b2c3d-0000",
  ["Jan 7, 2026|SWIFT transfer to Example Housing|401.50 CHF|86.00 CHF", [43, 125, 335, 517]],
  "Cooperative", "Reference: Rent January", ["Fee: 1.50 CHF|400.00 CHF", [125, 335]],
  "To: Example Housing Cooperative, CH9300762011623852957", ...extra,
  ["Pending from January 8, 2026 to January 8, 2026", [43]],
  ["Jan 8, 2026|Pending Shop|5.00 CHF", [43, 125, 335]],
]);

test("Revolut's CSV and PDF report the same movements, and every PDF line is read", () => {
  const blob = merge(revolutCsv(input("account-statement_2026-01-01_2026-01-31_en-us_x.csv", revolutCsvText)),
    revolutPdf(input("revolut.pdf", ""), revolutPdfRows()));
  const [transfer, shop] = entries(blob);
  assert.equal(entries(blob).length, 2, "pending movements are skipped");
  assert.deepEqual(shop.formats.sort(), ["revolut-csv", "revolut-pdf"]);
  assert.equal(shop.dates.started, "2026-01-05T12:30:00");
  assert.deepEqual(shop.merchant, { name: "Example Shop", town: "Zurich" });
  assert.deepEqual([shop.card, shop.ids?.revolut], ["400000******0000", "0a1b2c3d-0000"]);
  assert.equal(transfer.formats.length, 2);
  assert.equal(transfer.description, "SWIFT transfer to Example Housing Cooperative");
  assert.deepEqual([transfer.amount, transfer.fee?.minor, transfer.counterparty?.account], [-40150, 150, "CH9300762011623852957"]);
  assert.deepEqual(reconcile(blob).problems, []);
  assert.throws(() => revolutPdf(input("revolut.pdf", ""), revolutPdfRows(["Surprise: something new"])), /Unread line/);
  assert.throws(() => revolutPdf(input("revolut.pdf", ""), revolutPdfRows(["Reference: Rent February"])), /Repeated Reference/);
  assert.throws(() => revolutCsv(input("account-statement_2026-01-01_2026-01-31_en-us_x.csv",
    `${revolutCsvText}Card Payment,Current,2026-01-09 12:00:00,2026-01-09 12:00:01,Declined Shop,-5.00,0.00,CHF,DECLINED,86.00\n`)), /Unknown Revolut state DECLINED/);
});

test("Kinds and dates are read strictly", () => {
  assert.deepEqual(["Coffee Lab", "Card Delivery Fee", "Commissioni e spese"].map(kindOf), ["payment", "fee", "fee"]);
  assert.throws(() => isoDate("Smarch 2, 2026"), /Invalid date/);
});

test("An Intesa quarterly adds its fields to the live export's movements without new IDs", () => {
  const columns = ["Data", "Operazione", "Dettagli", "Conto o carta", "Contabilizzazione", "Categoria ", "Valuta", "Importo"];
  const row = (date: string, operation: string, detail: string, amount: number, state = "CONTABILIZZATO") =>
    [serial(date), operation, detail, "Conto 1000/00012345", state, "Altre uscite", "EUR", amount];
  const live = intesaXlsx(input("intesa_01_04_2026.xlsx", xlsx([["I movimenti selezionati sono:"], columns,
    row("2026-01-03", "Pagamento Visa Debit", "Pagamento Effettuato Il 03/01/2026 Alle Ore 1200 Mediante La Carta 4000 XXXX XXXX XX00 Presso Bar Centrale Roma", -10),
    row("2026-01-04", "Costo Trasferimento Denaro BANCOMAT Pay", "Bonifico Da Voi Disposto A Favore Di Per L'operazione 0126010100000001", -1),
    row("2026-01-04", "Costo Trasferimento Denaro BANCOMAT Pay", "Bonifico Da Voi Disposto A Favore Di Per L'operazione 0126010100000002", -1),
    row("2026-03-30", "Pagamento Tramite Pos", "Market", -3, "NON CONTABILIZZATO"),
  ])));
  assert.throws(() => intesaXlsx(input("intesa.xlsx", xlsx([columns, row("2026-01-03", "Pagamento Tramite Pos", "Market", -3, "SOSPESO")]))), /Unexpected Intesa row/);
  const quarterly = intesaPdf(input("31-03-2026_Estratto conto trimestrale.pdf", ""), pdf([
    "ESTRATTO CONTO N. 001/2026", "www.intesasanpaolo.com", "IBAN IT0010306901234100000012345",
    "Saldo iniziale al 31.12.2025 +100, 00", "Saldo finale al 31.03.2026 +88, 00", "Dettaglio movimenti del conto corrente.",
    ["05.01.2026|03.01.2026|Pagamento effettuato con carta|10, 00", [23, 94, 162, 410]],
    ["EFFETTUATO IL 03/01/2026 ALLE ORE 12:00 MEDIANTE LA CARTA 4000 XXXX XXXX XX00", [162]], ["PRESSO Bar Centrale", [162]], ["Roma", [162]],
    ["04.01.2026|04.01.2026|Bonifico da Voi disposto a favore di:|1, 00", [23, 94, 162, 410]], ["per l'operazione 0126010100000001", [162]],
    ["04.01.2026|04.01.2026|Bonifico da Voi disposto a favore di:|1, 00", [23, 94, 162, 410]], ["per l'operazione 0126010100000002", [162]],
    "Totali 12, 00",
  ]));
  const before = entries(live), after = entries(merge(live, quarterly));
  assert.equal(before.length, 3, "pending rows are skipped");
  assert.deepEqual(after.map((e) => e.entry), before.map((e) => e.entry));
  const payment = after.find((e) => e.amount === -1000)!;
  assert.deepEqual([payment.dates.started, payment.dates.booked, payment.merchant?.town], ["2026-01-03T12:00", "2026-01-05", "Roma"]);
  for (const fee of after.filter((e) => e.amount === -100)) {
    assert.equal(fee.formats.length, 2);
    assert.equal(fee.counterparty, undefined);
    assert.match(fee.ids!.operation, /^012601010000000[12]$/);
  }
});

test("Wise keeps fee rows as movements and fails on a column it does not know", () => {
  const header = `"TransferWise ID",Date,"Date Time",Amount,Currency,Description,"Payment Reference","Running Balance","Exchange From","Exchange To","Exchange Rate","Payer Name","Payee Name","Payee Account Number",Merchant,"Card Last Four Digits","Card Holder Full Name",Attachment,Note,"Total fees","Exchange To Amount","Transaction Type","Transaction Details Type"`;
  const rows = `TRANSFER-1,05-01-2026,"05-01-2026 10:00:00.000",-100.00,CHF,"Sent money to Example (fee: 1.34 CHF)",,98.66,,,,,Example,CH9300762011623852957,,,,,,1.34,,DEBIT,TRANSFER
FEE-TRANSFER-1,05-01-2026,"05-01-2026 10:00:00.000",-1.34,CHF,"Wise Charges for: TRANSFER-1",,97.32,,,,,,,,,,,,,,DEBIT,FEE`;
  const blob = wiseCsv(input("wise_chf_06_01_2026.csv", `${header}\n${rows}`));
  const fee = entries(blob).find((e) => e.amount === -134)!;
  assert.deepEqual(fee.related, ["TRANSFER-1"]);
  assert.equal(entries(blob).find((e) => e.amount === -10000)!.fee, undefined, "Total fees is not read");
  assert.throws(() => wiseCsv(input("wise.csv", `${header},Mood\n${rows}`)), /Unknown columns: Mood/);
  assert.throws(() => wiseCsv(input("wise.csv", `${header}\n${rows}\n${rows.split("\n")[1].replace(",CHF,", ",EUR,")}`)), /one currency/);
  // An exchange into this balance prints the amount it received as the exchange's target amount.
  const exchanges = `CONVERSION-1,06-01-2026,"06-01-2026 09:00:00.000",95.00,CHF,"Converted 100.00 EUR to 95.00 CHF",,192.32,EUR,CHF,0.95,,,,,,,,,0.00,95.00,CREDIT,CONVERSION
CARD-1,07-01-2026,"07-01-2026 12:00:00.000",-9.50,CHF,"Card transaction of 10.00 EUR issued by Coffee Lab",,182.82,CHF,EUR,1.0526,,,,Coffee Lab,0000,,,,,10.00,DEBIT,CARD`;
  const [card, conversion] = entries(wiseCsv(input("wise_chf_08_01_2026.csv", `${header}\n${exchanges}`)));
  assert.deepEqual([conversion.original, conversion.rate], [undefined, "0.95"]);
  assert.deepEqual([card.original, card.kind], [{ minor: -1000, currency: "EUR" }, "payment"]);
});

test("A UBS card CSV fails on a second currency", () => {
  const header = "sep=;\nAccount number;Card number;Account/Cardholder;Purchase date;Booking text;Sector;Amount;Original currency;Rate;Currency;Debit;Credit;Booked";
  const row = (currency: string, text = "Example Shop  Zurich  CH") => `0000 0000 0000;4000 00XX XXXX 0000;Example Holder;05.01.2026;${text};Shops;12.50;${currency};;${currency};12.50;;06.01.2026`;
  assert.equal(entries(ubsCardCsv(input("ubs.csv", `${header}\n${row("CHF")}`)))[0].merchant?.town, "Zurich");
  // A TWINT payment names the merchant after the wallet.
  assert.deepEqual(entries(ubsCardCsv(input("ubs.csv", `${header}\n${row("CHF", "TWINT  *Example Shop  Zurich  CHE")}`)))[0].merchant,
    { name: "Example Shop", town: "Zurich", country: "CHE", sector: "Shops" });
  assert.throws(() => ubsCardCsv(input("ubs.csv", `${header}\n${row("CHF")}\n${row("EUR")}`)), /one currency/);
  assert.equal(entries(ubsCardCsv(input("ubs.csv", `${header}\n${row("CHF")}\n\n;;;;Total per currency;;;;;;;;Total\n;;;;Total card bookings;;;;;CHF;12.50;0.00;-12.50`))).length, 1);
  // A booked row without a purchase date is unknown, not pending.
  assert.throws(() => ubsCardCsv(input("ubs.csv", `${header}\n${row("CHF").replace("05.01.2026", "")}`)), /Invalid date/);
});


test("statement money parsing rejects malformed separators and unsafe totals", () => {
  assert.equal(minor("CHF -1’200.31"), -120031);
  assert.equal(minor("€1.200,31", ","), 120031);
  for (const amount of ["1.20.1", "12,30.40", "1.00junk", "99999999999999.00"])
    assert.throws(() => minor(amount), /Invalid amount|out of range/);
});


test("a file without movements is refused, since it names no days or account to record", () => {
  assert.throws(() => wiseCsv(input("wise.csv", '"TransferWise ID","Date","Date Time","Amount","Currency","Description"')), /no movements/);
  assert.throws(() => revolutCsv(input("account-statement_2026-01-01_2026-01-31_en-us_x.csv", revolutCsvText.split("\n")[0] + "\n")), /no movements/);
});

test("statements are named after their bank, kind and period, and a renamed Revolut CSV keeps its period", () => {
  const named = ({ documents }: Blob) => Object.values(documents)[0].filename;
  const csv = revolutCsv(input("account-statement_2026-01-01_2026-01-31_en-us_x.csv", revolutCsvText));
  assert.equal(named(csv), "Revolut CHF 2026-01-01 to 2026-01-31.csv");
  assert.deepEqual(Object.values(revolutCsv(input(named(csv), revolutCsvText)).documents)[0].coverage, Object.values(csv.documents)[0].coverage);
  assert.equal(named(revolutPdf(input("x.pdf", ""), revolutPdfRows())), "Revolut CHF 2026-01-01 to 2026-01-31.pdf");
  assert.equal(named(paypalCsv(input("x.csv", paypalText([paypalRow("Pagamento Express Checkout", "EUR", "-5,00", "PAY1")])))), "PayPal activity 2026-11-30 to 2026-11-30.csv");
});

test("a Revolut PDF made on its last day keeps no closing balance, since later movements that day are missing", () => {
  const made = (generated: string, more: Parameters<typeof pdf>[0] = []) => {
    const rows = [...revolutPdfRows(), ...pdf(more)];
    rows[1] = { ...rows[1], text: `Generated on ${generated}`, cells: [{ ...rows[1].cells[0], text: `Generated on ${generated}` }] };
    return Object.keys(revolutPdf(input("revolut.pdf", ""), rows).balances).map((key) => key.split("|")[1]);
  };
  assert.deepEqual(made("Feb 1, 2026"), ["2025-12-31", "2026-01-31"]);
  assert.deepEqual(made("Jan 31, 2026"), ["2025-12-31"]);
  // Nor the balance where two sections meet, which is one from the middle of that day.
  const second: Parameters<typeof pdf>[0] = [["Account (Current Account)|86.00 CHF|0.00 CHF|0.00 CHF|86.00 CHF", [43, 200, 300, 400, 500]],
    ["Account transactions from January 31, 2026 to February 20, 2026", [43]]];
  assert.deepEqual(made("Feb 20, 2026", second), ["2025-12-31"]);
  assert.deepEqual(made("Feb 21, 2026", second), ["2025-12-31", "2026-02-20"]);
});

const paypalHeader = ["Data", "Ora", "Fuso orario", "Descrizione", "Valuta", "Lordo", "Tariffa", "Netto", "Saldo", "Codice transazione",
  "Indirizzo email mittente", "Nome", "Nome banca", "Conto bancario", "Importo per spedizione e imballaggio", "IVA",
  "N. fattura pro-forma", "Codice transazione di riferimento"];
const paypalRow = (description: string, currency: string, net: string, id: string, name = "", related = "") =>
  ["30/11/2026", "12:00:00", "Europe/Berlin", description, currency, net, "0,00", net, "0,00", id, "", name, "", "", "0,00", "", "", related];
const paypalText = (rows: string[][]) => [paypalHeader, ...rows].map((cells) => cells.map((cell) => `"${cell}"`).join(",")).join("\n");

test("a PayPal purchase in another currency counts once, with its conversion paired as an exchange", () => {
  const csv = paypalText([paypalRow("Pagamento Express Checkout", "USD", "-20,00", "PAY1", "Example Software"),
    paypalRow("Conversione di valuta generica", "EUR", "-19,00", "CONV1", "", "PAY1"),
    paypalRow("Conversione di valuta generica", "USD", "20,00", "CONV2", "", "PAY1")]);
  const sources = paypalCsv(input("paypal.csv", csv));
  const ledger = validateLedger({ ...emptyLedger(), sources });
  const [pair] = ledgerTransfers(ledger);
  assert.equal(pair?.confidence, "high");
  const paired = new Set([pair.debitId, pair.creditId]);
  const [purchase, ...others] = allTransactions(ledger).filter((t) => !paired.has(t.id));
  assert.deepEqual([purchase.amount, others.length], [{ minor: -2000, currency: "USD" }, 0]);
  assert.equal(transactionValueIn(purchase, "EUR", []), -1900, "valued at what left the euro balance");
});

test("a movement of nothing is left out of the transactions", () => {
  const sources = paypalCsv(input("paypal.csv", paypalText([paypalRow("Pagamento Express Checkout", "EUR", "-5,00", "PAY1", "Example Shop"),
    paypalRow("Saldo di chiusura", "EUR", "0,00", "ZERO1")])));
  assert.deepEqual(allTransactions(validateLedger({ ...emptyLedger(), sources })).map((t) => t.amount.minor), [-500]);
});

test("a PayPal conversion pairs only with a leg of the same purchase", () => {
  const [a, b] = entries(paypalCsv(input("paypal.csv", paypalText([paypalRow("Conversione di valuta generica", "EUR", "-19,00", "CONV1"),
    paypalRow("Conversione di valuta generica", "USD", "20,00", "CONV2")]))));
  assert.deepEqual([a.original, b.original], [undefined, undefined]);
});

test("a batch of Revolut CSVs for one account all land in it", async () => {
  const month = (m: string) => ({ ...input(`account-statement_2026-${m}-01_2026-${m}-28_en-us_x.csv`,
    `\uFEFF${revolutCsvText.replaceAll("2026-01-", `2026-${m}-`)}`), id: m });
  const results = await parseAll(["01", "02", "03"].map(month));
  assert.deepEqual(results.map(({ result }) => result instanceof Error ? result.message : Object.keys(result.accounts)),
    [["revolut:current:CHF"], ["revolut:current:CHF"], ["revolut:current:CHF"]]);
});

/** A one-page PDF printing each line at its x and descending y. */
function pdfFile(lines: [string, number][]) {
  const text = lines.map(([line, x], i) => `BT /F1 9 Tf ${x} ${780 - i * 12} Td (${line}) Tj ET`).join("\n");
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>",
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>", `<</Length ${text.length}>>\nstream\n${text}\nendstream`];
  let body = "%PDF-1.4\n", xref = "";
  for (const [i, object] of objects.entries()) {
    xref += `${String(body.length).padStart(10, "0")} 00000 n \n`;
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  return strToU8(`${body}xref\n0 6\n0000000000 65535 f \n${xref}trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n${body.length}\n%%EOF\n`);
}

const chfStatement = (iban: string) => pdfFile([["CHF Statement", 43], ["Generated on Feb 1, 2026", 43], [`IBAN ${iban}`, 43],
  ["Account transactions from January 1, 2026 to January 31, 2026", 43]]);

test("a statement is told apart by its content, even without a .pdf name", async () => {
  const [{ result }] = await parseAll([input("statement", chfStatement("CH00NEW"))]);
  assert.deepEqual(result instanceof Error ? result.message : Object.values(result.documents).map(({ format }) => format), ["revolut-pdf"]);
});

test("a Revolut account keeps its place in the ledger when its IBAN changes", async () => {
  const results = await parseAll([input("old", chfStatement("IT00OLD")), input("new", chfStatement("CH00NEW"))]);
  const { accounts } = merge(...results.map(({ result }) => { if (result instanceof Error) throw result; return result; }));
  assert.deepEqual(Object.values(accounts).map(({ id, identifiers }) => [id, identifiers]), [["revolut:current:CHF", ["CH00NEW", "IT00OLD"]]]);
});

test("an Intesa conversion fee is read in cents however the export punctuates it", () => {
  const columns = ["Data", "Operazione", "Dettagli", "Conto o carta", "Contabilizzazione", "Categoria", "Valuta", "Importo"];
  const row = (time: string, fee: string) => [serial("2026-01-03"), "Pagamento Visa Debit",
    `Pagamento Effettuato Il 03/01/2026 Alle Ore ${time} Mediante La Carta 4000 XXXX XXXX XX00 Presso Shop Zurigo Commissione di conversione applicata dal circuito EUR ${fee}`,
    "Conto 1000/00012345", "CONTABILIZZATO", "Altre uscite", "EUR", -10];
  const blob = intesaXlsx(input("intesa.xlsx", xlsx([columns, row("1545", "0,41"), row("1546", "0, 41"), row("1547", "041")])));
  assert.deepEqual(entries(blob).map((e) => e.fee), Array(3).fill({ minor: 41, currency: "EUR" }));
});

test("a UBS account CSV reads ISO dates, kinds, the payee's account and the balances", () => {
  const csv = `Account number:;0000 00000000.00
IBAN:;CH93 0076 2011 6238 5295 7
From:;01.01.2026
Until:;31.01.2026
Opening balance:;500.00
Closing balance:;3487.50
Valued in:;CHF
Numbers of transactions in this period:;2

Trade date;Trade time;Booking date;Value date;Currency;Debit;Credit;Individual amount;Balance;Transaction no.;Description1;Description2;Description3;Footnotes
05.01.2026;10:15:00;05.01.2026;05.01.2026;CHF;-12.50;;;487.50;TX1;"Example Shop;Payment UBS TWINT";;;
25.01.2026;;26.01.2026;25.01.2026;CHF;;3000.00;;3487.50;TX2;"Example Employer AG;Example Street 1;8000 Zurich;CH";salary payment;"Reason for payment: January; Account no. IBAN: CH00 0000 0000 0000 0000 0";
`;
  const blob = ubsCsv(input("ubs.csv", csv));
  const [salary, shop] = entries(blob);
  assert.deepEqual(shop.dates, { started: "2026-01-05T10:15:00", booked: "2026-01-05", value: "2026-01-05" });
  assert.deepEqual([shop.kind, shop.merchant?.name], ["transfer", "Example Shop"]);
  assert.deepEqual([salary.dates.started, salary.kind, salary.reference, salary.counterparty?.account], ["2026-01-25", "transfer", "January", "CH0000000000000000000"]);
  assert.deepEqual(Object.keys(blob.balances), ["ubs:current:CHF|2025-12-31", "ubs:current:CHF|2026-01-31"]);
  assert.deepEqual(reconcile(blob).problems, []);
  assert.deepEqual(validateLedger({ ...emptyLedger(), sources: blob }).sources, blob);
});
