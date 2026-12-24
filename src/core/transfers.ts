import { dayNumber, isDate, transactionDate } from "./dates";
import { isRecord, isSourceId, type Ledger, type TransferCandidate, type TransferRule, type Transaction } from "./model";
import { accountIndex, allTransactions, isPayPalFunding, principal, transactionById } from "./ledger";
import { fold, hash } from "./identity";
import { derived, getOrAdd } from "./memo";

const transferPairId = (debit: string, credit: string) => hash(`${debit}:${credit}`);

const normalized = (s: string) => fold(s).replace(/[^a-z0-9]/g, "");
const accountIdentifier = (value: string) => value.replace(/\s/g, "").toUpperCase();
export const transferAmountsMatch = (a: Transaction, b: Transaction) =>
  a.amount.currency !== b.amount.currency || principal(a) === -principal(b);

export function findTransfers(ledger: Pick<Ledger, "sources">): TransferCandidate[] {
  const txs = allTransactions(ledger);
  const accounts = accountIndex(ledger);
  const source = (transaction: Transaction) => accounts.get(transaction.accountId)?.source;
  const result: TransferCandidate[] = [];
  const identity = (a: Transaction, b: Transaction) => {
    const identifier = accountIdentifier(a.counterpartyAccount ?? "");
    if (!/^[A-Z0-9]{11,34}$/.test(identifier)) return false;
    const owns = ({ accountId }: Transaction) => accounts.get(accountId)!.identifiers.some((value) => accountIdentifier(value) === identifier);
    return owns(b) && !owns(a);
  };
  const credits = new Map<number, Transaction[]>();
  for (const credit of txs.filter((transaction) => transaction.amount.minor > 0 && transaction.kind !== "fee"))
    getOrAdd(credits, dayNumber(credit.bookedOn), () => []).push(credit);
  for (const debit of txs) {
    if (debit.amount.minor >= 0 || debit.kind === "fee") continue;
    const day = dayNumber(debit.bookedOn);
    const from = source(debit);
    const debitPrincipal = -principal(debit);
    for (let offset = 7; offset >= -7; offset--)
      for (const credit of credits.get(day + offset) ?? []) {
        if (debit.accountId === credit.accountId) continue;
        const to = source(credit);
        const paypalLink = isPayPalFunding(credit) && from !== "paypal" && /paypal/i.test(debit.description) ||
          from === "paypal" && /^Trasferimento avviato/.test(debit.description) && to !== "paypal" && /paypal/i.test(credit.description);
        const revolutFunding = to === "revolut" && from !== "revolut" && /\brevolut\b/i.test(debit.description) &&
          /(?:Google Pay|Apple Pay|card) deposit|Top.up/i.test(credit.description);
        const matchingFundingDate = revolutFunding && debit.valuedOn === credit.bookedOn;
        const wiseFunding = offset === 0 && from === "revolut" && to === "wise" &&
          /^SWIFT transfer to Wise Payments Limited(?:\n|$)/i.test(debit.description) && credit.description === "Topped up account";
        if (revolutFunding && debit.valuedOn && !matchingFundingDate) continue;
        if (Math.abs(offset) > 4 && !paypalLink && !matchingFundingDate) continue;
        const creditGross = principal(credit);
        const same = debit.amount.currency === credit.amount.currency && debitPrincipal === creditGross;
        // Statements print the other leg's amount with or without the movement's sign.
        const debitOriginal = debit.originalAmount?.currency === credit.amount.currency ? Math.abs(debit.originalAmount.minor) : undefined;
        const creditOriginal = credit.originalAmount?.currency === debit.amount.currency ? Math.abs(credit.originalAmount.minor) : undefined;
        const debitMatches = debitOriginal === credit.amount.minor || debitOriginal === creditGross;
        const creditMatches = creditOriginal === -debit.amount.minor || creditOriginal === debitPrincipal;
        const fx = debit.amount.currency !== credit.amount.currency && (debitMatches || creditMatches) &&
          (debitOriginal === undefined || debitMatches) && (creditOriginal === undefined || creditMatches);
        if (!same && !fx) continue;
        const accountMatch = identity(debit, credit) || identity(credit, debit);
        const names = normalized(debit.counterparty ?? "");
        const namesMatch = names.length > 5 && names === normalized(credit.counterparty ?? "");
        const wiseWithdrawal = same && namesMatch && from === "wise" && to === "ubs" &&
          /^Sent money to /i.test(debit.description) && /\bWise\s+Payments\s+Ltd\./i.test(credit.description);
        const exchange = fx && debit.kind === "exchange" && credit.kind === "exchange";
        const transferLike = debit.kind === "transfer" && credit.kind === "transfer";
        if (!accountMatch && !exchange && !transferLike && !paypalLink && !revolutFunding && !wiseWithdrawal) continue;
        const reasons = [same ? "Equal and opposite principal" : "Statement-provided original FX amount matches", `${Math.abs(offset)} day booking gap`,
          ...([[accountMatch, "Counterparty account matches an owned account"], [exchange, "Both legs are currency exchanges"],
            [revolutFunding, "Revolut card deposit matches a bank Revolut payment"], [matchingFundingDate, "Bank value date matches Revolut deposit date"],
            [wiseFunding && same, "Revolut payment to Wise matches a same-day Wise top-up"], [paypalLink, "PayPal funding or withdrawal matches a bank PayPal entry"],
            [wiseWithdrawal, "UBS credit names Wise and matches the withdrawal recipient"], [namesMatch, "Counterparty names match"]] as const)
            .flatMap(([applies, reason]) => applies ? [reason] : [])];
        result.push({
          id: transferPairId(debit.id, credit.id), debitId: debit.id, creditId: credit.id, reasons,
          confidence: accountMatch || exchange || wiseWithdrawal || ((paypalLink || revolutFunding || wiseFunding) && same) ? "high" : "possible",
        });
      }
  }
  const references = new Map(txs.filter((t) => t.reference).reverse().map((t) => [`${t.accountId}:${t.reference}`, t]));
  const funding = txs.filter(isPayPalFunding);
  const recipients = new Map(funding.map((credit) =>
    [credit.id, credit.counterparty ?? references.get(`${credit.accountId}:${credit.relatedReference}`)?.counterparty ?? ""]));
  const recipientMatches = ({ creditId, debitId }: TransferCandidate) => {
    const words = fold(recipients.get(creditId) ?? "").match(/[a-z]{3,}/g) ?? [];
    const description = normalized(transactionById(ledger, debitId)!.description);
    return words.length >= 2 && words.every((word) => description.includes(word));
  };
  const byCredit = new Map<string, TransferCandidate[]>();
  for (const candidate of result) getOrAdd(byCredit, candidate.creditId, () => []).push(candidate);
  for (const credit of funding) {
    const preferred = byCredit.get(credit.id)?.filter(recipientMatches);
    if (preferred?.length) byCredit.set(credit.id, preferred);
  }
  // Equal repeated card charges can be paired in statement order when the whole group balances.
  const groups = new Map<string, Transaction[]>();
  for (const credit of funding) {
    const key = JSON.stringify([credit.accountId, credit.bookedOn, credit.amount.minor, normalized(recipients.get(credit.id)!)]);
    getOrAdd(groups, key, () => []).push(credit);
  }
  for (const credits of groups.values()) {
    // Statement order is only known within one file, so the group must share one.
    const shared = (rows: Transaction[]) => rows[0].seen.find(({ document }) => rows.every((row) => row.seen.some((s) => s.document === document)))?.document;
    const file = shared(credits);
    if (credits.length < 2 || !file) continue;
    const matches = credits.map((credit) => byCredit.get(credit.id) ?? []);
    const debits = [...new Set(matches.flat().map((candidate) => candidate.debitId))].map((id) => transactionById(ledger, id)!);
    if (debits.length !== credits.length || matches.some((items) => items.length !== debits.length) ||
      matches.flat().some((candidate) => !recipientMatches(candidate)) ||
      debits.some((debit) => debit.valuedOn !== credits[0].bookedOn || debit.accountId !== debits[0].accountId) || !shared(debits)) continue;
    const inFile = (rows: Transaction[], document = shared(rows)!) => rows.sort((a, b) => a.seen.find((s) => s.document === document)!.position
      .localeCompare(b.seen.find((s) => s.document === document)!.position, undefined, { numeric: true }));
    inFile(debits);
    inFile([...credits], file).forEach((credit, index) => {
      const pair = byCredit.get(credit.id)!.find(({ debitId }) => debitId === debits[index].id)!;
      pair.reasons.push("Repeated same-day funding matches recipient, value date and group total; paired in statement order");
      byCredit.set(credit.id, [pair]);
    });
  }
  const retained = new Set([...byCredit.values()].flat());
  const candidates = result.filter((candidate) => retained.has(candidate));
  // Ambiguous candidates remain visible and are never auto-paired.
  const uses = new Map<string, number>();
  for (const id of candidates.flatMap((c) => [c.debitId, c.creditId])) uses.set(id, (uses.get(id) ?? 0) + 1);
  for (const c of candidates)
    if (uses.get(c.debitId)! > 1 || uses.get(c.creditId)! > 1) {
      c.confidence = "possible";
      c.reasons.push("Multiple possible matches; review both legs");
    }
  return candidates.sort((a, b) => a.confidence.localeCompare(b.confidence));
}

