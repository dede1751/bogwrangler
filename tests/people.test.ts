import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyLedger, type Ledger } from '../src/core/model';
import { ensurePerson, identifyPeople, transactionLabel, formatPersonName, savePerson, expenseContributions, removeRepayment, setPayee } from '../src/core/people';
import { linkPayments } from '../src/core/links';
import { linksOf, transactionById } from '../src/core/ledger';
import { validateLedger } from '../src/core/ledger-state';
import { personFor } from '../src/core/categories';
import { linkSection } from '../src/ui/people';
import { organizePage } from '../src/ui/organize';
import { removePayee } from '../src/core/organize';
import { ledger as makeLedger, movement, statement, withRates } from './fixtures';

function fixture() {
  const expense = { ...movement("expense", "CHF", -10000, "CHF", "payment"), counterparty: "Restaurant", counterpartyType: "business" } as const;
  const receipt = { ...movement("receipt", "CHF", 3000, "CHF", "payment"), counterparty: "Alice Smith", counterpartyType: "person" } as const;
  const euro = { ...receipt, ...movement("euro", "EUR", 2000, "EUR", "payment") };
  const data = identifyPeople(makeLedger([
    statement("people", [expense, receipt], { source: "paypal" }),
    statement("euro", [euro], { source: "paypal" }),
  ]));
  const person = Object.keys(data.payees)[0];
  return { ledger: data, expense: 'expense', receipt: 'receipt', euro: 'euro', person };
}

test('people use stable identities, aliases, explicit overrides', () => {
  const { ledger, person, receipt } = fixture();
  assert.equal(Object.keys(ledger.payees).length,1);
  const transaction = transactionById(ledger, receipt)!;
  assert.equal(personFor(ledger,transaction), person);
  const [renamed]=savePerson(ledger,'Alice Example',['Alice Smith','A. Smith'],person);
  assert.throws(()=>savePerson(renamed,'Alice Smith'),/existing person|unique/);
  assert.throws(()=>savePerson(renamed,'Bob Jones',['A. Smith']),/unique/); // it would take Alice's payments from her
  assert.equal(personFor(renamed,{...transaction,counterparty:'A. Smith'}),person);
  const cleared = validateLedger(setPayee(renamed, receipt, ""));
  assert.equal(personFor(cleared,transaction),'');
  assert.equal(transactionLabel(cleared,transaction),'Alice Smith');
});

test('a receipt links up to what one expense has left, using the assigned person and booked-date rate', () => {
  let { ledger, expense, receipt, euro, person } = fixture();
  let bob: string;
  [ledger, bob] = savePerson(ledger, 'Bob Jones');
  ledger = linkPayments(ledger, receipt, expense, "repayment");
  assert.throws(() => linkPayments(ledger, receipt, expense, "repayment"), /Unlink the existing repayment/);
  ledger = setPayee(ledger, euro, "");
  assert.throws(() => linkPayments(ledger, euro, expense, "repayment"), /Save a person/);
  ledger = setPayee(ledger, euro, bob);
  // EUR 20.00 is worth CHF 70.20 here, more than the CHF 70.00 the purchase has left.
  const capped = linkPayments(withRates(ledger, { EURCHF: 3.51 }), euro, expense, "repayment");
  assert.deepEqual(linksOf(capped, euro).map(({ amount, settled }) => [amount, settled]), [[1994, 7000]]);
  validateLedger(capped);
  ledger = linkPayments(withRates(ledger, { EURCHF: 0.95 }), euro, expense, "repayment");
  assert.equal(linksOf(ledger, euro)[0].amount, 2000);
  assert.deepEqual(expenseContributions(ledger).get(expense), new Map([[person, 3000], [bob, 1900]]));
  ledger = removeRepayment(ledger, linksOf(ledger, receipt)[0].id);
  assert.deepEqual(expenseContributions(ledger).get(expense), new Map([[bob, 1900]]));
});

test('commercial refunds link to ordinary purchases without a person and share the repayment limit', async () => {
  let { ledger, expense, receipt, euro, person } = fixture();
  ledger = { ...ledger, annotations: { [receipt]: { category: 'income:commercial-refund', cadence: 'once', payee: "" } } };
  const purchase = transactionById(ledger, expense)!;
  const refund = transactionById(ledger, receipt)!;
  const editor = (transaction: typeof refund) => linkSection(ledger, transaction);
  assert.match(editor(refund), /data-open-link/);
  assert.throws(() => linkPayments(ledger, receipt, euro, "refund"), /outgoing payment/);
  ledger = linkPayments(ledger, receipt, expense, "refund");
  assert.equal(linksOf(ledger, receipt)[0].type, 'refund');
  assert.match(editor(refund), /Refund<\/span>.*Unlink/s);
  assert.doesNotMatch(editor(refund), /data-open-link/);
  assert.match(editor(purchase), /Your cost · CHF\s70\.00/);
  // Each side opens the other's editor, and either can end the link.
  assert.ok(editor(refund).includes(`data-open-editor="${expense}"`));
  assert.ok(editor(purchase).includes(`data-open-editor="${receipt}"`));
  assert.match(editor(purchase), new RegExp(`Refund</span>.*Unlink`, "s"));
  ledger = { ...ledger, annotations: { [receipt]: { category: '', cadence: 'once', payee: '' } } };
  validateLedger(ledger);

  assert.equal(linksOf(linkPayments(withRates(ledger, { EURCHF: 3.51 }), euro, expense, "repayment"), euro)[0].settled, 7000);
  ledger = linkPayments(ledger, euro, expense, "repayment");
  assert.deepEqual(expenseContributions(ledger).get(expense), new Map([['', 3000], [person, 2000]]));
  ledger = removeRepayment(ledger, linksOf(ledger, receipt)[0].id);
  assert.deepEqual(expenseContributions(ledger).get(expense), new Map([[person, 2000]]));
});

