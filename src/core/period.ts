import { advanceMonths, isDate, shift } from "./dates";

export interface Period {
  from: string;
  to: string;
}

export function monthPeriod(month: string): Period {
  const from = `${month}-01`;
  if (!isDate(from)) throw new Error("Invalid month");
  return { from, to: shift(advanceMonths(from, 1), -1) };
}

export function reportingPeriod(selection: string): Period {
  if (!selection) return { from: "0000-01-01", to: "9999-12-31" };
  if (/^\d{4}$/.test(selection)) return { from: `${selection}-01-01`, to: `${selection}-12-31` };
  return monthPeriod(selection);
}

export function inPeriod(date: string, period: Period): boolean {
  return date >= period.from && date <= period.to;
}
