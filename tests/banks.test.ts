import { test } from "node:test";
import assert from "node:assert/strict";
import { withRates } from "./fixtures";
import { generateKeyPairSync } from "node:crypto";
import { register } from "@prometheus-io/client";
import { BankError, createBanks, type BankState } from "../scripts/banks";
import { daysLeft } from "../src/core/banks";
import { allTransactions, balanceOn, sourceIssues } from "../src/core/ledger";
import { transactionValueIn } from "../src/core/fx";
import { validateLedger } from "../src/core/ledger-state";
import { emptyLedger, type Ledger } from "../src/core/model";
import { accounts, addStatements, balances, emptyBlob, entries, removeLastImport, type Blob } from "../src/core/sources";
import { addFeed, type ApiTransaction, type Feed } from "../src/sources/enablebanking";
import { parse } from "../src/sources";
import { activityTransactions, type AppState } from "../src/ui/view";

const iban = "IT60X0306909606100000012345";
const row = (entry_reference: string, amount: string, day: string, more: Partial<ApiTransaction> = {}, currency = "EUR"): ApiTransaction => ({
  entry_reference, transaction_amount: { currency, amount: amount.replace("-", "") }, credit_debit_indicator: amount.startsWith("-") ? "DBIT" : "CRDT",
  status: "BOOK", booking_date: day, value_date: day, ...more,
});
const feed = (bank: Feed["bank"], transactions: ApiTransaction[], more: Partial<Feed> = {}): Feed => ({ bank, day: "2026-12-22", transactions, balances: [], ...more });
const balance = (amount: string, balance_type: string) => [{ balance_type, balance_amount: { currency: "EUR", amount } }];
const withSources = (sources: Blob): Ledger => validateLedger(withRates({ ...emptyLedger(), currencies: ["CHF"], sources }, { EURCHF: 0.92 }));
const file = (filename: string, text: string) => parse({ filename, id: filename, bytes: new TextEncoder().encode(text) });

test("an Intesa feed reads the statements' words, grows without duplicates, and gives yesterday's balance", () => {
  const card = row("a", "-8.5", "2026-12-20", { remittance_information: ["PAGAM. TRAMITE POS Pagamento su POS BAR CENTRALE 18/12-12:00 - Carta n.4000 XXXX XXXX XX00"] });
  const visa = row("b", "-20", "2026-12-21", { value_date: "2026-12-19", remittance_information: ["PAGAMENTO POS EFFETTUATO IL 19/12/2026 ALLE ORE 12:00 MEDIANTE LA CARTA 4000 XXXX XXXX XX00 PRESSO LIBRERIA ESEMPIO ROMA"] });
  const cut = row("c", "50", "2026-12-22", { remittance_information: ["ACCR. BEU COD.DISP.: 0126000000000001 CASH Rimborso spese Bonifico a vostro favore disposto da: MITT.: MARIO ROSSI"] });
  const fee = row("d", "-1", "2026-12-22", { remittance_information: ["COMM. INVIO B.PAY addebito a favore di: per l'operazione 0126000000000001"] });
  const once = addFeed(emptyBlob(), feed("intesa", [card, visa, cut, fee, row("p", "-9", "2026-12-22", { status: "PDNG" })], { iban, balances: balance("120.50", "CLBD") }));
  const ledger = withSources(once);
  assert.deepEqual(allTransactions(ledger).map((t) => [t.amount.minor, t.kind, t.counterparty, t.paidOn ?? t.valuedOn]).sort(), [
    [-100, "fee", undefined, "2026-12-22"], [-2000, "payment", "LIBRERIA ESEMPIO ROMA", "2026-12-19"],
    [-850, "payment", "BAR CENTRALE", "2026-12-18"], [5000, "transfer", "MARIO ROSSI", "2026-12-22"]].sort());
  // Today's 49.00 is taken off the balance now; pending payments are no part of a booked balance.
  assert.equal(balanceOn(ledger, [...accounts(once).keys()][0], "2026-12-21"), 7150);
  assert.deepEqual(addFeed(once, feed("intesa", [card, visa, cut, fee], { iban, balances: balance("120.50", "CLBD") })), once);
  const later = addFeed(once, feed("intesa", [{ ...fee, remittance_information: ["COMM. INVIO B.PAY corretta"] }, row("e", "-3", "2026-12-23")], { iban, since: "2026-12-09", day: "2026-12-23" }));
  assert.equal(entries(later).length, 5);
  assert.ok(entries(once).every(({ entry }) => entries(later).some((e) => e.entry === entry)));
  assert.deepEqual(Object.values(later.documents)[0].coverage.map(({ from, to }) => [from, to]), [["2026-12-09", "2026-12-23"]]);
  assert.deepEqual(sourceIssues(withSources(later)), { collisions: [], gaps: [], balances: [], orphans: [] });
});

