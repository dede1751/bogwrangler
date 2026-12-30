import assert from "node:assert/strict";
import { test } from "node:test";
import { isCommercialRefund, expenseContributions, identifyPeople, removeRepayment, repaidPurchases, savePerson, setPayee, tripExpenses, unlinkedAmount } from "../src/core/people";
import { linkMatches, linkPayments, linkTrip, suggestedLinkType, tripMatches } from "../src/core/links";
import { ensureTrip, removeTrip } from "../src/core/organize";
import { holidayTrips, sharedRows } from "../src/core/insights";
import { cashFlows } from "../src/core/flows";
import { monthPeriod } from "../src/core/period";
import { sharedExpenses } from "../src/ui/dashboard";
import { allTransactions, linksOf, transactionById } from "../src/core/ledger";
import { validateLedger } from "../src/core/ledger-state";
import { removeCategory } from "../src/core/categories";
import { merge } from "../src/core/sources";
import { decideTransfer, internalTransactionIds, ledgerTransfers, linkTransfer } from "../src/core/transfers";
import { linkDialog } from "../src/ui/links";
import { blob, ledger, movement, statement, withRates } from "./fixtures";

const on = (bookedOn: string, row: ReturnType<typeof movement>, counterparty?: string) =>
  ({ ...row, bookedOn, ...(counterparty && { counterparty, counterpartyType: "person" as const }) });

function fixture() {
  const dinner = { ...on("2026-01-05", movement("dinner", "bank", -10000, "CHF", "payment")), counterparty: "Restaurant" };
  const alice = on("2026-01-08", movement("alice", "bank", 5000, "CHF", "payment"), "Alice Smith");
  const salary = on("2026-01-25", movement("salary", "bank", 500000, "CHF", "payment"));
  const shoes = { ...on("2026-01-10", movement("shoes", "bank", -8000, "CHF", "payment")), counterparty: "Shoe Shop" };
  const returned = { ...on("2026-01-20", movement("returned", "bank", 8000, "CHF", "payment")), counterparty: "Shoe Shop" };
  return identifyPeople(ledger([statement("bank", [dinner, alice, shoes, returned, salary])]));
}

test("link matches rank the likely payment first and explain why", () => {
  const data = fixture();
  const ids = (from: string, type: Parameters<typeof linkMatches>[2]) => linkMatches(data, from, type).map(({ transaction }) => transaction.id);
  // Only receipts from a person can pay back a purchase.
  assert.deepEqual(ids("dinner", "repayment"), ["alice"]);
  assert.deepEqual(linkMatches(data, "dinner", "repayment")[0].reasons, ["3 days later", "half the amount"]);
  assert.deepEqual(ids("returned", "refund")[0], "shoes");
  assert.deepEqual(linkMatches(data, "returned", "refund")[0].reasons, ["10 days earlier", "same amount", "same payee"]);
  // Transfers only look a week either way.
  assert.deepEqual(ids("shoes", "transfer"), []);
  assert.deepEqual(linkMatches(data, "shoes", "transfer", true).map(({ transaction }) => transaction.id), ["returned"]);
  assert.equal(suggestedLinkType(data, transactionById(data, "alice")!), "repayment");
});

