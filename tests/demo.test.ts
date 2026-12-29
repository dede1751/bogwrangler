import { test } from "node:test";
import assert from "node:assert/strict";
import { demoLedger } from "../scripts/demo-ledger";
import { allTransactions, sourceIssues } from "../src/core/ledger";
import { validateLedger } from "../src/core/ledger-state";
import { tripExpenses } from "../src/core/people";
import { ledgerTransfers, transferDecision } from "../src/core/transfers";

test("the demo ledger is valid, the same every time, and leaves only a few things to do", async () => {
  const ledger = await demoLedger();
  validateLedger(ledger);
  assert.deepEqual(await demoLedger(), ledger);
  assert.deepEqual(Object.values(sourceIssues(ledger)).flat(), []);
  assert.equal(new Set(allTransactions(ledger).map(({ bookedOn }) => bookedOn.slice(0, 7))).size, 12);
  const decisions = ledgerTransfers(ledger).map((pair) => transferDecision(pair, ledger.transferDecisions));
  assert.deepEqual([decisions.filter((decision) => decision === "confirmed").length, decisions.filter((decision) => !decision).length], [12, 1]);
  assert.deepEqual([...tripExpenses(ledger)].map(([id, payments]) => [ledger.trips![id], payments.length]).sort(), [["Copenhagen", 6], ["Lisbon", 8]]);
});
