import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { shift, today } from "../src/core/dates";
import { transactionValueIn, valueIn, withRates } from "../src/core/fx";
import type { Ledger } from "../src/core/model";
import { allTransactions } from "../src/core/ledger";
import { validateLedger } from "../src/core/ledger-state";
import { ledger as withFlatRates, movement, statement, type Fixture } from "./fixtures";

const paid = (id: string, currency: string, bookedOn: string) =>
  statement(id, [{ ...movement(id, currency, -10000, currency, "payment"), bookedOn }], { period: { from: bookedOn, to: bookedOn } });
const makeLedger = (statements: Fixture[]) => ({ ...withFlatRates(statements), rates: {} as Ledger["rates"] });
/** A rate service with these days' rates, and the queries it got. */
function service(t: TestContext, days: Record<string, number>) {
  const queries: string[] = [];
  t.mock.method(globalThis, "fetch", async ({ searchParams }: URL) => {
    const [base, quotes, from, providers] = ["base", "quotes", "from", "providers"].map((key) => searchParams.get(key));
    queries.push([base, quotes, from, providers].join(" ").trim());
    return Response.json(Object.entries(days).flatMap(([date, rate]) => date < from! ? [] : quotes!.split(",").map((quote) => ({ date, base, quote, rate }))));
  });
  return queries;
}

test("the recorded amount takes priority and embedded fees use the same rate", () => {
  const data = withFlatRates([statement("test", [movement("t", "a", -4000, "EUR", "payment")])], { EURCHF: 0.93 });
  const transaction = allTransactions(data)[0];
  assert.equal(transactionValueIn(data, transaction, "CHF"), -3720);
  transaction.originalAmount = { minor: 3700, currency: "CHF" };
  assert.equal(transactionValueIn(data, transaction, "CHF"), -3700);
  assert.equal(transactionValueIn(data, transaction, "EUR"), -4000);
  transaction.fee = { minor: 19, currency: "EUR" };
  transaction.amount.minor = -4019;
  assert.equal(transactionValueIn(data, transaction, "CHF"), -3718);
  assert.equal(transactionValueIn(data, transaction, "CHF", -19), -18);
});

test("rates load in one request per currency, to the main currencies only, and fill the days without one", async (t) => {
  const queries = service(t, { "2024-01-05": 0.93, "2024-01-08": 0.94, "2024-01-09": 0.95 });
  const data = await withRates(makeLedger([paid("euros", "EUR", "2024-01-05"), paid("later", "EUR", "2024-01-06"), paid("crowns", "NOK", "2024-01-05"), paid("dirhams", "AED", "2024-01-05")]));
  // The European Central Bank has no dirhams, so theirs come from others.
  assert.deepEqual(queries.sort(), ["AED CHF,EUR 2024-01-05", "EUR CHF 2024-01-05 ecb", "NOK CHF,EUR 2024-01-05 ecb"]);
  assert.deepEqual(data.rates.EUR, { from: "2024-01-05", values: { CHF: [0.93, 0.93, 0.93, 0.94, 0.95] } });
  validateLedger(data);
  const worth = (day: string, target = "CHF") => valueIn(data, { minor: 10000, currency: "EUR" }, day, target);
  // Days outside the known ones use the nearest; other targets go through the first main currency.
  assert.deepEqual([worth("2024-01-07"), worth("2024-01-08"), worth("2024-06-01"), worth("2023-01-01"), worth("2024-01-08", "NOK")], [9300, 9400, 9500, 9300, 10000]);
});

test("a start on a day without rates takes the last business day's", async (t) => {
  const data = makeLedger([paid("euros", "EUR", "2024-01-06")]);
  t.mock.method(globalThis, "fetch", async () => Response.json([{ date: "2024-01-05", quote: "CHF", rate: 0.93 }, { date: "2024-01-08", quote: "CHF", rate: 0.94 }]));
  assert.deepEqual((await withRates(data)).rates.EUR, { from: "2024-01-06", values: { CHF: [0.93, 0.93, 0.94] } });
});

test("known rates are continued, and loaded again only for an earlier payment or another main currency", async (t) => {
  const queries = service(t, { "2024-01-05": 0.93, "2024-01-08": 0.94, "2024-01-09": 0.95 });
  const data = makeLedger([paid("euros", "EUR", "2024-01-08")]);
  data.rates = { EUR: { from: "2024-01-05", values: { CHF: [0.9, 0.9, 0.9, 0.9] } }, USD: { from: "2024-01-05", values: { CHF: [1] } } };
  assert.deepEqual((await withRates(data)).rates, { EUR: { from: "2024-01-05", values: { CHF: [0.9, 0.9, 0.9, 0.94, 0.95] } } });
  await withRates({ ...data, rates: { EUR: { from: "2024-01-09", values: { CHF: [0.9] } } } });
  await withRates({ ...data, currencies: ["CHF", "EUR", "USD"] });
  assert.deepEqual(queries, ["EUR CHF 2024-01-08 ecb", "EUR CHF 2024-01-08 ecb", "EUR CHF,USD 2024-01-08 ecb"]);
});

test("rates reach an account without payments, and a failing service saves nothing", async (t) => {
  const queries = service(t, { "2026-01-02": 0.93 });
  await withRates(makeLedger([statement("savings", [], { currency: "EUR", opening: 10000 })]));
  assert.deepEqual(queries, ["EUR CHF 2026-01-01 ecb"]);
  t.mock.method(globalThis, "fetch", async () => new Response("Unavailable", { status: 503 }));
  await assert.rejects(withRates(makeLedger([paid("euros", "EUR", shift(today(), -1))])), /nothing was saved/);
});
