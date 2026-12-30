import { categories, saveCategory, removeCategory } from "../src/core/categories";
import { test } from "node:test";
import assert from "node:assert/strict";
import { convert } from "../src/core/fx";
import { format } from "../src/core/money";
import { emptyLedger, type Ledger } from "../src/core/model";
import { applyImportDraft, validateLedger } from "../src/core/ledger-state";
import { cashFlowAmount, joinMovements, sourceIssues } from "../src/core/ledger";
import { merge } from "../src/core/sources";
import { savePerson, setPayee } from "../src/core/people";
import { findTransfers } from "../src/core/transfers";
import { blob, ledger, movement as transaction, statement, type Fixture } from "./fixtures";

const transfers = (statements: Fixture[]) => findTransfers(ledger(statements));

test("converting rounds half a cent away from zero, also where the product falls just short of it", () => {
  assert.deepEqual([convert(105, 0.9), convert(-105, 0.9), convert(35, 0.9), convert(10000, 0.93458), convert(-1, 0.1)], [95, -95, 32, 9346, 0]);
});
test("a ledger needs main currencies with known rates, and each account's rates to all of them", () => {
  const data = ledger([statement("a", [transaction("out", "a", -100, "NOK")])]);
  validateLedger(data);
  for (const currencies of [[], ["EUR", "EUR"], ["XXX"]]) assert.throws(() => validateLedger({ ...data, currencies }), /Invalid main currencies/);
  assert.throws(() => validateLedger({ ...data, currencies: ["CHF", "USD"] }), /no exchange rates from NOK to USD/);
  assert.throws(() => validateLedger({ ...data, rates: {} }), /no exchange rates from NOK to CHF/);
  assert.throws(() => validateLedger({ ...data, rates: { NOK: { from: "2026-01-01", values: { CHF: [0], EUR: [1] } } } }), /Invalid exchange rates/);
});
test("opposite payments are not assumed to be internal", () => {
  const a = statement("a", [transaction("out", "a", -100, "CHF", "payment")]);
  const b = statement("b", [transaction("in", "b", 100, "CHF", "payment")]);
  assert.equal(transfers([a, b]).length, 0);
});
test("ambiguous transfers are suggestions and cannot both be confirmed", () => {
  const data = ledger([statement("a", [transaction("out", "a", -100)]),
    statement("b", [transaction("in1", "b", 100), transaction("in2", "b", 100)])]);
  const candidates = findTransfers(data);
  assert.equal(candidates.length, 2);
  assert.ok(candidates.every((c) => c.confidence === "possible" && c.reasons.some((r) => r.includes("Multiple"))));
  for (const { id, debitId, creditId } of candidates) data.transfers[id] = { debitId, creditId, decision: "confirmed" };
  assert.throws(() => validateLedger(data), /in two transfers/);
});
test("cross-currency matches require statement evidence", () => {
  const debit = transaction("out", "a", -1000, "EUR", "exchange"), credit = transaction("in", "b", 940, "CHF", "exchange");
  assert.equal(transfers([statement("a", [debit]), statement("b", [credit])]).length, 0);
  debit.originalAmount = { minor: 940, currency: "CHF" };
  const matches = transfers([statement("a", [debit]), statement("b", [credit]), statement("c", [transaction("payment", "c", -940)])]);
  assert.deepEqual(matches.map(({ debitId, creditId, confidence }) => [debitId, creditId, confidence]), [["out", "in", "high"]]);
  const unrelated = { ...credit, id: "different-sale", bookedOn: "2026-01-06", originalAmount: { minor: 1010, currency: "EUR" } };
  assert.deepEqual(transfers([statement("a", [debit]), statement("b", [credit, unrelated])]).map(({ creditId, confidence }) => [creditId, confidence]),
    [["in", "high"]]);
});

