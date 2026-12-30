import { allTransactions, inSource, transactionById } from "./ledger";
import { resolveAnnotation } from "./categories";
import type { Ledger } from "./model";
import { identifyPeople } from "./people";
import { confirmedTransfers } from "./transfers";

/** Labels what imports and bank connections added: the people payments name, PayPal purchases and refunds. */
export const labelImport = (ledger: Ledger) => labelPayPal(identifyPeople(ledger));

/** Labels unlabelled PayPal purchases from the confirmed bank payment that funded them, and refunds. Businesses' own defaults, set in Organize, cover the rest. */
export function labelPayPal(ledger: Ledger) {
  const transactions = allTransactions(ledger);
  const fromPayPal = inSource(ledger, "paypal");
  const { categories } = ledger, annotations = { ...ledger.annotations };
  for (const { debitId, creditId } of confirmedTransfers(ledger)) {
    const funding = transactionById(ledger, creditId)!;
    if (!fromPayPal(funding) || !funding.relatedReference) continue;
    const purchase = transactions.find((transaction) => transaction.accountId === funding.accountId && transaction.reference === funding.relatedReference);
    const { description: _, payee: __, ...label } = annotations[debitId] ?? {};
    if (purchase && categories[label.category ?? ""]?.direction === "expense" && annotations[purchase.id]?.category === undefined)
      annotations[purchase.id] = { ...annotations[purchase.id], ...label };
  }
  // A refund is labelled only while its category exists.
  if (categories["income:commercial-refund"]) for (const transaction of transactions)
    if (transaction.kind === "payment" && transaction.amount.minor > 0 && /^(Rimborso di|Storno) pagamento/i.test(transaction.description)
      && !resolveAnnotation({ ...ledger, annotations }, transaction).annotation)
      annotations[transaction.id] = { ...annotations[transaction.id], category: "income:commercial-refund", cadence: "once" };
  return { ...ledger, annotations };
}
