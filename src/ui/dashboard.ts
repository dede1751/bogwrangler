import { widgetTitles, type DashboardProfile, type DashboardWidget, type WidgetOptions, type WidgetPlacement } from "../core/dashboard";
import { byGroup, expenseGroups, orderByAmount, type CashFlows, type Item, type topPayees } from "../core/flows";
import { daysBetween, monthRange, shift, transactionDate } from "../core/dates";
import { sumKnown } from "../core/money";
import { balanceValueIn } from "../core/fx";
import { spentBy, type spendingPace, type YearPace, type yearlyPace } from "../core/spending-pace";
import { monthPeriod } from "../core/period";
import type { Ledger, SourceId } from "../core/model";
import type { Month, peopleList, sharedRows } from "../core/insights";
import { contributed, investmentHoldings } from "../core/investments";
import { accountIndex, inSource, latestBalances, principal } from "../core/ledger";
import {
  amountsHidden, caption, empty, escape, grid, legend, meter, monthName, monthTitle, moneyLabel, option, plain, plural, ranking, rootShare, segmented, scaleLabels, scaleStep,
  share, tip,
} from "./html";

type Box = { x: number; y: number; width: number; height: number };

function partition<T extends Item>(items: T[], box: Box): { item: T; box: Box }[] {
  if (items.length === 1) return [{ item: items[0], box }];
  const total = items.reduce((sum, item) => sum + item.value, 0);
  let count = 1;
  let first = items[0].value;
  while (count < items.length - 1 && first + items[count].value / 2 < total / 2) {
    first += items[count++].value;
  }
  const ratio = first / total;
  const { x, y, width, height } = box;
  const horizontal = width >= height;
  const a = horizontal ? { ...box, width: width * ratio } : { ...box, height: height * ratio };
  const b = horizontal
    ? { ...box, x: x + a.width, width: width - a.width }
    : { ...box, y: y + a.height, height: height - a.height };
  return [...partition(items.slice(0, count), a), ...partition(items.slice(count), b)];
}

const size = (box: Box, width: number, height: number) =>
  `left:${100 * box.x / width}%;top:${100 * box.y / height}%;width:${100 * box.width / width}%;height:${100 * box.height / height}%`;

export function expenseTreemap(flows: CashFlows, currency: string, selected: string, width: number) {
  const groups = expenseGroups(flows).sort(orderByAmount);
  if (!groups.length) return empty("No expenses in this period.");
  const height = 244;
  const total = groups.reduce((sum, { value }) => sum + value, 0);
  const tiles = partition(groups, { x: 0, y: 0, width, height }).map(({ item: group, box }) => {
    const hasHeading = box.width >= 88 && box.height >= 50;
    const content = { x: 0, y: 0, width: box.width, height: box.height - (hasHeading ? 23 : 0) };
    return `<div class="treemap-group" style="${size(box, width, height)};--series:${escape(group.color)}">
      ${hasHeading ? `<div class="treemap-group-name">${escape(group.name)}</div>` : ""}
      <div class="treemap-leaves">
        ${partition(group.leaves.sort(orderByAmount), content).map(({ item, box }) => {
          const card = tip({ title: item.name, sub: group.name, rows: [...amountsHidden() ? [] : [["Spent", plain(item.value, currency)] as const], ["Share of spending", share(item.value, total)]] });
          return `<button type="button" class="treemap-tile" style="${size(box, content.width, content.height)};--tile:${escape(item.color)}" data-flow="${item.id}" data-focus="treemap:${item.id}" ${card} aria-pressed="${item.id === selected}">
            ${box.width >= 44 && box.height >= 23 ? `<span>${escape(item.name)}</span>` : ""}
            ${box.width >= 82 && box.height >= 43 ? `<strong>${moneyLabel(item.value, currency, total)}</strong>` : ""}
          </button>`;
        }).join("")}
      </div>
    </div>`;
  }).join("");
  return `<div class="treemap" aria-label="Expenses by spending group and category">${tiles}</div>${legend(groups)}`;
}

/** Payees by spending; with amounts hidden, as shares of the period's `spent`. */
export function rankedPayees(payees: ReturnType<typeof topPayees>, currency: string, selected: string, spent: number) {
  if (!payees.length) return empty("No expenses in this period.");
  return ranking("Top payees", selected, payees.map(({ id, name, value }) => ({
    id, name: escape(name), amount: moneyLabel(value, currency, spent), more: meter(value / payees[0].value),
  })), "");
}

