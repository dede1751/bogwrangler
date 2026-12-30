import { daysBetween, shift, today } from "./dates";
import type { Ledger, Money, RateHistory, Transaction } from "./model";
import { accountIndex, allTransactions, coverage, principal } from "./ledger";

/** The currencies the European Central Bank publishes rates for. The main currencies come from these. */
export const ecbCurrencies = ["AUD", "BRL", "CAD", "CHF", "CNY", "CZK", "DKK", "EUR", "GBP", "HKD", "HUF", "IDR", "ILS", "INR", "ISK",
  "JPY", "KRW", "MXN", "MYR", "NOK", "NZD", "PHP", "PLN", "RON", "SEK", "SGD", "THB", "TRY", "USD", "ZAR"];
/** Where exchange rates come from; the server allows the browser to fetch from it. */
export const ratesOrigin = "https://api.frankfurter.dev";

/** What one unit of a currency was worth in another on a day, or on the nearest day with rates. Between two that aren't main currencies, it goes through the first main one. */
function rateOn({ currencies, rates }: Ledger, currency: string, target: string, day: string) {
  if (currency === target) return 1;
  const main = currencies.includes(target) ? target : currencies[0];
  const worth = (code: string) => {
    if (code === main) return 1;
    const { from, values: { [main]: days } } = rates[code];
    return days[Math.max(0, Math.min(daysBetween(from, day), days.length - 1))];
  };
  return worth(currency) / worth(target);
}

/** Rounds half a cent away from zero. The product is first rounded to a millionth, since 35 × 0.9 gives a little less than 31.5. */
export const convert = (minor: number, rate: number) => Math.sign(minor) * Math.round(Number((Math.abs(minor) * rate).toFixed(6))) || 0;

export const valueIn = (ledger: Ledger, { minor, currency }: Money, day: string, target: string) => convert(minor, rateOn(ledger, currency, target, day));

export function transactionValueIn(ledger: Ledger, transaction: Transaction, target: string, minor = transaction.amount.minor): number {
  const { amount: { currency }, bookedOn, originalAmount, exchangeRate } = transaction;
  if (currency === target) return minor;
  // The original amount is the principal.
  const base = principal(transaction);
  if (originalAmount?.currency === target && originalAmount.minor && base) return convert(minor, Math.abs(originalAmount.minor / base));
  // A bank connection gives a rate without its currency: it is the target's when it lies near that day's rate. Revolut
  // rounds the charge up, so the amount paid is rounded down.
  const rate = rateOn(ledger, currency, target, bookedOn), charged = Number(exchangeRate);
  return Math.abs(charged / rate - 1) < 0.03 ? Math.trunc(minor * charged) : convert(minor, rate);
}

/** What payments are worth together, counting of each what `minor` returns. */
export const totalValueIn = (ledger: Ledger, transactions: Transaction[], target: string, minor: (transaction: Transaction) => number) =>
  transactions.reduce((total, transaction) => total + transactionValueIn(ledger, transaction, target, minor(transaction)), 0);

/** A currency's rates to each target since a day, which continue the known ones where those reach back as far. */
async function loadHistory(currency: string, day: string, targets: string[], known?: RateHistory): Promise<RateHistory> {
  const kept = known && known.from <= day && targets.every((target) => known.values[target]) ? known : { from: day, values: {} };
  const values = Object.fromEntries(targets.map((target) => [target, [...kept.values[target] ?? []]]));
  const url = new URL("/v2/rates", ratesOrigin);
  url.search = new URLSearchParams({
    base: currency, quotes: targets.join(), from: shift(kept.from, Math.max(0, values[targets[0]].length - 1)),
    // Other currencies come from the central banks that publish them.
    ...ecbCurrencies.includes(currency) && { providers: "ecb" },
  }).toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Exchange-rate service returned ${response.status}`);
  for (const { date, quote, rate } of await response.json() as { date: string; quote: string; rate: number }[]) {
    // The first row can be from the last business day before the first day.
    const days = values[quote], index = Math.max(0, daysBetween(kept.from, date));
    while (days.length < index) days.push(days.at(-1) ?? rate);
    days[index] = rate;
  }
  return { from: kept.from, values };
}

/** Brings the rates of every account's currency up to date, from the ledger's first day. Call it before you save new payments or other main currencies. */
export async function withRates(ledger: Ledger): Promise<Ledger> {
  const [first] = [today(), ...coverage(ledger).map(({ from }) => from), ...allTransactions(ledger).map(({ bookedOn }) => bookedOn)].sort();
  const rates: Ledger["rates"] = {};
  try {
    // One after another, since the service refuses several long ranges at a time.
    for (const currency of new Set([...accountIndex(ledger).values()].map(({ currency }) => currency))) {
      const targets = ledger.currencies.filter((target) => target !== currency);
      if (targets.length) rates[currency] = await loadHistory(currency, first, targets, ledger.rates[currency]);
    }
  } catch (cause) {
    throw new Error("Couldn't load exchange rates, so nothing was saved. Try again in a few minutes.", { cause });
  }
  return { ...ledger, rates };
}