export function transferDecision(candidate: TransferCandidate, decisions: Record<string, "confirmed" | "rejected">) {
  return decisions[candidate.id] ?? (candidate.confidence === "high" ? "confirmed" : undefined);
}

type TransferLedger = Pick<Ledger, "sources" | "transferDecisions" | "transferLinks" | "transferRules" | "connections">;

// Detected pairs depend only on the statements, so edits elsewhere in the ledger keep them.
const detectedTransfers = new WeakMap<object, TransferCandidate[]>();

/** Both sides of every repayment and refund link. */
const repaidIds = ({ connections }: Pick<Ledger, "connections">) => new Set(Object.entries(connections?.transactions ?? {}).flatMap(([receipt, { repayments = [] }]) =>
  repayments.length ? [receipt, ...repayments.flatMap(({ expense }) => expense ?? [])] : []));

/** Detected transfers plus the pairs the user linked, which replace any detected pair sharing a leg. */
export const ledgerTransfers = (ledger: Omit<TransferLedger, "transferDecisions">) => derived(ledger, "transfers", () => {
  let detected = getOrAdd(detectedTransfers, ledger.sources, () => findTransfers(ledger));
  // A payment linked as a repayment or refund only becomes a transfer when you confirm it.
  const repaid = repaidIds(ledger);
  if (repaid.size) detected = detected.map((candidate) => candidate.confidence === "high" && (repaid.has(candidate.debitId) || repaid.has(candidate.creditId))
    ? { ...candidate, confidence: "possible" as const, reasons: [...candidate.reasons, "A payment already has a repayment or refund link"] } : candidate);
  const links = Object.entries(ledger.transferLinks ?? {});
  if (!links.length) return detected;
  const linked = links.map(([debitId, creditId]): TransferCandidate => {
    const debit = transactionById(ledger, debitId), credit = transactionById(ledger, creditId);
    if (!debit || !credit || debit.amount.minor >= 0 || credit.amount.minor <= 0) throw new Error("Invalid transfer link");
    if (!transferAmountsMatch(debit, credit)) throw new Error("Same-currency transfers must match after fees.");
    return { id: transferPairId(debitId, creditId), debitId, creditId, confidence: "high", reasons: ["Linked manually"], link: debitId };
  });
  const legs = new Set(linked.flatMap(({ debitId, creditId }) => [debitId, creditId]));
  return [...linked, ...detected.filter(({ debitId, creditId }) => !legs.has(debitId) && !legs.has(creditId))];
});

