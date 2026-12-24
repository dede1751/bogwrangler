import { getOrAdd } from "./memo";
import type { Money } from "./model";

// Building a formatter costs far more than formatting, and pages format thousands of amounts.
const formatters = new Map<string, Intl.NumberFormat>();
export function format(money: Money, currencyDisplay: "symbol" | "code" = "symbol"): string {
  // Browsers disagree on Swiss formats, down to the separator between two currencies, so only the apostrophe is Swiss.
  const formatter = getOrAdd(formatters, `${money.currency}|${currencyDisplay}`, () =>
    new Intl.NumberFormat("en-GB", { style: "currency", currency: money.currency, currencyDisplay }));
  const amount = formatter.format(Math.abs(money.minor) / 100).replaceAll(",", "’");
  return money.minor < 0 ? `−${amount}` : amount;
}
export const isRate = (rate: unknown): rate is string =>
  typeof rate === "string" && /^\d+(\.\d+)?$/.test(rate) && Number.isFinite(Number(rate)) && Number(rate) > 0;
/** Decimal rational multiplication with half-away-from-zero rounding, without float money arithmetic. */
export function convert(value: number, rate: string): number {
  if (!Number.isSafeInteger(value)) throw new Error("Invalid money amount");
  if (!isRate(rate)) throw new Error("Invalid FX rate");
  const [whole, frac = ""] = rate.split(".");
  return scaleMinor(value, BigInt(whole + frac), 10n ** BigInt(frac.length));
}

export function scaleMinor(value: number, numerator: bigint, denominator: bigint): number {
  const result = Number((BigInt(Math.abs(value)) * numerator + denominator / 2n) / denominator) * Math.sign(value);
  if (!Number.isSafeInteger(result)) throw new Error("Converted amount exceeds safe integer range");
  return result === 0 ? 0 : result;
}

/** The sum of some amounts, or undefined while one of them has no exchange rate. */
export const sumKnown = (values: (number | undefined)[]) =>
  values.reduce<number | undefined>((sum, value) => sum === undefined || value === undefined ? undefined : sum + value, 0);