export function peopleCashFlow(rows: ReturnType<typeof peopleList>, currency: string, selected: string) {
  if (!rows.length) return empty("No payments linked to people in this period.");
  if (rows.some(({ paid, received }) => paid === undefined || received === undefined)) return empty("Exchange rates needed.");
  const max = Math.max(...rows.map(({ paid, received }) => paid! + received!));
  const [paid, received] = [rows.reduce((sum, row) => sum + row.paid!, 0), rows.reduce((sum, row) => sum + row.received!, 0)];
  // Hidden amounts are shares of all money that went either way.
  const base = paid + received;
  return `${caption(rows.length === 1 ? "1 person" : `${rows.length} people`, `Paid <strong class="amount-expense">${moneyLabel(paid, currency, base)}</strong>
      · Received <strong class="amount-income">${moneyLabel(received, currency, base)}</strong>`)}
    ${ranking("People cash flow", selected, rows.map(({ id, name, ...row }) => {
      const [out, back] = [row.paid!, row.received!];
      const detail = [out ? `Paid ${plain(out, currency, base)}` : "", back ? `Received ${plain(back, currency, base)}` : ""].filter(Boolean);
      return { id, name: escape(name), amount: moneyLabel(out + back, currency, base), more: `<small>${escape(detail.join(" · "))}</small>
        <span class="payee-meter segment-meter" aria-hidden="true" style="width:${100 * rootShare(out + back, max)}%">${[["expense", out], ["income", back]].map(([kind, value]) =>
          value ? `<span class="amount-${kind}" style="flex:${value}"></span>` : "").join("")}</span>` };
    }))}
    ${legend([{ name: "You paid", color: "var(--expense)" }, { name: "You received", color: "var(--income)" }])}`;
}

/** The latest statement balance of each bank, converted to the reporting currency where a rate is known. */
export function accountBalances(ledger: Ledger, currency: string, source: SourceId | "", labels: Map<string, string>) {
  const accounts = accountIndex(ledger);
  const banks = new Map<string, { native: Map<string, number>; date: string; value: number | undefined; investment?: string }>();
  for (const { accountId, amount, date } of latestBalances(ledger)) {
    const bank = accounts.get(accountId)!.source;
    if (source && source !== bank) continue;
    const row = banks.get(bank) ?? { native: new Map(), date, value: 0 };
    row.native.set(amount.currency, (row.native.get(amount.currency) ?? 0) + amount.minor);
    row.date = date > row.date ? date : row.date;
    const converted = balanceValueIn(amount, date, currency, ledger.quotes);
    row.value = row.value === undefined || converted === undefined ? undefined : row.value + converted;
    banks.set(bank, row);
  }
  // Investment accounts without statements show what was paid into them.
  for (const holding of investmentHoldings(ledger)) {
    const paid = holding.contributions.filter(inSource(ledger, source));
    if (!paid.length) continue;
    const native = new Map<string, number>();
    for (const payment of paid) native.set(payment.amount.currency, (native.get(payment.amount.currency) ?? 0) - principal(payment));
    banks.set(holding.id, { native, date: transactionDate(paid.at(-1)!), value: contributed(ledger, holding, currency, undefined, source), investment: holding.label });
  }
  const rows = [...banks].filter(([, { native }]) => [...native.values()].some(Boolean))
    .sort((a, b) => (b[1].value ?? 0) - (a[1].value ?? 0));
  if (!rows.length) return empty("No nonzero balances.");
  const max = Math.max(...rows.map(([, { value }]) => Math.abs(value ?? 0)), 1);
  const total = sumKnown(rows.map(([, { value }]) => value));
  // Hidden balances are shares of the total, when it is known and positive.
  const base = total !== undefined && total > 0 ? total : undefined;
  return `${caption("Latest statements", total === undefined ? "Some need exchange rates" : `Total · <strong>${moneyLabel(total, currency)}</strong>`)}
    <ol class="payee-ranking" aria-label="Account balances">${rows.map(([bank, { native, date, value, investment }]) => `<li><div class="payee-row">
      <span class="payee-name">${escape(investment ?? labels.get(bank) ?? bank)}${investment ? '<small class="row-tag investment-tag">Investment</small>' : ""}</span><strong${value !== undefined && value < 0 ? ' class="amount-expense"' : ""}>${value === undefined ? "Rate needed" : moneyLabel(value, currency, base)}</strong>
      <small>${investment ? "Paid in · " : ""}${[...native].filter(([, minor]) => minor).map(([code, minor]) => moneyLabel(minor, code)).join(" · ")} · ${investment ? "last " : ""}${escape(date)}</small>
      ${value ? meter(Math.abs(value) / max) : ""}
    </div></li>`).join("")}</ol>`;
}