/** The pairs that count as transfers: confirmed by a decision, or matched with high confidence. */
export const confirmedTransfers = (ledger: TransferLedger) => derived(ledger, "confirmed transfers", () =>
  ledgerTransfers(ledger).filter((candidate) => transferDecision(candidate, ledger.transferDecisions) === "confirmed"));

/** Both legs of every confirmed transfer. The set is shared for a ledger revision, so callers must not change it. */
export const confirmedTransactionIds = (ledger: TransferLedger) => derived(ledger, "confirmed transaction IDs", () => {
  const legs = confirmedTransfers(ledger).flatMap(({ debitId, creditId }) => [debitId, creditId]);
  const ids = new Set(legs);
  if (ids.size < legs.length)
    throw new Error("A transaction is confirmed in multiple transfer pairs. Undo the conflicting pair before confirming another.");
  return ids;
});

/** Links two payments as one transfer; the outgoing and incoming legs may be given in either order. */
export function linkTransfer(ledger: Ledger, key: string, other: string): Ledger {
  const amount = (id: string) => transactionById(ledger, id)?.amount.minor ?? 0;
  const [debit, credit] = [key, other].sort((a, b) => amount(a) - amount(b));
  if (amount(debit) >= 0 || amount(credit) <= 0) throw new Error("Choose a payment in the opposite direction.");
  if (Object.entries(ledger.transferLinks ?? {}).flat().some((linked) => linked === debit || linked === credit))
    throw new Error("Unlink the existing transfer first.");
  // The link replaces an earlier decision on the same pair.
  const { [transferPairId(debit, credit)]: _, ...transferDecisions } = ledger.transferDecisions;
  const next = { ...ledger, transferLinks: { ...ledger.transferLinks, [debit]: credit }, transferDecisions };
  // Throws when same-currency amounts differ.
  ledgerTransfers(next);
  return next;
}

