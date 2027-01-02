import { test } from "node:test";
import assert from "node:assert/strict";
import { statementPlan } from "../src/core/statements";
import { merge, type Blob, type Format } from "../src/core/sources";
import { sourcesPage } from "../src/ui/sources";
import { ledger, movement, statement } from "./fixtures";

const paid = (id: string, accountId: string, currency: string, bookedOn: string) => ({ ...movement(id, accountId, -500, currency, "payment"), bookedOn });
/** One file of a format, listing an account's payments over a period. */
function file(format: Format, account: string, from: string, to: string, days: string[]) {
  const source = account.split(":")[0] as "revolut", currency = account.split(":")[2];
  const { sources } = ledger([statement(`${format}:${account}:${to}`, days.map((day) => paid(`${account}${day}`, account, currency, day)), { source, accountId: account, currency, period: { from, to } })]);
  for (const document of Object.values(sources.documents)) document.format = format;
  return sources;
}
const withFiles = (...files: Blob[]) => ({ ...ledger([]), sources: merge(...files) });
const chf = "revolut:current:CHF", usd = "revolut:current:USD", wallet = "paypal:wallet:EUR";

test("Revolut needs both files for each currency used in the quarter that ended", () => {
  const csv = file("revolut-csv", chf, "2026-07-01", "2026-12-20", ["2026-08-01", "2026-11-02"]);
  const old = file("revolut-csv", usd, "2023-01-01", "2025-12-31", ["2024-02-01"]);
  const connection = file("revolut-api", chf, "2026-12-21", "2027-01-04", ["2026-12-28"]);
  const pdf = (to: string) => file("revolut-pdf", chf, "2026-07-01", to, []);
  const partial = withFiles(csv, old, connection, pdf("2026-12-20"));
  assert.deepEqual(statementPlan(partial, "revolut", "2026-12-23"),
    { every: "quarter", from: "2026-10-01", to: "2026-12-31", due: false, files: ["CSV and PDF for CHF"] });
  assert.equal(statementPlan(partial, "revolut", "2027-01-05")!.due, true);
  // One of the two files is still behind.
  const complete = file("revolut-csv", chf, "2026-07-01", "2026-12-31", ["2026-12-28"]);
  assert.deepEqual(statementPlan(withFiles(complete, pdf("2026-09-30")), "revolut", "2027-01-05")!.from, "2026-10-01");
  const { due, from } = statementPlan(withFiles(complete, pdf("2026-12-31")), "revolut", "2027-01-05")!;
  assert.deepEqual([due, from], [false, "2027-01-01"]);
});

test("a currency without movements since its last files needs no new ones, once something covers the rest of the quarter", () => {
  const files = [file("revolut-csv", chf, "2026-07-01", "2026-12-20", ["2026-11-02"]), file("revolut-pdf", chf, "2026-07-01", "2026-12-20", [])];
  const due = (...more: Blob[]) => statementPlan(withFiles(...files, ...more), "revolut", "2027-01-05")!.due;
  assert.equal(due(), true);
  assert.equal(due(file("revolut-api", chf, "2026-12-21", "2027-01-04", [])), false);
  const euro = file("revolut-api", "revolut:current:EUR", "2026-10-01", "2027-01-04", ["2026-12-28"]);
  assert.deepEqual(statementPlan(withFiles(...files, euro, file("revolut-api", chf, "2026-12-21", "2027-01-04", [])), "revolut", "2027-01-05")!.files, ["CSV and PDF for EUR"]);
  assert.equal(due(file("revolut-api", usd, "2026-12-21", "2027-01-04", [])), true, "another currency says nothing about this one");
});

test("a PayPal export ends at its last payment, so it is complete unless the bank connection has a later one", () => {
  const csv = file("paypal-csv", wallet, "2026-10-05", "2026-12-15", ["2026-12-15"]);
  assert.equal(statementPlan(withFiles(csv), "paypal", "2027-01-05")!.due, false);
  assert.equal(statementPlan(withFiles(csv, file("paypal-api", wallet, "2026-12-01", "2027-01-04", ["2026-12-30"])), "paypal", "2027-01-05")!.due, true);
});