export function sharedExpenses(rows: ReturnType<typeof sharedRows>, currency: string, selected: string) {
  if (!rows.length) return empty("No shared expenses in this period.");
  const max = rows.reduce((largest, { afterRefund }) => Math.max(largest, afterRefund ?? 0), 1);
  return ranking("Shared expenses", selected, rows.map(({ key, label, date, contributors, paid, afterRefund, cost }) => {
      const amounts = paid !== undefined && afterRefund !== undefined && cost !== undefined
        ? { paid, refund: paid - afterRefund, repaid: afterRefund - cost, cost } : undefined;
      // Hidden amounts are shares of what you paid.
      const money = (minor: number) => plain(minor, currency, paid);
      const card = tip(amounts ? {
        title: label, sub: `With ${contributors}`,
        rows: [["You paid", money(amounts.paid)], ...amounts.refund ? [["Refunded", `−${money(amounts.refund)}`] as const] : [],
          ["Repaid to you", `−${money(amounts.repaid)}`, "var(--income)"]],
        total: ["Your cost", money(amounts.cost)],
      } : { title: label, sub: `With ${contributors}`, note: "Needs an exchange rate." });
      return {
        id: key, name: escape(label), attributes: card, className: "shared-row",
        amount: amounts?.cost === 0 ? "—" : `<span class="amount-expense">${amounts ? escape(money(amounts.cost)) : "Rate needed"}</span>`,
        more: `<small>${date}</small>${amounts?.repaid ? `<small class="amount-income">${escape(money(amounts.repaid))} repaid</small>` : ""}
        ${amounts ? `<span class="shared-flow-meter" aria-hidden="true">
          <i class="amount-expense" style="width:${100 * (amounts.repaid + amounts.cost) / max}%"></i>
          <i class="amount-income" style="width:${100 * amounts.repaid / max}%"></i>
        </span>` : ""}`,
      };
    }), "compact-ranking shared-expenses");
}

export function paceChart({ days, selected, previous, average, historyCount }: ReturnType<typeof spendingPace>, currency: string) {
  if (!selected.values) return empty(`${selected.issue} for this selection.`);
  const series = [
    { name: `Avg. · ${plural(historyCount, "month")}`, style: "average", color: "var(--muted)", values: average },
    { name: monthName(previous.key), style: "previous", color: "var(--expense)", values: previous.values ?? [] },
    { name: monthName(selected.key), style: "current", color: "var(--income)", values: selected.values },
  ].map(line => ({ ...line, values: line.values.slice(0, days + 1) })).filter(line => line.values.length);
  // Hidden amounts are shares of an average month, or of the month before without history.
  const base = average.at(-1) || previous.values?.at(-1) || undefined;
  const step = scaleStep(Math.max(100, ...series.map(line => line.values.at(-1)!)), base);
  const x = (day: number) => day ? (day - 0.5) * 1000 / days : 0;
  const y = (amount: number) => 180 * (1 - amount / (4 * step));
  const through = selected.values.length - 1;
  const spent = selected.values[through];
  const baseline = average[through];
  const difference = baseline ? Math.round(100 * (spent - baseline) / baseline) : undefined;
  // Hidden, the amount is already a comparison: a share of the whole average month.
  const comparison = difference === undefined || amountsHidden() ? "" : difference === 0 ? " · Near average"
    : ` · ${Math.abs(difference)}% ${difference > 0 ? "above" : "below"} avg.`;
  const unit = amountsHidden() && base ? ` of ${average.at(-1) ? "an average month" : monthName(previous.key)}` : "";
  return `<div class="trend-caption"><span>Through ${through} ${monthName(selected.key)}${comparison}</span>
    <span><strong>${moneyLabel(spent, currency, base)}</strong>${unit}</span></div>
    <div class="trend-chart pace-chart">
      ${grid(scaleLabels(step, base))}
      <div class="pace-plot" style="--days:${days}">
        <svg viewBox="0 0 1000 180" preserveAspectRatio="none" aria-hidden="true">
          ${series.map(({ values, style }) => `<polyline class="pace-${style}" vector-effect="non-scaling-stroke"
            points="${values.map((amount, day) => `${day ? `${x(day)},${y(values[day - 1])} ` : ""}${x(day)},${y(amount)}`).join(" ")}"/>`).join("")}
        </svg>
        ${Array.from({ length: days }, (_, i) => {
          const day = i + 1;
          const rows = [...series].reverse().filter(line => day < line.values.length)
            .map(line => [line.name, plain(line.values[day], currency, base), line.color] as const);
          return `<div class="pace-day">${rows.length ? `<button type="button" data-pace-day ${tip({ title: `Day ${day}`, sub: "Spent so far", rows })}></button>` : ""}
            ${day === 1 || day % 5 === 0 && day < days - 2 || day === days ? `<span aria-hidden="true">${day}</span>` : ""}</div>`;
        }).join("")}
      </div>
    </div>
    ${legend([...series].reverse().map(({ name, style, color }) => ({ name, color, marker: style === "average" ? "dashed" : "line" })))}`;
}