/** Confirms or separates a transfer pair; separating a linked pair removes its link. */
export function decideTransfer(ledger: Ledger, id: string, decision: "confirmed" | "rejected"): Ledger {
  const candidate = ledgerTransfers(ledger).find((candidate) => candidate.id === id);
  if (!candidate) throw new Error("This pair has changed. Review the current transfers again.");
  if (candidate.link && decision === "rejected") {
    const { [candidate.link]: _, ...transferLinks } = ledger.transferLinks!;
    return { ...ledger, transferLinks };
  }
  const next = { ...ledger, transferDecisions: { ...ledger.transferDecisions, [id]: decision } };
  // Throws when a leg would be confirmed in two pairs.
  confirmedTransactionIds(next);
  return next;
}

export const isTransferRule = (value: unknown): value is TransferRule => isRecord(value) && isSourceId(value.from) && isSourceId(value.to) &&
  value.from !== value.to && typeof value.text === "string" && value.text.trim().length >= 3 && value.text.length <= 100 && isDate(value.since);

export function addTransferRule(ledger: Ledger, { from, to, text, since }: Record<keyof TransferRule, string>): Ledger {
  const rule = { from, to, text: text.trim(), since };
  if (from === to) throw new Error("Choose two different sources.");
  if (!isTransferRule(rule)) throw new Error("Enter at least three letters of the statement text and a start date.");
  const next = { ...ledger, transferRules: [...ledger.transferRules ?? [], rule] };
  if (new Set(next.transferRules.map((rule) => JSON.stringify(rule))).size < next.transferRules.length) throw new Error("That rule already exists.");
  return next;
}

export function removeTransferRule(ledger: Ledger, key: string): Ledger {
  const { transferRules = [], ...rest } = ledger;
  const kept = transferRules.filter((rule) => JSON.stringify(rule) !== key);
  return kept.length ? { ...rest, transferRules: kept } : rest;
}

/**
 * Outgoing payments a transfer rule covers that no confirmed pair holds, with their rule: the other side's statement
 * may never list them. Separating a payment's pair, or linking a repayment to it, keeps it out.
 */
export const ruleTransfers = (ledger: TransferLedger) => derived(ledger, "rule transfers", () => {
  const found = new Map<string, TransferRule>();
  const rules = (ledger.transferRules ?? []).map((rule) => ({ rule, text: fold(rule.text.trim()) }));
  if (!rules.length) return found;
  const accounts = accountIndex(ledger);
  const excluded = new Set([...confirmedTransactionIds(ledger), ...repaidIds(ledger),
    ...ledgerTransfers(ledger).filter((candidate) => transferDecision(candidate, ledger.transferDecisions) === "rejected").map(({ debitId }) => debitId)]);
  for (const transaction of allTransactions(ledger)) {
    if (transaction.amount.minor >= 0 || transaction.kind === "fee" || excluded.has(transaction.id)) continue;
    const printed = fold(`${transaction.description}\n${transaction.counterparty ?? ""}`);
    const match = rules.find(({ rule, text }) => accounts.get(transaction.accountId)!.source === rule.from &&
      transactionDate(transaction) >= rule.since && printed.includes(text));
    if (match) found.set(transaction.id, match.rule);
  }
  return found;
});

/** Payments out that a confirmed pair or a rule makes transfers, with the pairs' incoming legs. The set is shared, so callers must not change it. */
export const transferTransactionIds = (ledger: TransferLedger) => derived(ledger, "transfer transaction IDs", () =>
  new Set([...confirmedTransactionIds(ledger), ...ruleTransfers(ledger).keys()]));

/** Transactions that move money between your own accounts. The set is shared for a ledger revision, so callers must not change it. */
export const internalTransactionIds = (ledger: TransferLedger) => derived(ledger, "internal", () =>
  new Set([...transferTransactionIds(ledger), ...allTransactions(ledger).filter(isPayPalFunding).map(({ id }) => id)]));
