import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyLedger, type Ledger } from '../src/core/model';
import { ensurePerson, identifyPeople, transactionLabel, formatPersonName, savePerson, expenseContributions, updateConnection } from '../src/core/people';
import { linkPayments } from '../src/core/links';
import { transactionById } from '../src/core/ledger';
import { validateLedger } from '../src/core/ledger-state';
import { mergeAnnotations, personFor } from '../src/core/categories';
import { linkSection } from '../src/ui/people';
import { organizePage } from '../src/ui/organize';
import { removePerson } from '../src/core/organize';
import { ledger as makeLedger, movement, statement, fxQuote } from './fixtures';

function fixture() {
  const expense = { ...movement("expense", "CHF", -10000, "CHF", "payment"), counterparty: "Restaurant", counterpartyType: "business" } as const;
  const receipt = { ...movement("receipt", "CHF", 3000, "CHF", "payment"), counterparty: "Alice Smith", counterpartyType: "person" } as const;
  const euro = { ...receipt, ...movement("euro", "EUR", 2000, "EUR", "payment") };
  const data = identifyPeople(makeLedger([
    statement("people", [expense, receipt], { source: "paypal" }),
    statement("euro", [euro], { source: "paypal" }),
  ]));
  const person = Object.keys(data.connections!.people)[0];
  return { ledger: data, expense: 'expense', receipt: 'receipt', euro: 'euro', person };
}

test('people use stable identities, aliases, explicit overrides', () => {
  const { ledger, person, receipt } = fixture();
  assert.equal(Object.keys(ledger.connections!.people).length,1);
  const transaction = transactionById(ledger, receipt)!;
  assert.equal(personFor(ledger,transaction), person);
  const [renamed]=savePerson(ledger,'Alice Example',['Alice Smith','A. Smith'],person);
  assert.throws(()=>savePerson(renamed,'Alice Smith'),/existing person|unique/);
  assert.equal(personFor(renamed,{...transaction,counterparty:'A. Smith'}),person);
  const cleared = validateLedger(updateConnection(renamed, receipt, detail => ({ ...detail, personId: "" })));
  assert.equal(personFor(cleared,transaction),'');
  assert.equal(transactionLabel(cleared,transaction),'Alice Smith');
});

test('a receipt links up to what one expense has left, using the assigned person and booked-date rate', async (t) => {
  let { ledger, expense, receipt, euro, person } = fixture();
  let bob: string;
  [ledger, bob] = savePerson(ledger, 'Bob Jones');
  ledger = await linkPayments(ledger, receipt, expense, "repayment");
  await assert.rejects(linkPayments(ledger, receipt, expense, "repayment"), /Unlink the existing repayment/);
  ledger = updateConnection(ledger, euro, detail => ({ ...detail, personId: "" }));
  await assert.rejects(linkPayments(ledger, euro, expense, "repayment"), /Save a person/);
  ledger = updateConnection(ledger, euro, detail => ({ ...detail, personId: bob }));
  const quote = fxQuote('EUR', 'CHF', '0.95', '2026-01-05', '2026-01-02');
  // EUR 20.00 is worth CHF 70.20 here, more than the CHF 70.00 the purchase has left.
  const capped = await linkPayments({ ...ledger, quotes: [{ ...quote, rate: '3.51' }] }, euro, expense, "repayment");
  assert.deepEqual(capped.connections!.transactions[euro].repayments!.map(({ amount, settled }) => [amount, settled]), [[1994, 7000]]);
  validateLedger(capped);
  const fetchRate = t.mock.method(globalThis, 'fetch', async (input: URL) => {
    assert.equal(input.searchParams.get('base'), 'EUR');
    assert.equal(input.searchParams.get('quotes'), 'CHF');
    assert.equal(input.searchParams.get('to'), '2026-01-05');
    return Response.json([{ base: 'EUR', quote: 'CHF', date: '2026-01-02', rate: 0.95 }]);
  });
  ledger = await linkPayments(ledger, euro, expense, "repayment");
  assert.equal(fetchRate.mock.callCount(), 1);
  assert.equal(ledger.connections!.transactions[euro].repayments![0].amount, 2000);
  assert.deepEqual(expenseContributions(ledger).get(expense), new Map([[person, 3000], [bob, 1900]]));
  ledger = updateConnection(ledger, receipt, detail => ({ ...detail, repayments: [] }));
  assert.deepEqual(expenseContributions(ledger).get(expense), new Map([[bob, 1900]]));
});

