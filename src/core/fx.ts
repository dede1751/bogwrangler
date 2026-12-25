import { daysBetween, isDate, shift } from "./dates";
import type { FxQuote, Ledger, Money, Transaction } from "./model";
import { allTransactions, latestBalances, principal } from "./ledger";
import { getOrAdd } from "./memo";
import { convert, scaleMinor } from "./money";

/** The currencies reports can be shown in, so every import loads the rates they need. */
export const reportingCurrencies = ["CHF", "EUR"] as const;
export type ReportingCurrency = typeof reportingCurrencies[number];
/** Where exchange rates come from; the server allows the browser to fetch from it. */
export const ratesOrigin = "https://api.frankfurter.dev";
const converted = (minor: number, quote: FxQuote | undefined) => {
  try {
    return quote && convert(minor, quote.rate);
  } catch {
    return undefined;
  }
};

const quoteIndexes = new WeakMap<FxQuote[], Map<string, FxQuote>>();
const quoteKey = (base: string, quote: string, date: string) => `${base}|${quote}|${date}`;

export function valueIn(amount: Money, date: string, target: string, quotes: FxQuote[]): number | undefined {
  if (amount.minor === 0 || amount.currency === target) return amount.minor;
  const index = getOrAdd(quoteIndexes, quotes, () => new Map(quotes.map((q) => [quoteKey(q.base, q.quote, q.requestedDate), q])));
  return converted(amount.minor, index.get(quoteKey(amount.currency, target, date)));
}

export function transactionValueIn(transaction: Transaction, target: string, quotes: FxQuote[], minor = transaction.amount.minor): number | undefined {
  const { amount, bookedOn, originalAmount } = transaction;
  if (!minor || amount.currency === target) return minor;
  // The original amount is the principal.
  const base = principal(transaction);
  if (originalAmount?.currency === target && originalAmount.minor && base) {
    try {
      return scaleMinor(minor, BigInt(Math.abs(originalAmount.minor)), BigInt(Math.abs(base)));
    } catch {
      // Use a daily quote if the statement ratio cannot represent this amount.
    }
  }
  // A bank connection gives a rate without its currency: it is the target's when it lies near that day's rate. Revolut
  // rounds the charge up, so the amount paid is rounded down.
  const rate = Number(transaction.exchangeRate), day = valueIn({ ...amount, minor: 1e6 }, bookedOn, target, quotes);
  if (rate && day && Math.abs(rate * 1e6 / day - 1) < 0.03) return Math.trunc(minor * rate);
  return valueIn({ ...amount, minor }, bookedOn, target, quotes);
}

export function balanceValueIn(amount: Money, date: string, target: string, quotes: FxQuote[]) {
  if (!amount.minor || amount.currency === target) return amount.minor;
  const earliest = shift(date, -31);
  let latest: FxQuote | undefined;
  for (const quote of quotes)
    if (quote.base === amount.currency && quote.quote === target &&
      (!latest || quote.rateDate > latest.rateDate) && quote.rateDate <= date && quote.rateDate >= earliest) latest = quote;
  return converted(amount.minor, latest);
}

export async function fetchQuotes(ledger: Ledger, target: string, transactions?: Transaction[]): Promise<FxQuote[]> {
  const requests = new Map<string, Map<string, number>>();
  const request = ({ currency, minor }: Money, date: string) => {
    const dates = getOrAdd(requests, currency, () => new Map());
    dates.set(date, Math.max(dates.get(date) ?? 0, Math.abs(minor)));
  };
  for (const transaction of transactions ?? allTransactions(ledger))
    if (transactionValueIn(transaction, target, ledger.quotes) === undefined) request(transaction.amount, transaction.bookedOn);
  if (!transactions) for (const { amount, date } of latestBalances(ledger))
    if (valueIn(amount, date, target, ledger.quotes) === undefined) request(amount, date);
  const result: FxQuote[] = [];
  for (const [base, amounts] of requests) {
    const dates = [...amounts.keys()].sort();
    const from = shift(dates[0], -7);
    const url = new URL("/v2/rates", ratesOrigin);
    url.search = new URLSearchParams({ base, quotes: target, from, to: dates.at(-1)!, providers: "ecb" }).toString();
    const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`Exchange-rate service returned ${response.status}`);
    const raw: unknown = await response.json();
    if (!Array.isArray(raw)) throw new Error("Unexpected FX response");
    const rows = raw
      .filter((r): r is { date: string; rate: number } => r && isDate(r.date) && r.base === base && r.quote === target &&
        typeof r.rate === "number" && Number.isFinite(r.rate) && r.rate > 0)
      .sort((a, b) => b.date.localeCompare(a.date));
    for (const date of dates) {
      const row = rows.find((r) => r.date <= date);
      if (!row || daysBetween(row.date, date) > 7) continue;
      const quote: FxQuote = {
        base, quote: target, requestedDate: date, rateDate: row.date,
        rate: row.rate.toLocaleString("en-US", { useGrouping: false, maximumSignificantDigits: 21 }),
        provider: "ECB via Frankfurter",
      };
      if (valueIn({ currency: base, minor: amounts.get(date)! }, date, target, [quote]) !== undefined) result.push(quote);
    }
  }
  return result;
}

export function mergeQuotes(current: FxQuote[], incoming: FxQuote[]): FxQuote[] {
  return [...new Map([...current, ...incoming].map((quote) => [quoteKey(quote.base, quote.quote, quote.requestedDate), quote])).values()];
}

/**
 * Adds the rates every reporting currency still lacks, which after an import are those of the new movements. A rate
 * that fails to load is left out, so the import still lands and the server tries again within minutes.
 */
export async function withRates(ledger: Ledger): Promise<Ledger> {
  const loaded = (await Promise.all(reportingCurrencies.map((target) => fetchQuotes(ledger, target).catch((error) => {
    console.warn(`Couldn't load ${target} exchange rates`, error);
    return [];
  })))).flat();
  return loaded.length ? { ...ledger, quotes: mergeQuotes(ledger.quotes, loaded) } : ledger;
}
