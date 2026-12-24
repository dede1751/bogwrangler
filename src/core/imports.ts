import { allTransactions, inSource, transactionById } from "./ledger";
import { categoryIndex, mergeAnnotations, resolveAnnotation } from "./categories";
import type { Ledger } from "./model";
import { identifyPeople } from "./people";
import { confirmedTransfers } from "./transfers";

/** Labels what imports and bank connections added: the people payments name, and PayPal purchases. */
export const labelImport = (ledger: Ledger) => labelPayPal(identifyPeople(ledger));

/** Labels unlabelled PayPal purchases from the confirmed bank payment that funded them, and PayPal's refunds. Businesses' own defaults, set in Organize, cover the rest. */
export function labelPayPal(ledger: Ledger) {
  const transactions = allTransactions(ledger);
  const fromPayPal = inSource(ledger, "paypal");
  const annotations = mergeAnnotations(ledger.annotations);
  const categories = categoryIndex(ledger);
  for (const { debitId, creditId } of confirmedTransfers(ledger)) {
    const funding = transactionById(ledger, creditId)!;
    if (!fromPayPal(funding) || !funding.relatedReference) continue;
    const purchase = transactions.find((transaction) => transaction.accountId === funding.accountId && transaction.reference === funding.relatedReference);
    const bank = annotations.transactions[debitId];
    if (purchase && bank && categories.get(bank.category)?.direction === "expense" && !annotations.transactions[purchase.id]) {
      const { description: _, ...label } = bank;
      annotations.transactions[purchase.id] = label;
    }
  }
  // A refund is labelled only while its category exists.
  if (categories.has("income:commercial-refund")) for (const transaction of transactions)
    if (fromPayPal(transaction) && transaction.kind === "payment" && transaction.amount.minor > 0 && /^Rimborso di pagamento/.test(transaction.description)
      && !annotations.transactions[transaction.id] && !resolveAnnotation({ ...ledger, annotations }, transaction).annotation)
      annotations.transactions[transaction.id] = { category: "income:commercial-refund", cadence: "once" };
  return { ...ledger, annotations };
}