test('a ledger rejects orphan repayments, repayments without a person and unknown payees', () => {
  const { ledger, expense, receipt, person } = fixture();
  const link = { type: 'repayment', receipt, expense, amount: 100, settled: 100 } as const, annotations = { [receipt]: { payee: person } };
  validateLedger({ ...ledger, annotations, repayments: { a: link } });
  assert.throws(() => validateLedger({ ...ledger, annotations, repayments: { a: { ...link, expense: 'missing' } } }), /existing external outgoing payment/);
  assert.throws(() => validateLedger({ ...ledger, repayments: { a: link }, annotations: { [receipt]: { payee: '' } } }), /needs a person/);
  assert.throws(() => validateLedger({ ...ledger, annotations: { [expense]: { payee: 'person:abc' } } }), /payment label/);
});

test('People totals convert each payment', () => {
  const ledger = withRates(fixture().ledger, { EURCHF: 0.95, CHFEUR: 1.03 });
  const peoplePage = (data: Ledger, currency: string) => organizePage(data, currency, { tab: "people" });
  assert.match(peoplePage(ledger, "CHF"), /<dt>Received<\/dt><dd><span class="amount-income">CHF\s49\.00<\/span>/);
  assert.match(peoplePage(ledger, "EUR"), /<dt>Received<\/dt><dd><span class="amount-income">€50\.90<\/span>/);
});

test('person names ignore case and use canonical capitalization in payment labels', () => {
  assert.equal(formatPersonName("élise o’neill-smith"), "Élise O’Neill-Smith");
  assert.equal(formatPersonName("Anna McDonald"), "Anna McDonald");
  const { ledger, receipt, person } = fixture();
  const [renamed] = savePerson(ledger, "ALICE SMITH", [], person);
  assert.equal(renamed.payees[person].name, "Alice Smith");
  assert.throws(() => savePerson(renamed, "alice smith"), /existing person|unique/);
  const transaction = transactionById(renamed, receipt)!;
  assert.equal(personFor(renamed, { ...transaction, counterparty: "SMITH ALICE" }), person);
  const funding = { ...transaction, kind: "transfer" as const, accountId: "paypal:wallet", counterparty: "ALICE SMITH" };
  assert.equal(personFor(renamed, funding), "");
  assert.equal(transactionLabel(renamed, funding), "Alice Smith");
});

test("a new person whose name's ID a renamed person holds gets another ID instead of failing the import", () => {
  const { ledger, person } = fixture();
  // Renaming twice drops the old name, which the first rename kept as an alias.
  const [renamed] = savePerson(savePerson(ledger, "Alice Example", [], person)[0], "Alice Example", [], person);
  assert.deepEqual(renamed.payees[person].aliases, []);
  const people = identifyPeople(renamed).payees;
  assert.deepEqual(Object.values(people).map(({ name }) => name).sort(), ["Alice Example", "Alice Smith"]);
});

test("people can be added from a transaction editor without duplicating existing names", () => {
  const [base, existing] = savePerson(emptyLedger(), "Anna Bianchi", ["Annie B"]);
  assert.deepEqual(ensurePerson(base, "anna  BIANCHI"), [base, existing]);
  assert.deepEqual(ensurePerson(base, "Annie B"), [base, existing]);
  const [next, id] = ensurePerson(base, "marco rossi");
  assert.equal(next.payees[id].name, "Marco Rossi");
  assert.equal(Object.keys(next.payees).length, 2);
  assert.throws(() => ensurePerson(base, "  "), /new person's name/);
});

test('merging a person moves their payments, repayments, and names; deleting one with repayments is refused', async () => {
  let { ledger, expense, receipt, person } = fixture();
  ledger = linkPayments(ledger, receipt, expense, "repayment");
  assert.throws(() => removePayee(ledger, person), /Unlink Alice Smith's repayments/);
  let bob: string;
  [ledger, bob] = savePerson(ledger, 'Bob Jones');
  const merged = validateLedger(removePayee(ledger, person, bob));
  const transaction = transactionById(merged, receipt)!;
  assert.equal(personFor(merged, transaction), bob);
  assert.deepEqual(expenseContributions(merged).get(expense), new Map([[bob, 3000]]));
  assert.deepEqual(merged.payees[bob].aliases, ['Alice Smith']);
});

test('a repayment keeps its person when their names change or go to someone else', () => {
  const { ledger, expense, receipt, person } = fixture();
  const linked = linkPayments(ledger, receipt, expense, "repayment");
  const moved = validateLedger({ ...linked, payees: { [person]: { name: 'Alice Jones', aliases: [] }, 'person:b0b': { name: 'Alice Smith', aliases: [] } } });
  assert.deepEqual(expenseContributions(moved).get(expense), new Map([[person, 3000]]));
});
