import { addMonths, advanceMonths, daysBetween } from "./dates";
import { monthPeriod, reportingPeriod } from "./period";
import { coverageThrough, dailyExpenses, sortedCoverage, type FlowArgs } from "./insights";

export function spendingPace(
  month: string, category: string, today: string, ledger: FlowArgs[0], currency: string,
  source: FlowArgs[3], basis: FlowArgs[4], data: FlowArgs[5],
) {
  const ranges = sortedCoverage(ledger, source);
  const months = Array.from({ length: 4 }, (_, index) => {
    const key = addMonths(month, -index);
    const period = monthPeriod(key);
    const covered = coverageThrough(period, ranges);
    const through = covered < today ? covered : today;
    if (through < period.from || (index > 0 && through !== period.to)) return { key, issue: "No statement coverage" };
    let total = 0;
    return { key, values: [0, ...dailyExpenses(ledger, { ...period, to: through }, currency, source, basis, data, category).map(amount => total += amount)] };
  });
  const [selected, previous] = months;
  const history = months.slice(1).flatMap(month => month.values ? [month.values] : []);
  const days = Number(monthPeriod(month).to.slice(-2));
  const average = history.length ? Array.from({ length: days + 1 }, (_, day) =>
    Math.round(history.reduce((sum, values) => sum + values[Math.min(day, values.length - 1)], 0) / history.length)) : [];
  return { days, selected, previous, average, historyCount: history.length };
}

/** A year's spending so far: `values[n]` is what its first n days cost, drawn from the first day statements cover. */
export interface YearPace { year: string; from: string; through: string; values: number[] }

/** What a year had cost by the end of a day; the 29th of February counts as the 28th in a year without one. */
export function spentBy({ year, values }: YearPace, date: string) {
  const day = advanceMonths(date, 12 * (Number(year) - Number(date.slice(0, 4))));
  return values[daysBetween(`${year}-01-01`, day) + 1];
}

/**
 * Cumulative daily spending of a year and of each earlier year that statements cover completely, latest first. The
 * ledger's first year starts with its statements.
 */
export function yearlyPace(
  year: string, category: string, today: string, ledger: FlowArgs[0], currency: string,
  source: FlowArgs[3], basis: FlowArgs[4], data: FlowArgs[5],
) {
  const ranges = sortedCoverage(ledger, source);
  const pace = (key: string, complete: boolean): YearPace | undefined => {
    const period = reportingPeriod(key);
    const first = ranges.find(({ to }) => to >= period.from)?.from ?? "9999";
    const from = first > period.from ? first : period.from;
    const covered = coverageThrough({ from, to: period.to }, ranges);
    const through = covered < today ? covered : today;
    if (through < from || complete && (from > period.from || through < period.to)) return;
    let total = 0;
    return { year: key, from, through, values: [0, ...dailyExpenses(ledger, { ...period, to: through }, currency, source, basis, data, category).map(amount => total += amount)] };
  };
  const selected = pace(year, false);
  const earlier: YearPace[] = [];
  for (let key = Number(year) - 1; key >= Number(ranges[0]?.from.slice(0, 4) ?? year); key--) {
    const line = pace(String(key), true);
    if (line) earlier.push(line);
  }
  return { selected, earlier };
}