test('commercial refunds link to ordinary purchases without a person and share the repayment limit', async () => {
  let { ledger, expense, receipt, euro, person } = fixture();
  ledger = updateConnection(ledger, receipt, detail => ({ ...detail, personId: "" }));
  ledger.annotations = mergeAnnotations();
  ledger.annotations.transactions[receipt] = { category: 'income:commercial-refund', cadence: 'once' };
  const purchase = transactionById(ledger, expense)!;
  const refund = transactionById(ledger, receipt)!;
  const editor = (transaction: typeof refund) => linkSection(ledger, transaction);
  assert.match(editor(refund), /data-open-link/);
  await assert.rejects(linkPayments(ledger, receipt, euro, "refund"), /outgoing payment/);
  ledger = await linkPayments(ledger, receipt, expense, "refund");
  assert.equal(ledger.connections!.transactions[receipt].repayments![0].person, undefined);
  assert.match(editor(refund), /Refund<\/span>.*Unlink/s);
  assert.doesNotMatch(editor(refund), /data-open-link/);
  assert.match(editor(purchase), /Your cost · CHF\s70\.00/);
  // Each side opens the other's editor, and either can end the link.
  assert.ok(editor(refund).includes(`data-open-editor="${expense}"`));
  assert.ok(editor(purchase).includes(`data-open-editor="${receipt}"`));
  assert.match(editor(purchase), new RegExp(`Refund</span>.*Unlink`, "s"));
  ledger.annotations!.transactions[receipt].category = '';
  validateLedger(ledger);

  ledger.quotes = [fxQuote('EUR', 'CHF', '3.51')];
  assert.equal((await linkPayments(ledger, euro, expense, "repayment")).connections!.transactions[euro].repayments![0].settled, 7000);
  ledger.quotes[0].rate = '1.0';
  ledger = await linkPayments(ledger, euro, expense, "repayment");
  assert.deepEqual(expenseContributions(ledger).get(expense), new Map([['', 3000], [person, 2000]]));
  ledger = updateConnection(ledger, receipt, detail => ({ ...detail, repayments: [] }));
  assert.deepEqual(expenseContributions(ledger).get(expense), new Map([[person, 2000]]));
});

test('connections reject orphan repayments, invalid directions and unknown people', () => {
  const { ledger, expense, receipt, person } = fixture();
  assert.throws(() => updateConnection(ledger, receipt, detail => ({
    ...detail, repayments: [{ id: 'a', expense: 'missing', person, amount: 100, settled: 100 }],
  })), /existing external outgoing payment/);
  const malformed: Ledger = structuredClone(ledger);
  malformed.connections!.transactions[expense] = { personId: 'missing' };
  assert.throws(() => validateLedger(malformed), /person/);
});

test('People totals convert each payment and flag missing rates instead of showing a partial sum', () => {
  const { ledger } = fixture();
  const peoplePage = (data: Ledger, currency: string) => organizePage(data, currency, { tab: "people" });
  assert.match(peoplePage(ledger, "CHF"), /<dt>Received<\/dt><dd>Rate needed<\/dd>/);
  ledger.quotes = [
    fxQuote("EUR", "CHF", "0.95"),
    fxQuote("CHF", "EUR", "1.03"),
  ];
  assert.match(peoplePage(ledger, "CHF"), /<dt>Received<\/dt><dd><span class="amount-income">CHF\s49\.00<\/span>/);
  assert.match(peoplePage(ledger, "EUR"), /<dt>Received<\/dt><dd><span class="amount-income">€50\.90<\/span>/);
});

test('person names ignore case and use canonical capitalization in payment labels', () => {
  assert.equal(formatPersonName("élise o’neill-smith"), "Élise O’Neill-Smith");
  assert.equal(formatPersonName("Anna McDonald"), "Anna McDonald");
  const { ledger, receipt, person } = fixture();
  const [renamed] = savePerson(ledger, "ALICE SMITH", [], person);
  assert.equal(renamed.connections!.people[person].name, "Alice Smith");
  assert.throws(() => savePerson(renamed, "alice smith"), /existing person|unique/);
  const transaction = transactionById(renamed, receipt)!;
  assert.equal(personFor(renamed, { ...transaction, counterparty: "SMITH ALICE" }), person);
  const funding = { ...transaction, kind: "transfer" as const, accountId: "paypal:wallet", counterparty: "ALICE SMITH" };
  const unassigned = { ...renamed, connections: { ...renamed.connections!, transactions: {} } };
  assert.equal(personFor(unassigned, funding), "");
  assert.equal(transactionLabel(unassigned, funding), "Alice Smith");
});

test("a new person whose name's ID a renamed person holds gets another ID instead of failing the import", () => {
  const { ledger, person } = fixture();
  // Renaming twice drops the old name, which the first rename kept as an alias.
  const [renamed] = savePerson(savePerson(ledger, "Alice Example", [], person)[0], "Alice Example", [], person);
  assert.deepEqual(renamed.connections!.people[person].aliases, []);
  const people = identifyPeople(renamed).connections!.people;
  assert.deepEqual(Object.values(people).map(({ name }) => name).sort(), ["Alice Example", "Alice Smith"]);
});

test("people can be added from a transaction editor without duplicating existing names", () => {
  const [base, existing] = savePerson(emptyLedger(), "Anna Bianchi", ["Annie B"]);
  assert.deepEqual(ensurePerson(base, "anna  BIANCHI"), [base, existing]);
  assert.deepEqual(ensurePerson(base, "Annie B"), [base, existing]);
  const [next, id] = ensurePerson(base, "marco rossi");
  assert.equal(next.connections!.people[id].name, "Marco Rossi");
  assert.equal(Object.keys(next.connections!.people).length, 2);
  assert.throws(() => ensurePerson(base, "  "), /new person's name/);
});

test('merging a person moves their payments, repayments, and names; deleting one with repayments is refused', async () => {
  let { ledger, expense, receipt, person } = fixture();
  ledger = await linkPayments(ledger, receipt, expense, "repayment");
  assert.throws(() => removePerson(ledger, person), /Unlink Alice Smith's repayments/);
  let bob: string;
  [ledger, bob] = savePerson(ledger, 'Bob Jones');
  const merged = validateLedger(removePerson(ledger, person, bob));
  const transaction = transactionById(merged, receipt)!;
  assert.equal(personFor(merged, transaction), bob);
  assert.equal(merged.connections!.transactions[receipt].repayments![0].person, bob);
  assert.deepEqual(merged.connections!.people[bob].aliases, ['Alice Smith']);
});
