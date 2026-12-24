import assert from "node:assert/strict";
import { test } from "node:test";
import { validateLedger } from "../src/core/ledger-state";
import { allTransactions, transactionById } from "../src/core/ledger";
import { businessFor, mergeAnnotations, resolveAnnotation, ruleKey, removeCategory, saveCategory, printedName } from "../src/core/categories";
import { ensureBusiness, rememberName, saveBusiness, savePerson } from "../src/core/people";
import { ensureTrip, removePerson, removePlace, removeTrip, renameTrip, savePayeeDefaults, savePlace, saveRule } from "../src/core/organize";
import { organizePage } from "../src/ui/organize";
import { ledger, movement, statement, labels } from "./fixtures";

test("Organize groups a payment under its assigned person and skips wallet top-ups for businesses", () => {
  const payment = { ...movement("purchase", "bank", -1234, "CHF", "payment"), counterparty: "Example Store" };
  const topUp = { ...movement("top-up", "bank", 10000), description: "Google Pay top-up by *1234" };
  const [withPerson, person] = savePerson(ledger([statement("bank", [payment, topUp])]), "Example Person");
  const [data] = saveBusiness(saveBusiness(withPerson, "Example Store")[0], "Google");
  data.connections!.transactions.purchase = { personId: person };
  const business = businessFor(data, payment);
  assert.ok(business);
  assert.equal(businessFor(data, topUp), "");
  assert.match(organizePage(data, "CHF", { tab: "businesses", item: business }), /No default · 0 payments/);
  assert.match(organizePage(data, "CHF", { tab: "people", item: person }), /1 payment/);
});

test("renaming a business keeps matching old statement names under the same business", () => {
  const purchase = { ...movement("gym", "bank", -2800, "CHF", "payment"), counterparty: "Old Gym Inc" };
  const [created, id] = saveBusiness(ledger([statement("bank", [purchase])]), "Old Gym", ["Old Gym Cafe"]);
  const data = savePayeeDefaults(created, id, { expense: { category: "expense:sports", cadence: "once" }, income: { category: "", cadence: "once" } });
  const [transaction] = allTransactions(data);
  assert.equal(businessFor(data, transaction), id);
  const [renamed] = saveBusiness(data, "New Gym", ["Old Gym Cafe"], id);
  assert.deepEqual(renamed.connections?.businesses?.[id], { name: "New Gym", aliases: ["Old Gym Cafe", "Old Gym"] });
  assert.equal(businessFor(renamed, transaction), id);
  assert.equal(resolveAnnotation(renamed, transaction).annotation?.category, "expense:sports");
  assert.match(organizePage(renamed, "CHF", { tab: "businesses", item: id }), /Sports · 1 payment/);
  // Its old name finds it rather than adding a second business, and no other business can take that name.
  assert.deepEqual(ensureBusiness(renamed, "old gym"), [renamed, id]);
  assert.throws(() => saveBusiness(renamed, "Old Gym"), /unique new name/);
  // A new business whose name hashes to the renamed one's ID gets another ID.
  const [, other] = saveBusiness(saveBusiness(renamed, "New Gym", [], id)[0], "Old Gym");
  assert.notEqual(other, id);
});

test("a business's default applies when a person is the payee, also after the business is saved again", () => {
  const purchase = { ...movement("lesson", "bank", -5000, "CHF", "payment"), counterparty: "Lake Gym Example Person" };
  let [data, person] = savePerson(ledger([statement("bank", [purchase])]), "Example Person");
  let business: string;
  [data, business] = saveBusiness(data, "Lake Gym");
  data = savePayeeDefaults(data, business, { expense: { category: "expense:sports", cadence: "once" }, income: { category: "", cadence: "once" } });
  data.connections!.transactions.lesson = { personId: person };
  const category = (from: typeof data) => resolveAnnotation(from, transactionById(from, "lesson")!).annotation?.category;
  assert.equal(category(data), "expense:sports");
  const [resaved] = saveBusiness(data, "Lake Gym", [], business);
  assert.equal(category(resaved), "expense:sports");
  const cleared = savePayeeDefaults(resaved, business, { expense: { category: "", cadence: "once" }, income: { category: "", cadence: "once" } });
  assert.equal(category(cleared), undefined);
  assert.throws(() => savePayeeDefaults(cleared, business, { expense: { category: "", cadence: "once" }, income: { category: "", cadence: "monthly" } }), /valid category/);
});