const paypalCsv = (...rows: string[]) => `"Data","Ora","Fuso orario","Descrizione","Valuta","Lordo","Tariffa","Netto","Saldo","Codice transazione","Indirizzo email mittente","Nome","Nome banca","Conto bancario","Importo per spedizione e imballaggio","IVA","N. fattura pro-forma","Codice transazione di riferimento"\n${rows.join("\n")}`;
const paypalRow = (day: string, code: string) => `"${day}","00:10:00","CET","Pagamento Express Checkout","EUR","-7,00","0,00","-7,00","0,00","${code}","shop@example.com","Example Shop","","","0,00","0,00","",""`;

test("a PayPal payment is one entry whether the feed or the CSV comes first, though their dates differ by a day", async () => {
  const csv = await file("paypal.csv", paypalCsv(paypalRow("20/12/2026", "CODE1")));
  const fetched = feed("paypal", [row("CODE1", "-7.00", "", { booking_date: null, value_date: null, transaction_date: "2026-12-19", creditor: { name: "Example Shop" } })]);
  const csvFirst = addFeed(csv, fetched), feedOnly = addFeed(emptyBlob(), fetched), feedFirst = addStatements(feedOnly, [csv]);
  for (const [sources, first] of [[csvFirst, csv], [feedFirst, feedOnly], [addFeed(feedFirst, fetched), feedOnly]]) {
    const [payment, ...others] = allTransactions(withSources(sources));
    assert.deepEqual([payment.id, payment.paidOn, payment.counterparty, others.length], [entries(first)[0].entry, "2026-12-20", "Example Shop", 0]);
  }
});

const revolutCsv = (...rows: string[]) => `Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance\n${rows.join("\n")}`;

test("statements outrank a Revolut feed, whichever comes first", async () => {
  const name = "account-statement_2026-12-01_2026-12-20_en-us_x.csv";
  const csv = await file(name, revolutCsv("Card Payment,Current,2026-12-20 09:00:00,2026-12-20 10:00:00,Example Shop,-5.00,0.00,EUR,COMPLETED,95.00"));
  const card = (reference: string, amount: string, day: string, status = "BOOK") => row(reference, amount, day, { status, bank_transaction_code: { code: "CARD_PAYMENT" }, remittance_information: ["Example Shop"] });
  const sources = addFeed(csv, feed("revolut", [card("old", "-1", "2026-12-05"), card("same", "-5", "2026-12-20"), card("evening", "-7", "2026-12-20"),
    card("new", "-7", "2026-12-21"), card("twin", "-7", "2026-12-21"), card("pending", "-2", "2026-12-22", "PDNG"),
    row("transfer", "10", "2026-12-21", { bank_transaction_code: { code: "TRANSFER" }, remittance_information: ["Dinner"], debtor: { name: "Alex Example" }, debtor_account: { iban } })],
  { iban: "LT000000000000000001", balances: balance("82.00", "ITAV") }));
  const ledger = withSources(sources), [account] = accounts(sources).values();
  assert.deepEqual(allTransactions(ledger).map((t) => t.amount.minor).sort((a, b) => a - b), [-700, -700, -700, -500, 1000]);
  const transfer = allTransactions(ledger).find((t) => t.amount.minor > 0)!;
  assert.deepEqual([transfer.description, transfer.counterparty, transfer.counterpartyAccount, transfer.reference], ["Transfer from Alex Example", "Alex Example", iban, "Dinner"]);
  assert.deepEqual([account.id, account.identifiers], ["revolut:current:EUR", ["LT000000000000000001"]]);
  // An available balance already leaves out the pending 2.00.
  assert.equal(balanceOn(ledger, account.id, "2026-12-21"), 8400);
  assert.deepEqual(entries(addStatements(sources, [csv])).length, entries(sources).length);

  // The next statement settles one -7.00 the day after, prints the town, and never lists the other two or the transfer.
  const january = await file("account-statement_2026-12-15_2026-12-31_en-us_x.csv",
    revolutCsv("Card Payment,Current,2026-12-21 09:00:00,2026-12-22 10:00:00,Example Shop,-7.00,0.00,EUR,COMPLETED,88.00"));
  const id = (reference: string) => entries(sources).find((e) => e.seen.some(({ position }) => position === reference))!.entry;
  const joined = addStatements(sources, [january], new Set([id("transfer")]));
  const shown = allTransactions(withSources(joined));
  assert.deepEqual(shown.map((t) => t.amount.minor).sort((a, b) => a - b), [-700, -500, 1000], "an edited payment stays, for you to check");
  const settled = shown.find((t) => t.amount.minor === -700)!;
  assert.deepEqual([["new", "twin", "evening"].map(id).includes(settled.id), settled.paidOn, settled.bookedOn], [true, "2026-12-21", "2026-12-22"]);
  assert.deepEqual(sourceIssues(withSources(joined)).gaps.map(({ entry }) => entry.entry), [id("transfer")]);
  assert.deepEqual(entries(removeLastImport(joined)), entries(sources), "undoing it brings back what it left out");
  // The bank still sends the payments the statement dropped, but they stay out.
  const again = addFeed(joined, feed("revolut", [card("new", "-7", "2026-12-21"), card("twin", "-7", "2026-12-21"), card("late", "-4", "2027-01-02")], { iban, since: "2026-12-20", day: "2027-01-03" }));
  assert.deepEqual(allTransactions(withSources(again)).map((t) => t.amount.minor).sort((a, b) => a - b), [-700, -500, -400, 1000]);
});

