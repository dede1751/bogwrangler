import type { Period } from "./period";
import { advanceMonths, daysBetween } from "./dates";

export const subscriptionEnd = (date: string) => advanceMonths(date, 12);

export function subscriptionSlice(date: string, period: Period) {
  const days = daysBetween(date, subscriptionEnd(date));
  const from = Math.max(0, daysBetween(date, period.from));
  const to = Math.min(days, daysBetween(date, period.to) + 1);
  if (from < to) return { from, to, days };
}

export function allocate(value: number, { from, to, days }: NonNullable<ReturnType<typeof subscriptionSlice>>) {
  // Round cumulative amounts so adjacent periods sum to the original charge.
  const cumulative = (day: number) => (BigInt(value) * BigInt(day) + BigInt(days) / 2n) / BigInt(days);
  return Number(cumulative(to) - cumulative(from));
}
