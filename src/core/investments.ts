import type { Ledger, SourceId, Transaction } from "./model";
import { allTransactions, inSource, principal } from "./ledger";
import { transferTransactionIds } from "./transfers";
import { normalizeLabel, resolveAnnotation } from "./categories";
import { transactionLabel } from "./people";
import { transactionValueIn } from "./fx";
import { derived, getOrAdd } from "./memo";
import { transactionDate } from "./dates";
import { sumKnown } from "./money";

/**
 * A payment into an investment account the statements don't cover: an outgoing payment labelled Investments that pairs
 * with no tracked account. It moves savings rather than spending them, so reports count it apart from expenses.
 */
export const isContribution = (transaction: Transaction, category: string | undefined, paired: Set<string>) =>
  transaction.amount.minor < 0 && category === "expense:investments" && transaction.kind !== "fee" && !paired.has(transaction.id);

interface Holding { id: string; label: string; contributions: Transaction[] }

/** Investment accounts known only from the payments into them, one per payee, oldest payment first. */
export function investmentHoldings(ledger: Ledger): Holding[] {
  return derived(ledger, "investment holdings", () => {
    const paired = transferTransactionIds(ledger);
    const holdings = new Map<string, Holding>();
    for (const transaction of [...allTransactions(ledger)].reverse()) {
      if (!isContribution(transaction, resolveAnnotation(ledger, transaction).annotation?.category, paired)) continue;
      const label = transactionLabel(ledger, transaction);
      const id = `investment:${normalizeLabel(label)}`;
      getOrAdd(holdings, id, () => ({ id, label, contributions: [] })).contributions.push(transaction);
    }
    return [...holdings.values()];
  });
}

/**
 * What a holding received by a date from the accounts of a source, in a currency at each payment's rate; undefined
 * while a rate is missing. Without its statements, this is the money put in, not the holding's market value.
 */
export function contributed(ledger: Ledger, holding: Holding, currency: string, to = "9999", source: SourceId | "" = "") {
  const fromSource = inSource(ledger, source);
  return sumKnown(holding.contributions.filter((transaction) => transactionDate(transaction) <= to && fromSource(transaction))
    .map((transaction) => transactionValueIn(transaction, currency, ledger.quotes, -principal(transaction))));
}