test("payee defaults follow stable IDs, with statement and transaction overrides", () => {
  const purchase = (id: string, counterparty: string, amount = -1200) =>
    ({ ...movement(id, "bank", amount, "CHF", "payment"), counterparty });
  let data = ledger([statement("bank", [
    purchase("membership", "Example Store"),
    purchase("fuel", "Example Store Fuel"),
    purchase("refund", "Example Store", 300),
    purchase("other", "Example Person", 500),
    purchase("coffee", "Unassigned Cafe"),
  ])]);
  let person: string, business: string;
  [data, person] = savePerson(data, "Example Person");
  [data, business] = saveBusiness(data, "Example Store");
  const entries = allTransactions(data);
  const entry = (id: string) => entries.find((transaction) => transaction.id === id)!;
  const resolve = (id: string) => resolveAnnotation(data, entry(id)).annotation;
  const expense = { category: "expense:sports", cadence: "yearly" } as const;
  const income = { category: "income:commercial-refund", cadence: "once" } as const;
  const fuel = { category: "expense:transport", cadence: "once" } as const;
  const unknown = { category: "expense:other", cadence: "once" } as const;
  const fuelRule = ruleKey(entry("fuel"))!;
  const coffeeRule = ruleKey(entry("coffee"))!;
  data.annotations = labels({});
  data.annotations.rules = { [fuelRule]: fuel, [coffeeRule]: unknown };
  data = savePayeeDefaults(data, business, { expense, income });
  data = savePayeeDefaults(data, person, { expense: { category: "", cadence: "once" }, income: { ...income, category: "income:personal-refunds" } });
  [data] = saveBusiness(data, "New Store", [], business);
  assert.deepEqual(resolve("membership"), expense);
  assert.deepEqual(resolve("fuel"), fuel);
  assert.deepEqual(resolve("refund"), income);
  assert.equal(resolve("other")?.category, "income:personal-refunds");
  assert.deepEqual(resolve("coffee"), unknown);
  const page = organizePage(data, "CHF", { tab: "businesses", item: business });
  assert.match(page, /Statement-name defaults/);
  assert.match(page, new RegExp(`data-rule-editor="${fuelRule}"`));
  assert.match(page, new RegExp(`data-organize-item="${coffeeRule}"`));
  assert.doesNotMatch(page, /Payee rules|Remember this payee/);
  data = { ...data, annotations: { ...data.annotations!, transactions: { ...data.annotations!.transactions, fuel: { category: "", cadence: "once" } } } };
  assert.equal(resolve("fuel")?.category, "");
  data = removePerson(data, person);
  assert.equal(resolve("other"), undefined);
  assert.deepEqual(resolve("membership"), expense);
  assert.deepEqual(validateLedger(data), data);
});

function trips() {
  const hotel = { ...movement("hotel", "bank", -40000, "CHF", "payment"), counterparty: "Hotel Lisboa" };
  const ferry = { ...movement("ferry", "bank", -6000, "CHF", "payment"), counterparty: "Ferry Co" };
  let data = ledger([statement("january", [hotel, ferry])]);
  let lisbon: string, typo: string;
  [data, lisbon] = ensureTrip(data, "Lisbon 08/26");
  [data, typo] = ensureTrip(data, "Lisbn 08/26");
  data.annotations = labels({
    hotel: { category: "", cadence: "once", tripId: typo },
    ferry: { category: "expense:transport", cadence: "once", holiday: true },
  });
  return { data, lisbon, typo };
}