test("a same-day Wise top-up matches the Revolut principal after its fee", () => {
  const debit = {
    ...transaction("out", "revolut", -50150),
    description: "SWIFT transfer to Wise Payments Limited\nFee: 1.50 CHF 500.00 CHF",
    fee: { minor: 150, currency: "CHF" },
  };
  const credit = { ...transaction("in", "wise", 50000), description: "Topped up account" };
  const origin = statement("revolut", [debit], { source: "revolut" });
  const destination = statement("wise", [credit], { source: "wise" });
  const [pair] = transfers([origin, destination]);
  assert.equal(pair.confidence, "high");
  assert.equal(cashFlowAmount(debit, true).minor, -150);
  destination.transactions[0] = { ...credit, description: "Received money from someone" };
  assert.equal(transfers([origin, destination])[0].confidence, "possible");
  destination.transactions[0] = { ...credit, amount: { minor: 50150, currency: "CHF" } };
  assert.deepEqual(transfers([origin, destination]), []);
});
test("a UBS credit from Wise matches the withdrawal when the recipient agrees", () => {
  const wise = statement("wise", [{
    ...transaction("out", "wise", -30000),
    description: "Sent money to Example Recipient (fee: 1.00 CHF)",
    counterparty: "Example Recipient",
  }], { source: "wise" });
  const ubs = statement("ubs", [{
    ...transaction("in", "ubs", 30000),
    bookedOn: "2026-01-06",
    description: "Credit\nReason for payment Example Recipient Wise Payments\nLtd.",
    counterparty: "EXAMPLE RECIPIENT",
  }]);
  assert.equal(transfers([wise, ubs])[0].confidence, "high");
  ubs.transactions[0].counterparty = "Different Recipient";
  assert.equal(transfers([wise, ubs])[0].confidence, "possible");
});
test("ledger validation rejects unknown schemas, invalid movements and broken references", () => {
  const valid = validateLedger(ledger([statement("a", [transaction("t", "a", 100)])]));
  assert.throws(() => validateLedger({ ...valid, schemaVersion: 1 }));
  assert.throws(() => validateLedger({ ...valid, sources: {} }), /Invalid sources/);
  for (const fields of [
    { dates: { booked: "2026-02-31" } }, { dates: {} }, { amount: 1.5 }, { fee: { minor: 1, currency: "chf" } },
    { seen: [{ document: "missing", position: "row 1" }] }, { fieldSources: { description: "missing" } },
  ]) {
    const invalid = structuredClone(valid);
    Object.assign(invalid.sources.observations["t|ubs-csv"], fields);
    assert.throws(() => validateLedger(invalid), JSON.stringify(fields));
  }
  const { sources } = valid;
  const accounts = { a: { ...sources.accounts.a, institution: "unknown" } };
  assert.throws(() => validateLedger({ ...valid, sources: { ...sources, accounts } }), /Invalid account/);
  const invalid = structuredClone(valid);
  invalid.sources.documents.a.coverage[0].account = "missing";
  assert.throws(() => validateLedger(invalid));
});

test("transfer identity requires an explicit exact counterparty account", () => {
  const account = "CH001234567890";
  const left = statement("a", [transaction("out", "a", -100)]), right = statement("b", [transaction("in", "b", 100)]);
  right.accounts[0].identifiers = [account];
  left.transactions[0].description = "Reference includes " + account;
  assert.equal(transfers([left, right])[0].confidence, "possible");
  left.transactions[0].counterpartyAccount = account + "EXTRA";
  assert.equal(transfers([left, right])[0].confidence, "possible");
  left.transactions[0].counterpartyAccount = "CH00 1234567890";
  assert.equal(transfers([left, right])[0].confidence, "high");
  assert.deepEqual(transfers([statement("a", [{ ...left.transactions[0], kind: "fee" }]), right]), []);
  const late = { ...right, transactions: [{ ...right.transactions[0], bookedOn: "2026-01-11" }] };
  assert.deepEqual(transfers([left, late]), []);
  left.accounts[0].identifiers = [account];
  assert.equal(transfers([left, right])[0].confidence, "possible");
  right.accounts[0].identifiers = ["            "];
  left.transactions[0].counterpartyAccount = undefined;
  assert.equal(transfers([left, right])[0].confidence, "possible");
});