/** Moves labels apart until each has `gap` between it and the next, below the plot's top; positions are percentages from there, in any order. */
function spreadLabels(tops: number[], gap: number) {
  const order = tops.map((_, index) => index).sort((a, b) => tops[a] - tops[b]);
  const spread = [...tops];
  for (let pass = 0; pass < 50; pass++) order.forEach((label, i) => {
    if (!i) return void (spread[label] = Math.max(gap / 2, spread[label]));
    const overlap = gap - (spread[label] - spread[order[i - 1]]);
    if (overlap <= 0) return;
    spread[order[i - 1]] -= overlap / 2;
    spread[label] += overlap / 2;
  });
  return spread;
}

const dayMonth = (date: string) => `${Number(date.slice(8))} ${monthName(date)}`;

/** A year's spending day by day, with a line named after each earlier year beside it. */
export function yearPaceChart({ year, selected, earlier, missing }: ReturnType<typeof yearlyPace>, currency: string) {
  if (!selected) return empty(missing.includes(year) ? "Exchange rates needed for this selection." : "No statement coverage for this selection.");
  const lines = [selected, ...earlier].map((line, index) => ({
    line, style: ["current", "previous"][index] ?? "older", color: ["var(--income)", "var(--expense)"][index] ?? "var(--muted)",
  }));
  const last = earlier[0];
  // Hidden amounts are shares of the latest earlier year.
  const base = last?.values.at(-1) || undefined;
  const step = scaleStep(Math.max(100, ...lines.map(({ line }) => line.values.at(-1)!)), base);
  const y = (amount: number) => 100 * (1 - amount / (4 * step));
  // Months are equally wide, so the same day lines up in leap years and others.
  const x = (date: string) => 100 * (Number(date.slice(5, 7)) - 1 + Number(date.slice(8)) / Number(monthPeriod(date.slice(0, 7)).to.slice(8))) / 12;
  const point = (left: number, amount: number) => `${(10 * left).toFixed(1)},${(1.8 * y(amount)).toFixed(1)}`;
  const points = ({ year, from, values }: YearPace) => {
    const first = daysBetween(`${year}-01-01`, from);
    return [point(first ? x(from) : 0, values[first]),
      ...values.slice(first + 1).map((amount, index) => point(x(shift(from, index)), amount))].join(" ");
  };
  // A year in progress is named where its line ends, on the side the other lines leave free; the others beside the chart.
  const ahead = earlier.every((line) => (spentBy(line, selected.through) ?? 0) <= selected.values.at(-1)!);
  const ends = lines.map(({ line }) => ({ left: x(line.through), top: y(line.values.at(-1)!), side: "" }));
  if (ends[0].left <= 88) ends[0].side = ahead && ends[0].left > 12 ? " above" : " below";
  const beside = ends.flatMap(({ left }, index) => left > 88 ? [index] : []);
  spreadLabels(beside.map((index) => ends[index].top), 7.5).forEach((top, index) => { ends[beside[index]] = { left: 100, top, side: "" }; });
  const spent = selected.values.at(-1)!;
  const baseline = last && spentBy(last, selected.through);
  const difference = baseline ? Math.round(100 * (spent - baseline) / baseline) : undefined;
  const comparison = difference === undefined || amountsHidden() ? "" : difference === 0 ? ` · Same as ${last.year}`
    : ` · ${Math.abs(difference)}% ${difference > 0 ? "above" : "below"} ${last.year}`;
  const span = [selected.from.endsWith("-01-01") ? "" : `From ${dayMonth(selected.from)}`, selected.through.endsWith("-12-31") ? "" : `Through ${dayMonth(selected.through)}`]
    .filter(Boolean).join(" · ") || "Full year";
  return `${caption(`${span}${comparison}${missing.length ? ` · ${missing.join(", ")} without exchange rates` : ""}`,
      `<strong>${moneyLabel(spent, currency, base)}</strong>${amountsHidden() && base ? ` of ${last.year}` : ""}`)}
    <div class="trend-chart pace-chart year-pace">
      ${grid(scaleLabels(step, base))}
      <div class="pace-plot" style="--days:12">
        <svg viewBox="0 0 1000 180" preserveAspectRatio="none" aria-hidden="true">
          ${[...lines].reverse().map(({ line, style }) => `<polyline class="pace-${style}" vector-effect="non-scaling-stroke" points="${points(line)}"/>`).join("")}
        </svg>
        ${lines.map(({ line, color }, index) => `<strong class="year-label${ends[index].side}" aria-hidden="true" style="left:${ends[index].left.toFixed(1)}%;top:${ends[index].top.toFixed(1)}%;color:${color}">${line.year}</strong>`).join("")}
        ${monthRange(`${year}-01`, `${year}-12`).map((month, index) => {
          const { from, to } = monthPeriod(month);
          // The month in progress compares every year up to the same day.
          const day = selected.through >= from && selected.through < to ? selected.through : undefined;
          const rows = lines.flatMap(({ line, color }) => {
            const date = day ?? monthPeriod(`${line.year}${month.slice(4)}`).to;
            const amount = date >= line.from ? spentBy(line, date) : undefined;
            return amount === undefined ? [] : [[line.year, plain(amount, currency, base), color] as const];
          });
          return `<div class="pace-day">${rows.length ? `<button type="button" data-pace-day ${tip({ title: day ? dayMonth(day) : `End of ${monthName(month)}`, sub: "Spent so far", rows })}></button>` : ""}
            <span aria-hidden="true"${index % 2 ? ' class="minor-month"' : ""}>${monthName(month)}</span></div>`;
        }).join("")}
      </div>
    </div>`;
}