test("renamed trips keep their id and are found by their new name", () => {
  const { data, lisbon, typo } = trips();
  assert.throws(() => renameTrip(data, typo, " lisbon 08/26 "), /already exists/);
  const renamed = renameTrip(data, typo, "Porto 08/26");
  assert.equal(renamed.trips![typo], "Porto 08/26");
  assert.deepEqual(ensureTrip(renamed, "porto 08/26"), [renamed, typo]);
  assert.equal(ensureTrip(renamed, "Lisbon 08/26")[1], lisbon);
  // The old name is free again, under another ID.
  const old = data.trips![typo];
  assert.notEqual(ensureTrip(renamed, old)[1], typo);
});

test("deleting a trip moves its payments, and unnamed holidays can join a trip", () => {
  const { data, lisbon, typo } = trips();
  // A label whose payment has left the statements moves too, or the ledger would name a deleted trip.
  data.annotations!.transactions.gone = { category: "", cadence: "once", tripId: typo };
  const merged = removeTrip(data, typo, lisbon);
  assert.equal(merged.trips![typo], undefined);
  assert.equal(merged.annotations!.transactions.hotel.tripId, lisbon);
  assert.deepEqual(validateLedger(merged), merged);
  delete merged.annotations!.transactions.gone;
  const moved = removeTrip(merged, "holiday", lisbon);
  assert.deepEqual(moved.annotations!.transactions.ferry, { category: "expense:transport", cadence: "once", tripId: lisbon });
  assert.deepEqual(validateLedger(moved), moved);
  const cleared = removeTrip(moved, lisbon);
  assert.deepEqual(Object.values(cleared.annotations!.transactions).map(({ tripId, holiday }) => [tripId, holiday]), [[undefined, undefined], [undefined, undefined]]);
  assert.deepEqual(validateLedger(cleared), cleared);
});

test("merging a category relabels its payments and payee rules", () => {
  const { data } = trips();
  const custom = saveCategory(data, { direction: "expense", name: "Boats", icon: "⛵", spendingGroup: "non-essential" });
  const boats = Object.keys(custom.annotations!.categories).find((id) => id.startsWith("custom:"))!;
  const rule = ruleKey(transactionById(custom, "ferry")!)!;
  custom.annotations!.transactions.ferry.category = boats;
  custom.annotations!.rules[rule] = { category: boats, cadence: "once" };
  assert.throws(() => removeCategory(custom, boats, "income:salary"), /same kind/);
  const merged = removeCategory(custom, boats, "expense:transport");
  const draft = mergeAnnotations(labels(custom.annotations!.transactions), { from: boats, into: "expense:transport" });
  assert.deepEqual(draft.transactions, merged.annotations!.transactions);
  assert.equal(custom.annotations!.transactions.ferry.category, boats);
  assert.deepEqual(merged.annotations!.transactions.ferry, { category: "expense:transport", cadence: "once", holiday: true });
  assert.equal(merged.annotations!.rules[rule].category, "expense:transport");
  assert.equal(merged.annotations!.categories[boats].deleted, true);
  assert.equal(merged.annotations!.transactions.hotel.category, "");
  assert.equal(saveRule(merged, rule, undefined).annotations!.rules[rule], undefined);
  assert.throws(() => saveRule(merged, rule, { category: "missing", cadence: "once" }), /valid category/);
});

test("the organize page lists trips with their payments and offers to move them", () => {
  const { data, typo } = trips();
  const page = organizePage(data, "CHF", { tab: "trips", item: typo });
  assert.match(page, /Unnamed holidays/);
  assert.match(page, /data-trip-editor="trip:[a-f0-9]+"/);
  assert.doesNotMatch(page, /<dialog/);
  assert.match(organizePage(data, "CHF", { tab: "trips", item: typo }, false, "", true), /Move its payment to<select name="into"/);
  assert.match(page, /Hotel Lisboa/);
  assert.match(organizePage(data, "CHF", { tab: "trips" }, true), /^(?!.*organize-dialog)/s);
  assert.match(organizePage(data, "CHF", { tab: "trips", item: typo }, true), /organize-dialog/);
});

