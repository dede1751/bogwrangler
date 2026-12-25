// Seeds a preview copy with a user and three years of made-up payments. preview.sh runs it once, in a copy without private/.
import { existsSync, writeFileSync } from "node:fs";
import { hashPassword } from "../../../../scripts/auth";
import { openSqlite } from "../../../../scripts/ledger-store";
import { addMonths, monthRange } from "../../../../src/core/dates";
import type { Annotation, Ledger, Transaction } from "../../../../src/core/model";
import { allTransactions } from "../../../../src/core/ledger";
import { labelImport } from "../../../../src/core/imports";
import { ensureTrip, labelPayment, savePayeeDefaults } from "../../../../src/core/organize";
import { saveBusiness, savePerson } from "../../../../src/core/people";
import { fxQuote, ledger as makeLedger, movement, statement, withPlaces } from "../../../../tests/fixtures";

if (existsSync("private") || existsSync(".env")) throw new Error("This folder already has a ledger or an .env file. Seed only a fresh preview copy.");

const today = new Date().toLocaleDateString("sv-SE"), last = today.slice(0, 7);
const months = monthRange(addMonths(last, -35), last), period = { from: `${months[0]}-01`, to: today };
const pay = (account: string, currency: string) => (day: string, text: string, amount: number, extra: Partial<Transaction> = {}): Transaction =>
  ({ ...movement(`${account}-${day}-${text}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 64), account, Math.round(amount * 100), currency, "payment"), bookedOn: day, description: text, ...extra });
const chf = pay("main", "CHF"), eur = pay("euro", "EUR");

const main: Transaction[] = [], euro: Transaction[] = [];
months.forEach((month, n) => {
  main.push(
    chf(`${month}-25`, "Employer AG", 6200, { kind: "transfer", counterparty: "Employer AG" }),
    chf(`${month}-01`, "Landlord AG", -1650, { kind: "transfer", counterparty: "Landlord AG" }),
    chf(`${month}-03`, "Phone Co", -29.9),
    chf(`${month}-06`, "Corner Market", -54.2 - n * 2, { town: "Zurich" }),
    chf(`${month}-14`, "Corner Market", -61.55, { town: "Zurich" }),
    chf(`${month}-18`, "Trattoria Demo", -96, { town: "Bern" }),
    ...n % 3 || n > 20 ? [chf(`${month}-11`, "Trattoria Demo", -31 - n, { town: "Zurich" })] : [],
    chf(`${month}-19`, "Ada Lovelace", 48, { kind: "transfer", counterparty: "Ada Lovelace", counterpartyType: "person" }),
    chf(`${month}-20`, "To Revolut", -300, { kind: "transfer", originalAmount: { minor: 27000, currency: "EUR" }, counterpartyAccount: "CH001234567890euro" }),
  );
  euro.push(
    eur(`${month}-20`, "From UBS", 270, { kind: "transfer" }),
    eur(`${month}-22`, n % 4 ? "Libreria Demo" : "Hotel Demo", n % 4 ? -23.4 : -210, { town: n % 4 ? "Milano" : "Roma" }),
  );
});
for (const n of [2, 14, 26]) main.push(chf(`${months[n]}-09`, "Insurance Demo", -540));
const until = (rows: Transaction[]) => rows.filter(({ bookedOn }) => bookedOn <= today);

let ledger: Ledger = withPlaces(makeLedger([
  statement("demo-main", until(main), { accountId: "main", period, opening: 800000 }),
  statement("demo-euro", until(euro), { accountId: "euro", currency: "EUR", source: "revolut", period, opening: 50000 }),
]));
const days = new Set([today, ...allTransactions(ledger).map(({ bookedOn }) => bookedOn)]);
ledger.quotes = [...days].flatMap((day) => [fxQuote("CHF", "EUR", "0.9", day), fxQuote("EUR", "CHF", "1.11", day)]);

const none: Annotation = { category: "", cadence: "once" };
for (const [name, category, cadence, direction] of [
  ["Employer AG", "income:salary", "once", "income"], ["Landlord AG", "expense:rent", "advance", "expense"], ["Phone Co", "expense:phone", "monthly", "expense"],
  ["Corner Market", "expense:groceries", "once", "expense"], ["Trattoria Demo", "expense:eating-out", "once", "expense"], ["Insurance Demo", "expense:insurance", "yearly", "expense"],
] as const) {
  const [next, id] = saveBusiness(ledger, name);
  ledger = savePayeeDefaults(next, id, { expense: none, income: none, [direction]: { category, cadence } });
}
[ledger] = savePerson(ledger, "Ada Lovelace");
let trip: string;
[ledger, trip] = ensureTrip(ledger, "Roma");
for (const hotel of allTransactions(ledger).filter(({ description }) => description === "Hotel Demo").slice(0, 1))
  ledger = labelPayment(ledger, hotel, { category: "expense:holidays", cadence: "once", description: "", trip, month: "" });
// "Libreria Demo" stays uncategorized, so there is something to label.
ledger = labelImport(ledger);

const store = openSqlite("private/users/demo.sqlite");
store.save(0, ledger, ["sources", "quotes", "annotations", "connections", "trips", "places"]);
store.close();
// A made-up login that opens nothing but this copy.
writeFileSync(".env", `BOGWRANGLER_USERS=demo:${await hashPassword("preview-password")}\n`);
console.log(`Seeded ${allTransactions(ledger).length} made-up payments.`);