const incomeSeries = { name: "Income", color: "var(--income)" };
const expenseSeries = { name: "Expenses", color: "var(--expense)" };

export function monthIssue(month: Month, comparison = false) {
  if (!month.expenseRates || comparison && !month.incomeRates) return "Exchange rates needed";
  if (!month.covered && (comparison || !month.expenses)) return "No statement data";
}

export const yearRange = (months: Month[]) => [...new Set([months[0], months.at(-1)!].map(({ key }) => key.slice(0, 4)))].join("–");

/** The average income of the months with complete data, the base for amounts shown as shares of income. */
export function averageIncome(months: Month[]) {
  const known = months.filter((month) => !monthIssue(month, true) && month.income > 0);
  return known.length ? known.reduce((sum, { income }) => sum + income, 0) / known.length : undefined;
}

/** A month in a chart of months, as a button that selects it. */
export const monthColumn = (key: string, selection: string, chart: string, card: string, bars: string | undefined, className = "") =>
  `<button type="button" class="trend-month" data-dashboard-month="${key}" data-focus="${chart}:${key}" ${card} aria-pressed="${key === selection}">
    <span class="trend-column ${className}" aria-hidden="true">${bars ?? '<span class="trend-unknown">–</span>'}</span>
    <span class="trend-month-name" aria-hidden="true">${monthName(key)}</span></button>`;

