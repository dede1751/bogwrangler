import { test } from "node:test";
import assert from "node:assert/strict";
import { balanceValueIn, fetchQuotes, transactionValueIn, valueIn, withRates } from "../src/core/fx";
import { allTransactions } from "../src/core/ledger";
import { fxQuote, ledger as makeLedger, movement, statement } from "./fixtures";

const ledger = () => makeLedger([statement("test", [
  { ...movement("t", "a", 100, "EUR", "payment"), bookedOn: "2024-01-06" },
], { month: "2024-01" })]);
const paymentQuotes = (data: ReturnType<typeof ledger>, target: string) => fetchQuotes(data, target, allTransactions(data));

test("the recorded FX amount takes priority and embedded fees use the same rate", async (t) => {
  const data = ledger();
  const transaction = allTransactions(data)[0];
  transaction.amount.minor = -4000;
  transaction.originalAmount = { minor: 3700, currency: "CHF" };
  const quote = fxQuote("EUR", "CHF", "0.93", transaction.bookedOn);
  assert.equal(transactionValueIn(transaction, "CHF", [quote]), -3700);
  assert.equal(transactionValueIn(transaction, "EUR", []), -4000);
  assert.equal(transactionValueIn(transaction, "USD", [{ ...quote, quote: "USD" }]), -3720);
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("No quote needed"); });
  assert.deepEqual(await paymentQuotes(data, "CHF"), []);
  assert.equal(fetch.mock.callCount(), 0);
  transaction.fee = { minor: 19, currency: "EUR" };
  transaction.amount.minor = -4019;
  assert.equal(transactionValueIn(transaction, "CHF", []), -3718);
  assert.equal(transactionValueIn(transaction, "CHF", [], -19), -18);
});

test("FX batches pair requests, falls back to a prior business day and reuses cache", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (input: string | URL) => {
    const url = new URL(String(input));
    assert.equal(url.searchParams.get("providers"), "ecb");
    assert.equal(url.searchParams.get("base"), "EUR");
    return Response.json([
      { date: "2024-01-05", base: "EUR", quote: "CHF", rate: 0.932 },
      { date: "2024-01-08", base: "EUR", quote: "CHF", rate: 0.94 },
    ]);
  });
  const l = ledger();
  l.quotes = await paymentQuotes(l, "CHF");
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(l.quotes.length, 1);
  assert.ok(l.quotes.every((q) => q.rateDate === "2024-01-05"));
  assert.deepEqual(await paymentQuotes(l, "CHF"), []);
  assert.equal(fetch.mock.callCount(), 1);
});
test("FX never uses future, stale or malformed quotes and surfaces service failures", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch");
  for (const rows of [
    [{ date: "2024-01-08", base: "EUR", quote: "CHF", rate: 0.94 }],
    [{ date: "2023-12-01", base: "EUR", quote: "CHF", rate: 0.94 }],
    [{ date: "2024-01-05", base: "EUR", quote: "CHF", rate: -1 }],
  ]) {
    fetch.mock.mockImplementation(async () => Response.json(rows));
    assert.deepEqual(await paymentQuotes(ledger(), "CHF"), []);
  }
  fetch.mock.mockImplementation(async () => new Response("Unavailable", { status: 503 }));
  await assert.rejects(paymentQuotes(ledger(), "CHF"), /503/);
});
test("unusable cached FX quotes cannot crash reporting and can be refreshed", async (t) => {
  const data = ledger();
  data.quotes = [fxQuote("EUR", "CHF", "1000000000000000000000000", "2024-01-06", "2024-01-05")];
  const amount = allTransactions(data)[0].amount;
  assert.equal(valueIn(amount, "2024-01-06", "CHF", data.quotes), undefined);
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json([{ date: "2024-01-05", base: "EUR", quote: "CHF", rate: 0.932 }]));
  const refreshed = await withRates(data);
  assert.equal(valueIn(amount, "2024-01-06", "CHF", refreshed.quotes), 93);
  fetch.mock.mockImplementation(async () => Response.json([{ date: "2024-01-05", base: "EUR", quote: "CHF", rate: 1e30 }]));
  assert.deepEqual(await paymentQuotes(ledger(), "CHF"), []);
});

test("loading rates covers the latest closing balance on an account with no payments", async (t) => {
  const data = makeLedger([statement("savings", [], { currency: "EUR", opening: 10000 })]);
  const closing = { minor: 10000, currency: "EUR" };
  const request = t.mock.method(globalThis, "fetch", async (url: URL) => {
    assert.equal(url.searchParams.get("to"), "2026-01-31");
    return Response.json([{ date: "2026-01-30", base: "EUR", quote: "CHF", rate: 0.93 }]);
  });
  data.quotes = await fetchQuotes(data, "CHF");
  assert.equal(request.mock.callCount(), 1);
  assert.equal(balanceValueIn(closing, "2026-01-31", "CHF", data.quotes), 9300);
  assert.equal(balanceValueIn(closing, "2026-02-28", "CHF", data.quotes), 9300);
  assert.equal(balanceValueIn(closing, "2026-03-31", "CHF", data.quotes), undefined);
});