test("negative amounts put the sign before both currency prefixes", () => {
  assert.match(format({ minor: -1234, currency: "CHF" }), /^−CHF\s12\.34$/);
  assert.equal(format({ minor: -1234, currency: "EUR" }), "−€12.34");
  assert.equal(format({ minor: 0, currency: "EUR" }), "€0.00");
  assert.equal(format({ minor: 123456789, currency: "EUR" }), "€1’234’567.89");
});

test("renaming a category preserves references; deleting it clears them but keeps the cadence", () => {
  const rent = { category: "expense:rent", cadence: "yearly" } as const;
  const ledger: Ledger = { ...emptyLedger(), payees: { "business:a": { name: "Landlord", aliases: [], expense: rent } }, annotations: { def: rent } };
  const [edited] = saveCategory(ledger, { direction: "expense", name: "Housing", icon: "🏘️", spendingGroup: "non-essential" }, "expense:rent");
  const category = categories(validateLedger(edited), "expense").find((category) => category.id === "expense:rent")!;
  assert.deepEqual([category.name, category.icon, category.spendingGroup], ["Housing", "🏘️", "non-essential"]);
  assert.equal(edited.annotations.def.category, "expense:rent");
  assert.equal(edited.payees["business:a"].expense?.category, "expense:rent");
  assert.equal(categories(ledger, "expense")[0].name, "Rent");
  const restored = validateLedger(removeCategory(edited, "expense:rent"));
  assert.ok(!categories(restored, "expense").some((category) => category.id === "expense:rent"));
  assert.deepEqual(restored.annotations.def, { category: "", cadence: "yearly" });
  assert.deepEqual(restored.payees["business:a"].expense, { category: "", cadence: "yearly" });
  assert.equal(ledger.annotations.def.category, "expense:rent");
});

test("new categories require a single emoji and names can be reused after deletion", () => {
  let [ledger, id] = saveCategory(emptyLedger(), { direction: "expense", name: "Tools", icon: "🧰", spendingGroup: "essential" });
  assert.equal(ledger.categories[id].icon, "🧰");
  assert.throws(() => saveCategory(ledger, { direction: "expense", name: "Other tools", icon: "🧰🛠️", spendingGroup: "essential" }), /one emoji/);
  ledger = removeCategory(ledger, id);
  [ledger, id] = saveCategory(ledger, { direction: "expense", name: "Tools", icon: "🔧", spendingGroup: "essential" });
  assert.equal(validateLedger(ledger).categories[id].icon, "🔧");
});

test("a matching value date allows Revolut card funding with delayed booking", () => {
  const debit = { ...transaction("debit", "bank", -80000, "EUR", "payment"),
    bookedOn: "2026-01-19", valuedOn: "2026-01-14", description: "Pagamento POS PRESSO Revolut" };
  const credit = { ...transaction("credit", "revolut", 80000, "EUR"),
    bookedOn: "2026-01-14", description: "Google Pay deposit" };
  const bank = statement("bank", [debit], { source: "intesa" });
  const revolut = statement("revolut", [credit, { ...credit, id: "other", bookedOn: "2026-01-16" }], { source: "revolut" });
  const matches = transfers([bank, revolut]);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].creditId, "credit");
  assert.equal(matches[0].confidence, "high");
  assert.ok(matches[0].reasons.includes("Bank value date matches Revolut deposit date"));
  bank.transactions[0].valuedOn = undefined;
  assert.deepEqual(transfers([bank, revolut]).map(({ creditId }) => creditId), ["other"]);
  bank.transactions[0].valuedOn = credit.bookedOn;
  bank.transactions[0].bookedOn = "2026-01-22";
  assert.deepEqual(transfers([bank, revolut]), []);
});

test("the Other categories come last and can't be changed or deleted", () => {
  const ledger = emptyLedger();
  for (const direction of ["income", "expense"] as const) {
    const id = `${direction}:other`;
    assert.equal(categories(ledger, direction).at(-1)!.id, id);
    assert.throws(() => saveCategory(ledger, { direction, name: "Renamed", icon: "❌", spendingGroup: "essential" }, id), /permanent/);
    assert.throws(() => removeCategory(ledger, id), /permanent/);
  }
  assert.throws(() => removeCategory(ledger, "expense:essential-other"), /permanent/);
});

