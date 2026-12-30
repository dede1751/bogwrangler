import { getOrAdd } from "./memo";
import type { Money } from "./model";

// Building a formatter costs far more than formatting, and pages format thousands of amounts.
const formatters = new Map<string, Intl.NumberFormat>();
export function format(money: Money): string {
  // Browsers disagree on Swiss formats, down to the separator between two currencies, so only the apostrophe is Swiss.
  const formatter = getOrAdd(formatters, money.currency, () =>
    new Intl.NumberFormat("en-GB", { style: "currency", currency: money.currency }));
  const amount = formatter.format(Math.abs(money.minor) / 100).replaceAll(",", "’");
  return money.minor < 0 ? `−${amount}` : amount;
}