test("repayment matches learn from purchases already shared", async () => {
  const market = (id: string, bookedOn: string, minor: number) => ({ ...on(bookedOn, movement(id, "bank", minor, "CHF", "payment")), counterparty: "Market" });
  const earlier = market("earlier", "2026-01-10", -4000);
  const groceries = market("groceries", "2026-02-01", -12000);
  const coffee = { ...on("2026-02-19", movement("coffee", "bank", -3500, "CHF", "payment")), counterparty: "Cafe" };
  const rows = [earlier, groceries, coffee,
    on("2026-01-11", movement("carol-earlier", "bank", 2000, "CHF", "payment"), "Carol Example"),
    on("2026-02-03", movement("bob", "bank", 3000, "CHF", "payment"), "Bob Example"),
    on("2026-02-20", movement("carol", "bank", 3000, "CHF", "payment"), "Carol Example"),
    on("2026-02-21", movement("dave", "bank", 10000, "CHF", "payment"), "Dave Example")];
  let data = identifyPeople(ledger([statement("bank", rows)]));
  data.payees = { ...data.payees, "business:1": { name: "Market", aliases: [] } };
  data = linkPayments(data, "carol-earlier", "earlier", "repayment");
  data = linkPayments(data, "bob", "groceries", "repayment");
  // Weeks later, a share like Bob's of a purchase Carol paid back at before beats a purchase the day before.
  const [best, next] = linkMatches(data, "carol", "repayment");
  assert.deepEqual([best.transaction.id, next.transaction.id], ["groceries", "coffee"]);
  assert.deepEqual(best.reasons.slice(1), ["a 1/4 share", "others paid back a share", "the same share as another", "they paid back here before"]);
  // More than what is left to pay back can cover it along with others, but is never a best match for it alone.
  assert.ok(linkMatches(data, "dave", "repayment").find(({ transaction }) => transaction.id === "groceries")!.score < 3);
});

