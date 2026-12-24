import { advanceMonths, shift } from "./dates";
import { accountIndex, allTransactions } from "./ledger";
import type { Ledger, SourceId } from "./model";
import type { Format } from "./sources";

interface Routine { every: "quarter" | "month"; files: { format: Format; name: string }[]; perCurrency?: boolean }
/** The files to import from each bank and how often. A bank without a routine, such as one you left, only keeps its history. */
const routines: Partial<Record<SourceId, Routine>> = {
  revolut: { every: "quarter", files: [{ format: "revolut-csv", name: "CSV" }, { format: "revolut-pdf", name: "PDF" }], perCurrency: true },
  intesa: { every: "quarter", files: [{ format: "intesa-pdf", name: "Quarterly statement PDF" }] },
  paypal: { every: "quarter", files: [{ format: "paypal-csv", name: "Activity CSV with all transactions" }] },
  ubs: { every: "month", files: [{ format: "ubs-csv", name: "Account CSV" }, { format: "ubs-card-csv", name: "card CSV" }] },
};

const quarterStart = (date: string) => `${date.slice(0, 4)}-${String(Math.floor((Number(date.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, "0")}-01`;

export interface StatementPlan {
  every: Routine["every"];
  /** The days to export next. */
  from: string;
  to: string;
  files: string[];
  due: boolean; // the days are over, or for a monthly routine a month has passed
}

/** What to import next from a bank, or nothing when it has no routine. */
export function statementPlan(ledger: Pick<Ledger, "sources">, source: SourceId, today: string): StatementPlan | undefined {
  const routine = routines[source];
  if (!routine) return;
  const { every, files } = routine, names = files.map(({ name }) => name);
  const accounts = [...accountIndex(ledger).values()].filter((account) => account.source === source).map(({ id }) => id);
  const documents = Object.values(ledger.sources.documents);
  /** The last day files of a format list for an account, or for any account of the bank. */
  const last = (format: Format, account?: string) => documents.filter((d) => d.format === format).flatMap((d) => d.coverage)
    .filter((c) => !account || c.account === account).map((c) => c.to).sort().at(-1) ?? "";
  if (every === "month") {
    const until = last(files[0].format);
    return { every, from: until ? shift(until, 1) : "", to: today, files: names, due: !until || advanceMonths(until, 1) <= today };
  }
  const current = quarterStart(today), end = shift(current, -1);
  const used = (from: string, to: string) => new Set(allTransactions(ledger).filter((t) => t.bookedOn >= from && t.bookedOn <= to).map((t) => t.accountId));
  const active = used(quarterStart(end), end), known = accounts.filter((id) => active.has(id));
  // An export that prints no period ends at its last movement, so it is complete unless the bank reported a later one.
  const complete = (format: Format, account?: string) => {
    const to = last(format, account);
    return to >= end || format === "paypal-csv" && to >= quarterStart(end) && !allTransactions(ledger).some((t) => accounts.includes(t.accountId) && t.bookedOn > to && t.bookedOn <= end);
  };
  // Nothing moved in a quarter that the statements or the bank connection cover, so there is nothing to import.
  const quiet = !known.length && documents.some((d) => d.coverage.some((c) => accounts.includes(c.account) && c.to >= end));
  const lacking = quiet ? [] : routine.perCurrency && known.length ? known.flatMap((id) => files.map(({ format }) => ({ format, id })))
    : files.map(({ format }) => ({ format, id: undefined }));
  const missing = lacking.filter(({ format, id }) => !complete(format, id));
  const oldest = missing.map(({ format, id }) => last(format, id)).sort()[0];
  const from = !missing.length ? current : oldest ? quarterStart(shift(oldest, 1)) : "", to = missing.length ? end : shift(advanceMonths(current, 3), -1);
  const currencies = routine.perCurrency ? accounts.filter((id) => used(from, to).has(id)).map((id) => accountIndex(ledger).get(id)!.currency).sort() : [];
  return { every, from, to, due: missing.length > 0,
    files: routine.perCurrency ? [`${names.join(" and ")} for ${currencies.length ? currencies.join(" and ") : "each currency you used"}`] : names };
}