test("undoing an import keeps what the bank sent since", async () => {
  const csv = await file("paypal.csv", paypalCsv(paypalRow("20/12/2026", "CODE1")));
  const intesa = (reference: string) => feed("intesa", [row(reference, "-3", "2026-12-20", { remittance_information: [`PAGAMENTO ${reference}`] })], { iban, balances: balance("5", "CLBD") });
  const before = addFeed(emptyBlob(), intesa("a"));
  const now = addFeed(addStatements(before, [csv]), intesa("b"));
  const undone = withSources(removeLastImport(now)).sources;
  assert.equal(entries(undone).length, 2);
  assert.deepEqual(balances(undone), balances(now));
  assert.deepEqual([Object.keys(undone.documents).length, accounts(undone).size], [1, 1]);
});

const pem = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", callback = "https://finance.example/api/banks/callback";

/** Bank connections against a scripted Enable Banking, with a clock the test moves. */
function connections() {
  const env = {
    now: Date.parse("2026-12-22T08:00:00Z"), state: undefined as BankState | undefined, sources: emptyBlob(), calls: [] as string[], browsers: [] as (string | undefined)[],
    fail: undefined as string | undefined, app: { environment: "PRODUCTION", active: true, redirect_urls: [callback] },
    accounts: [{ uid: "account", account_id: { iban } }] as { uid: string; account_id: { iban: string } }[],
  };
  const banks = createBanks({
    load: () => env.state && structuredClone(env.state), store: (state) => { env.state = structuredClone(state); }, callback, now: () => env.now,
    save: async (change) => { env.sources = change(env.sources); },
    async call(_, method, path, body: any, browser) {
      env.calls.push(`${method} ${path}`);
      if (path === "/application") return env.app;
      if (path === "/auth") return { url: `https://bank.example/?state=${body.state}` };
      if (path === "/sessions") return { session_id: `session-${body.code}`, accounts: env.accounts, access: { valid_until: new Date(env.now + 180 * 864e5).toISOString() } };
      if (method === "DELETE") return {};
      env.browsers.push(browser);
      if (env.fail) throw new BankError("The bank refused.", env.fail);
      if (path.endsWith("/balances")) return { balances: balance("10", "CLBD") };
      return path.includes("continuation_key") ? { transactions: [row("b", "-2", "2026-12-21")] } : { transactions: [row("a", "-1", "2026-12-20")], continuation_key: "next" };
    },
  });
  const login = async (code = "code") => {
    const url = await banks.connect("intesa");
    await banks.finish(`?code=${code}&state=${new URL(url).searchParams.get("state")}`, "Browser");
    await new Promise((resolve) => setImmediate(resolve));
    await banks.refresh("intesa");
    return url;
  };
  return { env, banks, login, intesa: () => banks.status().logins.intesa! };
}