test("linked receipts leave the picker and a commercial refund cannot become a repayment", async () => {
  const data = fixture();
  let next = linkPayments(data, "dinner", "alice", "repayment");
  next = linkPayments(next, "returned", "shoes", "refund");
  const returned = transactionById(next, "returned")!;
  assert.ok(isCommercialRefund(next, returned));
  assert.throws(() => linkPayments(next, "dinner", "returned", "repayment"), /Change the receipt's Commercial refund category/);
  const dialog = (from: typeof next) => linkDialog(from, { key: "dinner", type: "repayment" });
  assert.match(dialog(data), /data-link-pick="alice"/);
  assert.doesNotMatch(dialog(next), /data-link-pick="(alice|returned)"/);
});

test("a refund can still be linked after its built-in category was deleted", async () => {
  const data = removeCategory(fixture(), "income:commercial-refund");
  const linked = validateLedger(linkPayments(data, "returned", "shoes", "refund"));
  assert.equal(linksOf(linked, "returned")[0].expense, "shoes");
  assert.equal(linked.annotations.returned?.category, undefined);
});

test("an imported transfer candidate cannot override a saved repayment automatically", async () => {
  const purchase = movement("purchase", "bank", -1000, "CHF", "payment");
  const receipt = {
    ...on("2026-01-05", movement("receipt", "bank", 500), "Alex Example"),
    counterpartyAccount: "CH001234567890wallet",
  };
  const first = identifyPeople(ledger([statement("bank", [purchase, receipt])]));
  const linked = linkPayments(first, receipt.id, purchase.id, "repayment");
  const imported = {
    ...linked,
    sources: merge(linked.sources, blob(statement("wallet", [movement("new", "wallet", -500)]))),
  };
  assert.equal(ledgerTransfers(imported)[0].confidence, "possible");
  assert.equal(internalTransactionIds(imported).size, 0);
  assert.deepEqual(validateLedger(structuredClone(imported)).repayments, linked.repayments);
  assert.throws(() => validateLedger(decideTransfer(imported, ledgerTransfers(imported)[0].id, "confirmed")), /Remove their links first/);
});

test("a refunded purchase can become a transfer only once the refund is unlinked", async () => {
  const linked = linkPayments(fixture(), "returned", "shoes", "refund");
  assert.deepEqual(linkMatches(linked, "shoes", "transfer", true), []);
  const unlinked = removeRepayment(linked, linksOf(linked, "returned")[0].id);
  assert.equal(linkMatches(unlinked, "shoes", "transfer", true)[0].transaction.id, "returned");
  assert.deepEqual(Object.values(linkPayments(unlinked, "returned", "shoes", "transfer").transfers), [{ debitId: "shoes", creditId: "returned", decision: "confirmed" }]);
});

test("a repayment of a whole trip pays back the same share of each of its purchases", async () => {
  const hotel = { ...on("2026-01-03", movement("hotel", "bank", -6000, "CHF", "payment")), counterparty: "Lakeside Hotel" };
  const dinner = { ...on("2026-01-04", movement("dinner", "bank", -4000, "CHF", "payment")), counterparty: "Trattoria" };
  const camilla = on("2026-01-09", movement("camilla", "bank", 5000, "CHF", "payment"), "Camilla Example");
  let data = identifyPeople(ledger([statement("bank", [hotel, dinner, camilla])]));
  let trip: string, other: string;
  [data, trip] = ensureTrip(data, "Lakeside 01/26");
  [data, other] = ensureTrip(data, "Porto 01/26");
  data.annotations = {
    hotel: { category: "", cadence: "once", tripId: trip },
    dinner: { category: "expense:eating-out", cadence: "once", tripId: trip },
  };
  assert.deepEqual(tripMatches(data, "camilla").map(({ id }) => id), [trip]);
  assert.match(linkDialog(data, { key: "camilla", type: "repayment" }), new RegExp(`data-link-trip="${trip}"`));

  const linked = validateLedger(linkTrip(data, "camilla", trip));
  assert.throws(() => linkTrip(linked, "camilla", trip), /Unlink the existing repayment/);
  assert.deepEqual(Object.fromEntries(repaidPurchases(linked).repaid), { hotel: 3000, dinner: 2000 });
  const january = monthPeriod("2026-01");
  assert.equal(holidayTrips(linked, allTransactions(linked), new Set(), "CHF", january)[0].value, 5000);
  assert.equal(cashFlows(linked, january, "CHF", "", "booked", { netRepayments: true }).expenses, 5000);
  const [tripRow] = sharedRows(linked, allTransactions(linked), "CHF", new Set());
  assert.deepEqual(tripRow.transactionIds.sort(), ["camilla", "dinner", "hotel"]);
  const shared = sharedExpenses([tripRow], "CHF", "");
  assert.equal(shared.match(/<li>/g)?.length, 1);
  assert.match(shared, /Lakeside 01\/26[\s\S]*CHF\s50\.00/);

  // Deleting the trip takes its repayment along to the trip its payments move to, never to an unnamed holiday.
  assert.throws(() => removeTrip(linked, trip, "holiday"), /repayments need a trip/);
  const moved = validateLedger(removeTrip(linked, trip, other));
  assert.equal(linksOf(moved, "camilla")[0].trip, other);
});

test("a receipt links to a trip once, so a second link can't replace what the first one paid back", () => {
  const dinner = { ...on("2026-01-04", movement("dinner", "bank", -4000, "CHF", "payment")), counterparty: "Trattoria" };
  const hotel = { ...on("2026-01-03", movement("hotel", "bank", -9000, "CHF", "payment")), counterparty: "Lakeside Hotel" };
  let data = identifyPeople(ledger([statement("bank", [hotel, dinner, on("2026-01-09", movement("camilla", "bank", 10000, "CHF", "payment"), "Camilla Example")])]));
  let trip: string;
  [data, trip] = ensureTrip(data, "Lakeside 01/26");
  data = linkTrip(linkPayments(data, "camilla", "dinner", "repayment"), "camilla", trip);
  data = removeRepayment(data, linksOf(data, "dinner")[0].id);
  assert.throws(() => linkTrip(data, "camilla", trip), /already linked/);
  assert.equal(linksOf(data, trip)[0].amount, 6000);
  // A trip that gets the name, and so the ID, of one merged away is another trip.
  const [renamed, other] = ensureTrip(data, "Porto 01/26"), [again] = ensureTrip(removeTrip(renamed, trip, other), "Lakeside 01/26");
  assert.deepEqual(Object.values(linkTrip(again, "camilla", trip).repayments).map(({ amount }) => amount), [6000, 4000]);
});

test("a trip's purchases leave out transfers between your own accounts", () => {
  // A top-up paying for a trip purchase from another account gets the trip too, as PayPal funding does.
  const funding = on("2026-01-03", movement("funding", "bank", -6000, "CHF"));
  const topUp = on("2026-01-03", movement("top-up", "wallet", 6000, "CHF"));
  const hotel = { ...on("2026-01-03", movement("hotel", "wallet", -6000, "CHF", "payment")), counterparty: "Lakeside Hotel" };
  let data = ledger([statement("bank", [funding]), statement("wallet", [topUp, hotel])]);
  let trip: string;
  [data, trip] = ensureTrip(data, "Lakeside 01/26");
  data = linkTransfer(data, "funding", "top-up");
  data.annotations = {
    funding: { category: "", cadence: "once", tripId: trip },
    hotel: { category: "", cadence: "once", tripId: trip },
  };
  assert.deepEqual(tripExpenses(data).get(trip)?.map(({ id }) => id), ["hotel"]);
});

test("a pooled repayment applies only up to what the trip's purchases still cost", () => {
  const hotel = on("2026-01-03", movement("hotel", "bank", -100, "CHF", "payment"));
  const dinner = on("2026-01-04", movement("dinner", "bank", -100, "CHF", "payment"));
  const receipt = on("2026-01-09", movement("receipt", "bank", 201, "CHF", "payment"), "Alex Example");
  let data = identifyPeople(ledger([statement("bank", [hotel, dinner, receipt])]));
  let trip: string;
  [data, trip] = ensureTrip(data, "Mountain holiday");
  const label = { category: "", cadence: "once" as const, tripId: trip };
  data.annotations = { hotel: label, dinner: label };
  const linked = linkTrip(data, receipt.id, trip);
  assert.deepEqual(Object.fromEntries(repaidPurchases(linked).repaid), { dinner: 100, hotel: 100 });
  const flows = cashFlows(linked, monthPeriod("2026-01"), "CHF", "", "booked", { netRepayments: true });
  assert.deepEqual([flows.expenses, flows.income], [0, 1]);
});

test("linked payments become one internal transfer, including a refund to the same account", () => {
  const eur = movement("eur", "revolut-eur", -70000, "EUR", "payment");
  const chf = movement("chf", "revolut-chf", 68600, "CHF", "payment");
  const sent = movement("sent", "revolut-eur", -82000, "EUR", "payment");
  const back = movement("back", "revolut-eur", 82000, "EUR", "payment");
  const data = ledger([statement("eur", [eur, sent, back]), statement("chf", [chf])], { EURCHF: 0.98 });
  assert.deepEqual(ledgerTransfers(data), []);
  assert.throws(() => linkTransfer(data, "eur", "sent"), /opposite direction/);
  assert.throws(() => linkTransfer(data, "eur", "back"), /Same-currency transfers must match/);
  const pair = (debitId: string, creditId: string) => ({ ...data, transfers: { a: { debitId, creditId, decision: "confirmed" as const } } });
  assert.throws(() => validateLedger(pair("eur", "back")), /Same-currency transfers must match/);
  assert.throws(() => validateLedger(pair("chf", "eur")), /Invalid transfer/);
  // Either leg can start the link.
  const linked = validateLedger(linkTransfer(linkTransfer(data, "chf", "eur"), "sent", "back"));
  assert.deepEqual(Object.values(linked.transfers).map(({ debitId, creditId }) => [debitId, creditId]).sort(), [["eur", "chf"], ["sent", "back"]]);
  assert.deepEqual([...internalTransactionIds(linked)].sort(), ["back", "chf", "eur", "sent"]);
  assert.throws(() => linkTransfer(linked, "chf", "sent"), /in two transfers/);

  const flows = cashFlows(linked, monthPeriod("2026-01"), "CHF");
  assert.deepEqual([flows.income, flows.expenses, flows.transfers], [0, 0, 68600]);
  assert.deepEqual(flows.links, []);
});

test("the picker offers a receipt larger than the purchase, but as no best match, and no commercial refund as a repayment", () => {
  const receipt = (minor: number) => on("2026-01-08", movement("back", "bank", minor, "CHF", "payment"), "Alice Smith");
  const matches = (minor: number, category = "") => {
    const data = identifyPeople(ledger([statement("bank", [on("2026-01-05", movement("dinner", "bank", -10000, "CHF", "payment")), receipt(minor)])]));
    data.annotations = category ? { back: { category, cadence: "once" } } : {};
    return linkMatches(data, "dinner", "repayment").map(({ score }) => score >= 3);
  };
  assert.deepEqual([matches(10000), matches(10100), matches(5000, "income:commercial-refund")], [[true], [false], []]);
});

test("one receipt pays back several purchases, each in full, and what it has left still counts as income", async () => {
  const ride = (id: string, minor: number) => ({ ...on("2026-01-05", movement(id, "bank", minor, "CHF", "payment")), counterparty: "Taxi Demo" });
  const expenses = { ...on("2026-01-20", movement("expenses", "bank", 3500, "CHF", "payment")), counterparty: "Employer AG" };
  let data = identifyPeople(ledger([statement("bank", [ride("there", -1700), ride("tip", -200), ride("back", -1500), expenses])]));
  data.payees = { "business:1": { name: "Taxi Demo", aliases: [] } };
  assert.ok(linkMatches(data, "expenses", "refund").every(({ score }) => score < 3));
  data = linkPayments(data, "expenses", "there", "refund");
  // The other rides now come first, and the receipt goes on as a refund for what it has left.
  assert.deepEqual(linkMatches(data, "expenses", "refund").map(({ transaction, score }) => [transaction.id, score >= 3]), [["back", true], ["tip", true]]);
  assert.equal(suggestedLinkType(data, transactionById(data, "expenses")!), "refund");
  assert.match(linkDialog(data, { key: "expenses", type: "refund" }), /Link <[^>]*>CHF\s18\.00|Link CHF\s18\.00/);
  assert.deepEqual(linkMatches(data, "expenses", "repayment", true), []);
  assert.throws(() => linkPayments(data, "expenses", "there", "refund"), /already paid back in full/);
  data = linkPayments(data, "tip", "expenses", "refund");
  data = linkPayments(data, "expenses", "back", "refund");
  validateLedger(data);
  assert.deepEqual(Object.fromEntries(repaidPurchases(data).repaid), { there: 1700, tip: 200, back: 1500 });
  assert.equal(unlinkedAmount(data, transactionById(data, "expenses")!), 100);
  const flows = cashFlows(data, monthPeriod("2026-01"), "CHF", "", "booked", { netRepayments: true });
  assert.deepEqual([flows.income, flows.expenses], [100, 0]);
});

test("a repayment follows its receipt's person and must be unlinked before the person is removed", async () => {
  let bob: string;
  let data = linkPayments(fixture(), "alice", "dinner", "repayment");
  [data, bob] = savePerson(data, "Bob Jones");
  assert.deepEqual([...expenseContributions(setPayee(data, "alice", bob)).get("dinner")!.keys()], [bob]);
  assert.throws(() => setPayee(data, "alice", ""), /Unlink the repayment/);
});

test("a repayment in a currency that is no main one is compared through the first main currency", () => {
  const hotel = on("2026-01-03", movement("hotel", "bank", -40000, "CHF", "payment"));
  const back = on("2026-01-09", movement("back", "pounds", 10000, "GBP", "payment"), "Camilla Example");
  let data = identifyPeople(ledger([statement("bank", [hotel]), statement("pounds", [back])]));
  let trip: string;
  [data, trip] = ensureTrip(data, "London");
  data.annotations = { hotel: { category: "", cadence: "once", tripId: trip } };
  data = linkTrip(data, "back", trip);
  const quoted = withRates(data, { GBPCHF: 1.1 });
  assert.deepEqual([...repaidPurchases(quoted).repaid, ...repaidPurchases(quoted).receipts], [["hotel", 11000], ["back", 10000]]);
});