export function monthlySpending(months: Month[], selection: string, currency: string, comparison = false) {
  if (!months.length) return empty("No monthly data in this year.");
  const max = Math.max(100, ...months.map(m => monthIssue(m, comparison) ? 0 :
    Math.max(m.expenses, comparison ? m.income : 0)));
  const base = averageIncome(months);
  const step = scaleStep(max, base);
  const ceiling = 4 * step;
  const groups = comparison ? [incomeSeries, expenseSeries] :
    [...new Map(months.flatMap(month => month.groups.map(group => [group.id, group] as const))).values()].sort(byGroup);
  const active = months.find(month => month.key === selection);
  const money = (minor: number) => plain(minor, currency, base);
  const monthValue = (month: Month) => monthIssue(month, comparison) ?? (comparison
    ? `Net ${moneyLabel(month.income - month.expenses, currency, base)}`
    : moneyLabel(month.expenses, currency, base));
  return `${caption(`${yearRange(months)} · ${amountsHidden() && base ? "Share of average income" : escape(currency)}`,
    active && `${monthName(active.key)} · <strong>${monthValue(active)}</strong>`)}
    <div class="trend-chart">
      ${grid(scaleLabels(step, base))}
      <div class="trend-columns" style="--months:${months.length}">
        ${months.map(month => {
          const { key, groups, expenses, income } = month;
          const issue = monthIssue(month, comparison);
          const card = tip(issue ? { title: monthTitle(key), note: issue } : comparison ? {
            title: monthTitle(key),
            rows: [["Income", money(income), incomeSeries.color], ["Expenses", money(expenses), expenseSeries.color]],
            total: ["Net", money(income - expenses)],
          } : {
            title: monthTitle(key),
            rows: groups.map(group => [group.name, money(group.value), group.color] as const),
            total: ["Spent", money(expenses)],
          });
          const bars = comparison
            ? [{ ...incomeSeries, value: income }, { ...expenseSeries, value: expenses }].map(({ value, color }) =>
              `<span class="trend-bar" style="height:${100 * value / ceiling}%;--series:${color}"></span>`).join("")
            : `<span class="trend-stack" style="height:${100 * expenses / ceiling}%">${groups.map(group =>
              `<span style="flex:${group.value};--series:${escape(group.color)}"></span>`).join("")}</span>`;
          return monthColumn(key, selection, comparison ? "compare" : "month", card, issue ? undefined : bars);
        }).join("")}
      </div>
    </div>
    ${groups.length ? legend(groups) : ""}`;
}

export interface DashboardEditor {
  profile: DashboardProfile;
  changes: Partial<Record<DashboardProfile, WidgetPlacement[]>>;
  /** Card variants chosen while editing, saved as each profile's defaults. */
  options: Partial<Record<DashboardProfile, WidgetOptions>>;
}

export function dashboardEditBar(profile: DashboardProfile, layout: WidgetPlacement[], notice: string) {
  const available = (Object.keys(widgetTitles) as DashboardWidget[])
    .filter(id => !layout.some(item => item.id === id));
  return `<div class="dashboard-edit-bar">
    ${segmented("Layout", "data-dashboard-profile", [["desktop", "Desktop"], ["mobile", "Phone"]], profile)}
    <div class="dashboard-edit-actions">
      <button type="button" class="quiet-button" data-dashboard-reset data-focus="layout:reset">Reset</button>
      <button type="button" data-dashboard-cancel>Cancel</button>
      <button type="button" class="primary-button" data-dashboard-save data-focus="layout:save">Save</button>
    </div>
    ${available.length ? `<select id="dashboard-add" aria-label="Add widget">
      ${option("", "+ Add widget", true, "hidden")}${available.map(id => option(id, widgetTitles[id])).join("")}
    </select>` : ""}
    ${notice ? `<small class="layout-status" role="status">${escape(notice)}</small>` : ""}
  </div>`;
}

export function widgetEditControls(id: DashboardWidget, index: number, count: number) {
  const name = widgetTitles[id];
  return {
    move: `<button type="button" class="widget-grip quiet-button" data-widget-grab="${id}" data-focus="widget:${id}:move"
      aria-label="Move ${name}, position ${index + 1} of ${count}" title="Drag or use arrow keys to move">
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4h.01M12 4h.01M4 8h.01M12 8h.01M4 12h.01M12 12h.01" stroke="currentColor" stroke-linecap="round" stroke-width="2.6"/></svg>
    </button>`,
    remove: `<button type="button" class="widget-remove quiet-button" data-widget-remove="${id}" aria-label="Remove ${name}" title="Remove widget">−</button>`,
  };
}