test("places are edited in Organize: a renamed place keeps its old name, names stay unique, and its payments are listed", () => {
  const coffee = { ...movement("coffee", "bank", -500, "CHF", "payment"), counterparty: "Cafe Example", town: "Old Town" };
  let [data, id] = savePlace(ledger([statement("bank", [coffee])]), { name: "Old Town", country: "ch", lat: 47.1, lon: 8.2, aliases: [" OLD TWN ", ""] });
  assert.deepEqual(data.places?.[id], { name: "Old Town", country: "CH", lat: 47.1, lon: 8.2, aliases: ["OLD TWN"] });
  [data] = savePlace(data, { name: "New Town", country: "CH", region: "Example Region", lat: 47.1, lon: 8.2, aliases: ["OLD TWN"] }, id);
  assert.deepEqual(data.places?.[id].aliases, ["OLD TWN", "Old Town"]);
  assert.equal(validateLedger(data), data);
  assert.throws(() => savePlace(data, { name: "Other", country: "CH", lat: 1, lon: 1, aliases: ["old town"] }), /already called old town/);
  assert.throws(() => savePlace(data, { name: "Other", country: "CHE", lat: 1, lon: 1, aliases: [] }), /two-letter code/);
  assert.throws(() => savePlace(data, { name: "Other", country: "CH", lat: 91, lon: 1, aliases: [] }), /latitude/);
  const page = organizePage(data, "CHF", { tab: "places", item: id });
  assert.match(page, /New Town<\/span><small>Example Region, Switzerland · 1 payment/);
  assert.match(page, /data-place-editor=/);
  assert.match(page, /Cafe Example/);
  assert.deepEqual(removePlace(data, id).places, {});
});

test("Organize payments expand to show escaped statement details alongside the editor", () => {
  const purchase = {
    ...movement("purchase", "bank", -1234, "CHF", "payment"), paidOn: "2026-01-04",
    description: "Shop\nOrder <42>", originalAmount: { minor: -1300, currency: "EUR" },
    fee: { minor: 10, currency: "CHF" },
  };
  const data = ledger([statement("bank", [purchase])]);
  for (const compact of [false, true]) {
    const page = organizePage(data, "CHF", { tab: "categories", item: "uncategorized" }, compact);
    assert.match(page, /<details [^>]*data-focus="organize-transaction:purchase">\s*<summary>.*2026-01-04.*<\/summary>/);
    assert.match(page, /Order &lt;42&gt;[\s\S]*Booking date 2026-01-05[\s\S]*synthetic.csv · row 1/);
    assert.match(page, /Original amount[\s\S]*Included fee[\s\S]*<\/details>[\s\S]*data-open-editor="purchase"/);
  }
});

test("a business learns the name a payment prints, so the next one is recognized", () => {
  const paid = (id: string, counterparty: string) => ({ ...movement(id, "bank", -500, "EUR", "payment"), counterparty });
  const printed = (counterparty: string) => printedName(paid("a", counterparty));
  assert.deepEqual(["BISTRO ESEMPIO SRL VIA PROV.", "MARKET 4321 VIA DEMO", "SUMUP *FLORIST", "1234#THE DEMO CINEMA", "Example Shop", "7 TO 7"].map(printed),
    ["BISTRO ESEMPIO SRL", "MARKET", "FLORIST", "THE DEMO CINEMA", "Example Shop", "TO 7"]);
  const [first, next] = [paid("a", "BISTRO ESEMPIO SRL VIA PROV."), paid("b", "Bistro Esempio Srl Corso Roma")];
  let [data, id] = saveBusiness(ledger([statement("bank", [first, next])]), "Demo Bistro", [], undefined, "office");
  assert.equal(businessFor(data, next), "");
  assert.throws(() => rememberName(data, id, first, "Esempio"), /BISTRO ESEMPIO SRL VIA PROV/);
  assert.throws(() => rememberName(data, id, first, "*"), /must be how/);
  data = rememberName(data, id, first, " Bistro  Esempio ");
  assert.deepEqual(data.connections!.businesses![id], { name: "Demo Bistro", aliases: ["Bistro Esempio"], location: "office" });
  assert.equal(businessFor(data, next), id);
  const [both, other] = saveBusiness(data, "Other Shop");
  assert.throws(() => rememberName(both, other, first, "bistro esempio"), /Demo Bistro already goes by that name/);
});