test("UBS is due a month after its last account export, and a bank without a routine never is", () => {
  const ubs = withFiles(file("ubs-csv", "ubs:current:CHF", "2026-01-01", "2026-11-30", ["2026-11-02"]));
  assert.deepEqual([statementPlan(ubs, "ubs", "2026-12-23")!.due, statementPlan(ubs, "ubs", "2026-12-30")!.due], [false, true]);
  assert.equal(statementPlan(ubs, "ubs", "2026-12-23")!.from, "2026-12-01");
  assert.equal(statementPlan(withFiles(), "intesa", "2026-12-23")!.due, true);
  assert.equal(statementPlan(ubs, "wise", "2026-12-23"), undefined);
});

test("a Revolut PDF shares its CSV's row though it leaves out the days without movements", () => {
  const sek = "revolut:current:SEK";
  const page = (from: string, to: string, ...more: Blob[]) => {
    const data = withFiles(...more, file("revolut-csv", sek, "2024-01-01", "2026-11-30", ["2026-05-10"]), file("revolut-pdf", sek, from, to, []),
      file("revolut-csv", chf, "2026-01-01", "2026-12-20", []), file("revolut-pdf", chf, "2026-01-01", "2026-12-20", []));
    for (const document of Object.values(data.sources.documents)) {
      const [{ account, from, to }] = document.coverage;
      document.filename = `Revolut ${account.slice(-3)} ${from} to ${to}.${document.format.slice(8)}`;
    }
    const html = sourcesPage(data, { ready: true, logins: {} }, [], 0, "revolut", false, "2026-12-24");
    return [...html.matchAll(/<li><div>(\w+)<small>(\S+ to \S+)<\/small><\/div><span class="file-links">(.*?)<\/span><\/li>/g)]
      .map(([, title, days, files]) => [title, days, files.replace(/<[^>]+>/g, " ").trim().replace(/\s+/g, " ")]);
  };
  const both = ["CHF", "2026-01-01 to 2026-12-20", "CSV PDF"];
  assert.deepEqual(page("2026-01-31", "2026-11-30"), [both, ["SEK", "2024-01-01 to 2026-11-30", "CSV PDF"]]);
  // A PDF that misses a day with a payment is another statement.
  assert.deepEqual(page("2026-08-01", "2026-11-30").length, 3);
  // A payment that only an older file lists doesn't keep a CSV and its PDF apart.
  const older = file("revolut-csv", sek, "2024-01-01", "2024-02-20", ["2024-02-10"]);
  assert.deepEqual(page("2026-01-31", "2026-11-30", older).slice(0, 2), [both, ["SEK", "2024-01-01 to 2026-11-30", "CSV PDF"]]);
});

test("the Sources page marks what is due, and offers the files it kept for download", () => {
  const data = withFiles(file("intesa-pdf", "intesa:1:EUR", "2026-07-01", "2026-09-30", ["2026-08-01"]), file("wise-csv", "wise:balance:CHF", "2024-01-01", "2025-01-01", ["2024-05-01"]));
  const id = "intesa-pdf:intesa:1:EUR:2026-09-30";
  data.sources.documents[id].filename = "Intesa quarterly 2026-07-01 to 2026-09-30.pdf";
  const page = (files: string[], today: string) => sourcesPage(data, { ready: true, logins: {} }, files, 3, "intesa", false, today);
  const due = page([id], "2027-01-05");
  assert.match(due, /Intesa Sanpaolo<span class="tag">Import due<\/span>/);
  assert.match(due, /Quarterly statement PDF<small>2026-10-01 to 2026-12-31<\/small>/);
  assert.match(due, /Quarterly<small>2026-07-01 to 2026-09-30<\/small>.+href="\/api\/files\/intesa-pdf:[^>]+>PDF<\/a>/);
  assert.match(due, /3 new payments[\s\S]+Label them/);
  const later = page([], "2026-12-23");
  assert.doesNotMatch(later, /Intesa Sanpaolo<span class="tag/);
  assert.doesNotMatch(later, /\/api\/files/);
});
