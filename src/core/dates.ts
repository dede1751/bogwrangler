import type { Transaction } from "./model";

/** The day a transaction is reported on: the day you paid where the statement prints it, else the day the money moved. */
export function transactionDate({ paidOn, valuedOn, bookedOn }: Transaction): string {
  return paidOn ?? valuedOn ?? bookedOn;
}

/** Today where this runs, as an ISO date. */
export const today = () => new Date().toLocaleDateString("sv-SE");

export const dayNumber = (date: string) => Date.parse(date) / 864e5;
export const daysBetween = (from: string, to: string) => dayNumber(to) - dayNumber(from);
export const shift = (date: string, days: number) => new Date((dayNumber(date) + days) * 864e5).toISOString().slice(0, 10);

export function advanceMonths(date: string, months: number): string {
  const end = new Date(date);
  const day = end.getUTCDate();
  end.setUTCMonth(end.getUTCMonth() + months + 1, 0);
  end.setUTCDate(Math.min(day, end.getUTCDate()));
  return end.toISOString().slice(0, 10);
}

export const addMonths = (month: string, count: number) => advanceMonths(`${month}-01`, count).slice(0, 7);
/** Every month from the first to the last, as YYYY-MM keys. */
export function monthRange(first: string, last: string) {
  const months: string[] = [];
  for (let month = first; month <= last; month = addMonths(month, 1)) months.push(month);
  return months;
}

export const isDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  new Date(`${value}T00:00Z`).getUTCDate() === Number(value.slice(8)); // an impossible day is invalid or lands in the next month
