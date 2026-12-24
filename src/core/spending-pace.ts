import { addMonths, shift } from "./dates";
import { cashFlows } from "./flows";
import { monthPeriod, type Period } from "./period";
import { dailyExpenses } from "./insights";
import { coverage } from "./ledger";

type FlowArgs = Parameters<typeof cashFlows>;

function coverageThrough(period: Period, ranges: Period[]) {
  let last = shift(period.from, -1);
  for (const { from, to } of ranges) {
    if (to <= last) continue;
    if (from > shift(last, 1)) break;
    if (to >= period.to) return period.to;
    last = to;
  }
  return last;
}

export function spendingPace(
  month: string, category: string, today: string, ledger: FlowArgs[0], currency: string,
  source: FlowArgs[3], basis: FlowArgs[4], data: FlowArgs[5],
) {
  const ranges = coverage(ledger, source).sort((a, b) => a.from.localeCompare(b.from));
  const months = Array.from({ length: 4 }, (_, index) => {
    const key = addMonths(month, -index);
    const period = monthPeriod(key);
    const covered = coverageThrough(period, ranges);
    const through = covered < today ? covered : today;
    if (through < period.from || (index > 0 && through !== period.to)) return { key, issue: "No statement coverage" };
    const { daily, missing } = dailyExpenses(ledger, { ...period, to: through }, currency, source, basis, data, category);
    if (missing) return { key, issue: "Exchange rates needed" };
    let total = 0;
    return { key, values: [0, ...daily.map(amount => total += amount)] };
  });
  const [selected, previous] = months;
  const history = months.slice(1).flatMap(month => month.values ? [month.values] : []);
  const days = Number(monthPeriod(month).to.slice(-2));
  const average = history.length ? Array.from({ length: days + 1 }, (_, day) =>
    Math.round(history.reduce((sum, values) => sum + values[Math.min(day, values.length - 1)], 0) / history.length)) : [];
  return { days, selected, previous, average, historyCount: history.length };
}