test('PayPal funding uses recipients to resolve equal charges and pairs balanced repeated groups', () => {
  // Fixture rows keep their order, so the statement order pairs a with c and b with d.
  const credit = (id: string, name: string) => ({ ...transaction(id, 'paypal:wallet', 1500, 'EUR'), counterparty: name, description: 'Versamento generico con carta' });
  const debit = (id: string, name: string) => ({ ...transaction(id, 'bank', -1500, 'EUR', 'payment'), valuedOn: '2026-01-05', description: `Pagamento POS PAYPAL *${name}` });
  const bank = statement('bank', [debit('a', 'alice.example'), debit('b', 'bob.example')]);
  const paypal = statement('paypal', [credit('c', 'Alice Example'), credit('d', 'Bob Example')], { source: 'paypal' });
  const pairs = () => {
    const matches = transfers([bank, paypal]);
    assert.ok(matches.every(pair => pair.confidence === 'high'));
    return new Set(matches.map(pair => `${pair.debitId}:${pair.creditId}`));
  };
  assert.deepEqual(pairs(), new Set(['a:c', 'b:d']));
  bank.transactions = [debit('a', 'alice.example'), debit('b', 'alice.example')];
  paypal.transactions = [credit('c', 'Alice Example'), credit('d', 'Alice Example')];
  assert.deepEqual(pairs(), new Set(['a:c', 'b:d']));
  paypal.transactions.pop();
  assert.ok(transfers([bank, paypal]).every(pair => pair.confidence === 'possible'));
});

test("a label drafted in import review joins a payee set before, and gives way to a saved label", () => {
  const [data, person] = savePerson(ledger([statement("file", [transaction("dinner", "bank", -4000, "CHF", "payment")])]), "Ada Example");
  const draft = { dinner: { category: "expense:eating-out", cadence: "once" as const } };
  const { ledger: labelled, skipped } = applyImportDraft(setPayee(data, "dinner", person), draft);
  assert.deepEqual([labelled.annotations.dinner, skipped], [{ ...draft.dinner, payee: person }, 0]);
  assert.equal(applyImportDraft(labelled, { dinner: { category: "", cadence: "once" } }).skipped, 1);
});

test("a purchase with a linked repayment counts as edited when joining movements and clearing orphans", () => {
  const live = ledger([statement("live", [
    { ...transaction("a", "bank", 100), counterparty: "Alice Example" },
    { ...transaction("b", "bank", -100, "CHF", "payment"), valuedOn: "2026-01-15" },
  ], { source: "intesa" })]);
  live.sources.documents.live.generated = "2026-03-01";
  // The quarterly statement is another format and was seen first, so without edits its ID would be kept.
  const quarterly = blob(statement("quarterly", [{ ...transaction("c", "bank", -100, "CHF", "payment"), valuedOn: "2026-01-16" }], { source: "intesa" }));
  quarterly.documents.quarterly.format = "intesa-pdf";
  quarterly.observations = { "c|intesa-pdf": { ...quarterly.observations["c|intesa-xlsx"], format: "intesa-pdf" } };
  const [data] = savePerson({ ...live, sources: merge(live.sources, quarterly) }, "Alice Example");
  data.annotations = { a: { payee: Object.keys(data.payees)[0] } };
  data.repayments = { "1": { type: "repayment", receipt: "a", expense: "b", amount: 100, settled: 100 } };
  assert.deepEqual(sourceIssues(validateLedger(data)).gaps.map(({ keep }) => keep), ["b"]);
  assert.throws(() => joinMovements(data, "c", "b"), /Review the match/);
  const joined = validateLedger(joinMovements(data, "b", "c"));
  assert.deepEqual(sourceIssues(joined).orphans, []);
  assert.equal(joined.repayments["1"].expense, "b");
});