test("setup accepts only the key of an active production app that returns here", async () => {
  const { env, banks } = connections();
  const refused = (name: string, key: string, message: RegExp) => assert.rejects(banks.setup(name, key), (error: BankError) => message.test(error.message));
  await refused("key.pem", pem, /Keep the key file's name/);
  await refused(`${id}.pem`, "nonsense", /not an Enable Banking key/);
  env.app = { ...env.app, environment: "SANDBOX" };
  await refused(`${id}.pem`, pem, /sandbox/);
  env.app = { environment: "PRODUCTION", active: true, redirect_urls: [] };
  await refused(`${id}.pem`, pem, /Add https:\/\/finance\.example\/api\/banks\/callback/);
  env.app = { environment: "PRODUCTION", active: false, redirect_urls: [callback] };
  await refused(`${id}.pem`, pem, /not active yet/);
  assert.equal(banks.status().ready, false);
  await assert.rejects(banks.connect("intesa"), /Set up Enable Banking first/);
  env.app = { ...env.app, active: true };
  await banks.setup(`${id} (1).pem`, pem);
  assert.equal(banks.status().ready, true);
  assert.ok(!JSON.stringify(banks.status()).includes("PRIVATE"));
});

test("a bank login works once, fetches every page, and is due again after 4 hours", async () => {
  const { env, banks, login, intesa } = connections();
  await banks.setup(`${id}.pem`, pem);
  const url = await login();
  assert.equal(entries(env.sources).length, 2);
  assert.match(env.calls.find((call) => call.includes("/transactions"))!, /strategy=longest/);
  assert.deepEqual([intesa().error, daysLeft(intesa(), env.now)], [undefined, 180]);
  await assert.rejects(banks.finish(`?code=again&state=${new URL(url).searchParams.get("state")}`), /already used/);
  await assert.rejects(banks.finish("?code=code&state=__proto__"), /already used/);

  env.calls = []; env.browsers = [];
  await banks.fetchDue();
  assert.equal(env.calls.length, 0);
  env.now += 4 * 36e5;
  // Two requests at once share one fetch, and both wait for it.
  await Promise.all([banks.fetchDue(), banks.fetchDue()]);
  assert.equal(env.calls.filter((call) => call.includes("/balances")).length, 1);
  assert.match(env.calls[0], /date_from=2026-12-08/);
  assert.ok(env.browsers.every((browser) => browser === undefined));
  assert.equal(entries(env.sources).length, 2);
});

test("a refused login says why, and an unlinked account asks to be linked", async () => {
  const { env, banks } = connections();
  await banks.setup(`${id}.pem`, pem);
  const state = async () => new URL(await banks.connect("intesa")).searchParams.get("state");
  await assert.rejects(banks.finish(`?error=access_denied&error_description=Cancelled&state=${await state()}`), /didn't finish the login: Cancelled/);
  env.accounts = [];
  await assert.rejects(banks.finish(`?code=code&state=${await state()}`), /None of your Intesa Sanpaolo accounts is linked/);
  const late = await state();
  env.now += 36e5;
  await assert.rejects(banks.finish(`?code=code&state=${late}`), /took too long/);
  assert.deepEqual(banks.status().logins, {});
});

test("a failed fetch waits like any other, and an ended login stops them until you log in again", async () => {
  const { env, banks, login, intesa } = connections();
  await banks.setup(`${id}.pem`, pem);
  register.resetMetrics();
  await login();
  env.fail = "ASPSP_ERROR";
  env.now += 4 * 36e5;
  await banks.fetchDue();
  assert.equal(intesa().error, "The bank refused.");
  assert.match(await register.metrics(), /bank_fetches_total\{status="success"\} 2\nbogwrangler_bank_fetches_total\{status="error"\} 1\n/);
  env.calls.length = 0;
  await banks.fetchDue();
  assert.equal(env.calls.length, 0);
  env.fail = "EXPIRED_SESSION";
  await banks.refresh("intesa");
  assert.equal(daysLeft(intesa(), env.now), 0);
  env.fail = undefined; env.calls.length = 0;
  env.now += 7 * 864e5;
  await banks.fetchDue();
  assert.equal(env.calls.length, 0);
  await login("renewed");
  assert.deepEqual([daysLeft(intesa(), env.now), intesa().error, entries(env.sources).length], [180, undefined, 2]);
  await banks.disconnect("intesa");
  assert.ok(env.calls.includes("DELETE /sessions/session-renewed"));
  assert.equal(entries(env.sources).length, 2);
});

test("a card payment in the reporting currency counts what you paid, from the bank's own rate", () => {
  const paid = (rate: string) => withSources(addFeed(emptyBlob(), feed("revolut", [row("a", "-20.00", "2026-12-21", { bank_transaction_code: { code: "CARD_PAYMENT" },
    remittance_information: ["Example Shop"], exchange_rate: { exchange_rate: rate } })])));
  const value = (rate: string) => transactionValueIn(paid(rate), allTransactions(paid(rate))[0], "CHF");
  assert.equal(value("0.9123456789012345"), -1824);
  assert.equal(value("1.1712"), -1840); // paid in some other currency
});

test("the new filter shows only what a bank connection added and nobody labelled", async () => {
  const csv = await file("paypal.csv", paypalCsv(paypalRow("20/11/2026", "OLD")));
  const paypal = (code: string) => row(code, "-7.00", "", { booking_date: null, value_date: null, transaction_date: "2026-12-19", creditor: { name: "Example Shop" } });
  const ledger = withSources(addFeed(csv, feed("paypal", [paypal("OLD"), paypal("NEW"), paypal("DONE")])));
  const id = (code: string) => allTransactions(ledger).find((t) => t.reference === code)!.id;
  ledger.annotations = { [id("DONE")]: { category: "expense:gifts", cadence: "once" } };
  const show = (categoryFilter: string) => activityTransactions({ ledger, period: "", source: "", query: "", categoryFilter } as AppState).map((t) => t.id);
  assert.deepEqual(show("new"), [id("NEW")]);
  assert.equal(show("uncategorized").length, 2);
});
