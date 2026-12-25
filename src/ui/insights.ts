import { allocate } from "../core/subscriptions";
import { format } from "../core/money";
import { groupStyle, normalizeLabel, type Category } from "../core/categories";
import { hash } from "../core/identity";
import { flowColumns, groupOrder, linksInto, orderByAmount, type CashFlows } from "../core/flows";
import type { balanceHistory, categoryMovers, categoryVisits, holidayTrips, Month, recurringPayments } from "../core/insights";
import type { Direction } from "../core/model";
import {
  amountLabel, amountsHidden, caption, empty, escape, grid, legend, meter, monthName, monthTitle, moneyLabel, wholePercent, plain, plural, ranking, scaleLabels, scaleStep, share, tip,
} from "./html";
import { monthColumn, monthIssue, yearRange } from "./dashboard";

/** Anything a chart can select to open its transactions in the popup. */
export type Selectable = { id: string; name: string; value: number | undefined; transactionIds: string[] };
type Wedge = Selectable & { value: number; color: string; icon?: string; children: Wedge[] };
const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const utc = (date: string) => new Date(`${date}T00:00:00Z`);

/** Collects group, category, and payee totals from the same cash-flow pass as the other widgets. */
export function sunburstCollector(categories: Map<string, Category>) {
  const groups = new Map<string, Wedge>();
  const wedges = new Map<string, Wedge>();
  const child = (parent: { children: Wedge[] }, id: string, name: string, color: string, icon?: string) => {
    let wedge = wedges.get(id);
    if (!wedge) {
      parent.children.push(wedge = { id, name, color, icon, value: 0, transactionIds: [], children: [] });
      wedges.set(id, wedge);
    }
    return wedge;
  };
  const root = { children: [] as Wedge[] };
  return {
    onExpense(category: string, _date: string, converted: number | undefined, slice: { from: number; to: number; days: number } | undefined,
      { id, group, label }: { id: string; group: string; label: string }) {
      if (converted === undefined) return;
      const value = slice ? allocate(converted, slice) : converted;
      const style = groupStyle(group);
      const { name, color, icon } = categories.get(category)!;
      const path = [child(root, hash(`sun:${group}`), style.name, style.color)];
      path.push(child(path[0], hash(`sun:${group}:${category}`), name, color, icon));
      path.push(child(path[1], hash(`sun:${group}:${category}:${normalizeLabel(label)}`), label, color));
      for (const wedge of path) {
        wedge.value += value;
        wedge.transactionIds.push(id);
      }
      groups.set(group, path[0]);
    },
    build() {
      const sorted = [...groups].sort(([a], [b]) => groupOrder.indexOf(`spending:${a}`) - groupOrder.indexOf(`spending:${b}`))
        .map(([, wedge]) => wedge);
      for (const group of sorted) {
        group.children.sort(orderByAmount);
        for (const category of group.children) limitParties(category, "payees");
      }
      return sorted.filter(({ value }) => value > 0);
    },
  };
}

function limitParties(category: Wedge, label: string) {
  const parties = category.children.sort(orderByAmount);
  if (parties.length <= 7) return;
  const rest = parties.splice(6);
  parties.push({ id: hash(`${category.id}:rest`), name: `${rest.length} other ${label}`, color: category.color, children: [],
    value: rest.reduce((sum, { value }) => sum + value, 0), transactionIds: rest.flatMap(({ transactionIds }) => transactionIds) });
}

export function incomeWedges(flows: CashFlows): Wedge[] {
  const categories = new Map<string, Wedge>();
  for (const { link: { id, value, transactionIds }, from: payer, to: node } of linksInto(flows, flowColumns.income)) {
    const color = node.color!;
    const category = categories.get(node.id) ?? { id: hash(`sun:${node.id}`), name: node.label, color, icon: node.icon,
      value: 0, transactionIds: [], children: [] };
    category.value += value;
    category.transactionIds.push(...transactionIds);
    category.children.push({ id, name: payer.label, value, color, transactionIds, children: [] });
    categories.set(node.id, category);
  }
  for (const category of categories.values()) limitParties(category, "payers");
  return [...categories.values()].sort(orderByAmount);
}

export const flatten = (wedges: Wedge[]): Wedge[] => wedges.flatMap((wedge) => [wedge, ...flatten(wedge.children)]);

// Paint the outline last without changing the wedges' keyboard order or pointer targets.
export function mountSunburst(root: HTMLElement) {
  const outline = root.querySelector<SVGPathElement>(".sunburst-highlight");
  const svg = outline?.ownerSVGElement;
  if (!outline || !svg) return;
  const selected = svg.querySelector(".sunburst-wedge.selected");
  const highlight = (target: EventTarget | null) => {
    const wedge = target instanceof Element && target.matches(".sunburst-wedge") ? target : selected;
    outline.setAttribute("d", wedge?.getAttribute("d") ?? "");
  };
  svg.addEventListener("pointerover", event => highlight(event.target));
  svg.addEventListener("focusin", event => highlight(event.target));
  svg.addEventListener("pointerout", () => highlight(document.activeElement));
  svg.addEventListener("focusout", () => highlight(svg.querySelector(".sunburst-wedge:hover")));
  highlight(selected);
}

export function sunburst(groups: Wedge[], currency: string, selected: string, direction: Direction) {
  const total = groups.reduce((sum, { value }) => sum + value, 0);
  const income = direction === "income";
  const label = income ? "Income" : "Expenses";
  if (!total) return empty(`No ${label.toLowerCase()} in this period.`);
  const rings = income ? [[59, 103], [105, 138]] : [[59, 81], [83, 116], [118, 138]];
  const point = (radius: number, angle: number) =>
    `${(radius * Math.sin(angle)).toFixed(2)} ${(-radius * Math.cos(angle)).toFixed(2)}`;
  const arc = ([inner, outer]: number[], from: number, to: number) => {
    const end = Math.min(to, from + 2 * Math.PI - 0.0001), large = end - from > Math.PI ? 1 : 0;
    return `M${point(outer, from)}A${outer} ${outer} 0 ${large} 1 ${point(outer, end)}L${point(inner, end)}A${inner} ${inner} 0 ${large} 0 ${point(inner, from)}Z`;
  };
  const paths: string[] = [];
  const draw = (wedges: Wedge[], depth: number, from: number, span: number, parent: string) => {
    let angle = from;
    const sum = wedges.reduce((total, { value }) => total + value, 0);
    for (const wedge of wedges) {
      const size = span * wedge.value / sum;
      const card = tip({ title: wedge.name, sub: parent || undefined, rows: [...amountsHidden() ? [] : [["Amount", plain(wedge.value, currency)] as const], ["Share of total", share(wedge.value, total)]] });
      if (size > 0.004) paths.push(`<path d="${arc(rings[depth], angle, angle + size)}" class="sunburst-wedge depth-${depth}${wedge.children.length ? "" : " party"}${wedge.id === selected ? " selected" : ""}"
        style="--series:${escape(wedge.color)}" data-flow="${wedge.id}" role="button" tabindex="0" aria-pressed="${wedge.id === selected}"
        ${card}></path>`);
      const [inner, outer] = rings[depth];
      const radius = (inner + outer) / 2;
      if (wedge.icon && size * radius >= 27) {
        const [x, y] = point(radius, angle + size / 2).split(" ");
        paths.push(`<text x="${x}" y="${y}" aria-hidden="true" class="sunburst-icon node-icon">${escape(wedge.icon)}</text>`);
      }
      if (wedge.children.length) draw(wedge.children, depth + 1, angle, size, parent ? `${parent} › ${wedge.name}` : wedge.name);
      angle += size;
    }
  };
  draw(groups, 0, 0, 2 * Math.PI, "");
  const amount = format({ minor: amountsHidden() ? 88888 : total, currency });
  const fontSize = Math.min(16, 175 / amount.length);
  return `<div class="sunburst"><svg viewBox="-140 -140 280 280" role="group" aria-label="${income ? "Income by category and payer" : "Expenses by spending group, category, and payee"}">${paths.join("")}
      <text class="sunburst-label" y="-11">${label}</text>
      <text font-size="${fontSize}" class="sunburst-total${amountsHidden() ? " hidden-amount" : ""}" y="11"${amountsHidden() ? ' role="img" aria-label="Hidden amount"' : ""}>${escape(amount)}</text>
      <path class="sunburst-highlight" aria-hidden="true"/></svg></div>
    ${legend(groups.map(({ name, color, value }) => ({ name: `${name} · ${share(value, total)}`, color })))}`;
}

const accountColors = ["#2f8a83", "#7561a1", "#c08a3e", "#5e7739", "#a25b3e", "#4c6f91", "#9a5a7c", "#8c949c", "#8fae5d", "#cf8f8f", "#6fb0c9", "#b3a27c"];
const accountColor = ({ order }: { order: number }) => accountColors[order % accountColors.length];
/** The years or months to name under a chart of months, at most twelve, so that names stay apart; over a year, Januaries show the year. */
function monthMarks(months: string[]) {
  if (months.length <= 12) return months.map(monthName);
  const every = [2, 3, 4, 6, 12].find((step) => months.length / step <= 8) ?? 12;
  return months.map((month) => {
    const index = Number(month.slice(5)) - 1;
    return index % every ? "" : index ? monthName(month) : month.slice(0, 4);
  });
}

export function balanceChart({ months, series, missing }: ReturnType<typeof balanceHistory>, currency: string, selection: string) {
  if (!series.length) return empty(missing ? "Exchange rates needed." : "No balances for this selection.");
  // Stack the largest accounts first so small ones do not split them apart.
  const positive = (value: number | undefined) => Math.max(0, value ?? 0);
  const size = (values: (number | undefined)[]) => values.reduce<number>((sum, value) => sum + positive(value), 0);
  series = [...series].sort((a, b) => size(b.values) - size(a.values));
  const totals = months.map((_, index) => series.reduce((sum, { values }) => sum + positive(values[index]), 0));
  const hasNegativeBalance = series.some(({ values }) => values.some(value => (value ?? 0) < 0));
  const balanceLabel = hasNegativeBalance ? "Positive month-end balances" : "Month-end balances";
  const selected = months.indexOf(selection.slice(0, 7));
  const focus = selected >= 0 ? selected : months.length - 1;
  // Hidden balances are shares of the selected month's total.
  const base = totals[focus] || undefined;
  const step = scaleStep(Math.max(100, ...totals), base);
  const y = (value: number) => (180 * (1 - value / (4 * step))).toFixed(1);
  const x = (index: number) => ((index + 0.5) * 1000 / months.length).toFixed(1);
  const points = (values: number[]) => [`0,${y(values[0])}`, ...values.map((value, index) => `${x(index)},${y(value)}`), `1000,${y(values.at(-1)!)}`];
  const stacks = months.map(() => 0);
  const areas = series.map(({ values, order }) => {
    const lower = [...stacks];
    values.forEach((value, index) => stacks[index] += positive(value));
    const top = points(stacks);
    const bottom = points(lower).reverse();
    return `<polygon points="${[...top, ...bottom].join(" ")}" fill="${accountColor({ order })}"/>`;
  });
  const marks = monthMarks(months);
  // An account too small to see in the chart is only in the hover cards.
  const visible = series.filter(({ values }) => values.some((value) => positive(value) >= 0.01 * 4 * step));
  const hint = amountsHidden() && base ? `Share of ${monthTitle(months[focus])}` : escape(currency);
  return `${caption(`${hint} · ${balanceLabel}${missing ? " · some need exchange rates" : ""}`,
      `${monthTitle(months[focus])} · <strong>${moneyLabel(totals[focus], currency)}</strong>`)}
    <div class="trend-chart pace-chart">${grid(scaleLabels(step, base))}
      <div class="pace-plot" style="--days:${months.length}">
        <svg viewBox="0 0 1000 180" preserveAspectRatio="none" aria-hidden="true" class="area-chart">${areas.join("")}</svg>
        ${months.map((month, index) => {
          const rows = series.flatMap(({ label, values, order }) => values[index]
            ? [[label, plain(values[index]!, currency, base), accountColor({ order })] as const] : []);
          const card = tip({ title: monthTitle(month), rows: [...rows].reverse(), total: [hasNegativeBalance ? "Positive balances" : "Total", plain(totals[index], currency, base)] });
          return `<div class="pace-day"><button type="button" data-pace-day ${card}></button>
            ${marks[index] ? `<span aria-hidden="true">${marks[index]}</span>` : ""}</div>`;
        }).join("")}
      </div>
    </div>
    ${legend(visible.map(({ label, order }) => ({ name: label, color: accountColor({ order }) })))}`;
}

export function moversChart(result: ReturnType<typeof categoryMovers>, month: string, currency: string) {
  if (result.issue) return empty(`${result.issue}.`);
  const rows = result.rows.slice(0, 6);
  if (!rows.length) return empty("Spending matches recent months.");
  const max = Math.max(...rows.map(({ delta }) => Math.abs(delta)));
  const name = monthName(month);
  return `${caption(`${name} vs ${result.months}-month average${result.cutoff ? ` · first ${result.cutoff} days` : ""}`)}
    <ul class="movers">${rows.map(({ name: category, color, value, average, delta }) => {
      const card = tip({ title: category, rows: [[`Spent in ${name}`, plain(value, currency, average)], [`${result.months}-month average`, plain(average, currency, average)]] });
      return `<li ${card} tabindex="0"><span class="mover-name"><i style="--series:${escape(color)}"></i><span>${escape(category)}</span></span>
        <span class="mover-track"><span class="mover-bar ${delta > 0 ? "up" : "down"}" style="width:${50 * Math.abs(delta) / max}%"></span></span>
        <strong class="${delta > 0 ? "amount-expense" : "amount-income"}">${delta > 0 ? "+" : "−"}${moneyLabel(Math.abs(delta), currency, average)}</strong></li>`;
    }).join("")}</ul>
    ${legend([{ name: "Spent more", color: "var(--expense)" }, { name: "Spent less", color: "var(--income)" }])}`;
}

const few = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

/** Each category's number of payments and average price, with a bar for how far each moved since the time compared with. */
export function visitsList({ issue, rows, compared, through }: ReturnType<typeof categoryVisits>, selection: string, currency: string, selected: string) {
  if (issue) return empty(`${issue}.`);
  if (!rows.length) return empty("No one-off purchases in this period.");
  const total = rows.reduce((sum, { value }) => sum + value, 0);
  const year = selection.length === 4;
  const before = year ? String(Number(selection) - 1) : `${compared}-month average`;
  const days = !through ? "" : year ? ` · to ${shortDate.format(utc(through))}` : ` · first ${Number(through.slice(8))} days`;
  const title = !selection ? "All time" : year ? selection : compared ? monthName(selection) : monthTitle(selection);
  const count = (value: number) => few.format(value < 10 ? value : Math.round(value));
  // The currency stands beside the row's total, so the averages leave it out.
  const price = (minor: number) => minor < 10000 ? (minor / 100).toFixed(2) : few.format(Math.round(minor / 100));
  const metric = (text: string, now: number, then: number | undefined) => {
    const change = then ? now / then - 1 : undefined;
    const percent = change === undefined ? then === 0 ? "new" : "" : `${change > 0 ? "+" : ""}${wholePercent(100 * change)}`;
    return `<span class="visit-metric"><small><span>${text}</span>${compared ? `<span>${percent}</span>` : ""}</small>
      ${compared ? `<span class="mover-track" aria-hidden="true">${change ? `<span class="mover-bar ${change > 0 ? "up" : "down"}" style="width:${50 * Math.min(1, Math.abs(change))}%"></span>` : ""}</span>` : ""}</span>`;
  };
  return `${caption(`${title}${compared ? ` vs ${before}` : ""}${days}`)}
    ${ranking("Visits and prices", selected, rows.map(({ id, name, color, value, count: visits, average, countBefore, averageBefore }) => ({
      id, name: `<i class="swatch" style="--series:${escape(color)}"></i> ${escape(name)}`, amount: moneyLabel(value, currency, total), className: "visit-row",
      more: `<span class="visit-metrics">${metric(`${countBefore === undefined ? "" : `${count(countBefore)} → `}${plural(visits, "visit")}`, visits, countBefore)}${
        metric(amountsHidden() ? "Average price" : `${averageBefore === undefined ? "" : `${price(averageBefore)} → `}${price(average)} each`, average, averageBefore)}</span>`,
    })))}
    ${compared ? legend([{ name: "Higher", color: "var(--expense)" }, { name: "Lower", color: "var(--income)" }]) : ""}`;
}

/** The share of income kept each month; `lead` is the two months before, which complete the first 3-month averages. */
export function savingsRate(months: Month[], selection: string, currency: string, lead: Month[] = []) {
  if (!months.length) return empty("No monthly data in this year.");
  const rate = (income: number, expenses: number) => income > 0 ? 100 * (income - expenses) / income : undefined;
  const known = [...lead, ...months].map((month) => monthIssue(month, true) ? undefined : month);
  const rolling = months.map((_, index) => {
    const end = lead.length + index + 1;
    const window = known.slice(Math.max(0, end - 3), end).filter((month) => month !== undefined);
    return window.length ? rate(window.reduce((sum, { income }) => sum + income, 0), window.reduce((sum, { expenses }) => sum + expenses, 0)) : undefined;
  });
  const rates = known.slice(lead.length).map(month => month && rate(month.income, month.expenses));
  const losses = [...rates, ...rolling].some(value => value !== undefined && value < 0);
  const scale = losses ? 200 : 100;
  const beyond = [...rates, ...rolling].some(value => value !== undefined && value < -100);
  const labels = losses ? ["100%", "50%", "0%", "−50%", beyond ? "≤ −100%" : "−100%"] : ["100%", "75%", "50%", "25%", "0%"];
  const clamp = (value: number) => Math.max(losses ? -100 : 0, Math.min(100, value));
  const y = (value: number) => (180 * (100 - clamp(value)) / scale).toFixed(1);
  const x = (index: number) => ((index + 0.5) * 1000 / months.length).toFixed(1);
  const line = rolling.map((value, index) => value === undefined ? "" : `${x(index)},${y(value)}`).filter(Boolean).join(" ");
  const index = months.findIndex(({ key }) => key === selection);
  const active = months[index], activeRate = rates[index];
  return `${caption(`${yearRange(months)} · Share of income kept`,
      active && `${monthName(active.key)} · <strong>${activeRate !== undefined ? wholePercent(activeRate) : monthIssue(active, true) ? "—" : "No income"}</strong>`)}
    <div class="trend-chart${losses ? " savings-chart" : ""}">${grid(labels)}
      <div class="trend-columns" style="--months:${months.length}">
        <svg viewBox="0 0 1000 180" preserveAspectRatio="none" aria-hidden="true" class="savings-line"><polyline points="${line}" vector-effect="non-scaling-stroke"/></svg>
        ${months.map((month, i) => {
          const issue = monthIssue(month, true);
          const value = rates[i];
          const card = tip(issue ? { title: monthTitle(month.key), note: issue } : value === undefined ? {
            title: monthTitle(month.key), rows: [["Spent", plain(month.expenses, currency), "var(--expense)"]], note: "No income this month.",
          } : {
            title: monthTitle(month.key),
            rows: [["Income", plain(month.income, currency, month.income), "var(--income)"], ["Spent", plain(month.expenses, currency, month.income), "var(--expense)"]],
            total: ["Kept", amountsHidden() ? wholePercent(value) : `${plain(month.income - month.expenses, currency)} · ${wholePercent(value)}`],
          });
          return monthColumn(month.key, selection, "savings", card, issue ? undefined : value === undefined ? ""
            : `<span class="trend-bar ${value < 0 ? "negative" : ""}" style="${value < 0 ? "top:50%" : losses ? "bottom:50%" : "bottom:0"};height:${100 * Math.abs(clamp(value)) / scale}%"></span>`, "savings-column");
        }).join("")}
      </div>
    </div>
    ${legend([{ name: "Saved", color: "var(--income)" },
      ...losses ? [{ name: "Overspent", color: "var(--expense)" }] : [],
      { name: "3-month average", color: "var(--text)", marker: "line" }])}`;
}

export const tripRange = (from: string, to: string) => {
  const [a, b] = [utc(from), utc(to)];
  const end = `${shortDate.format(b)} ${to.slice(0, 4)}`;
  if (from === to) return end;
  if (from.slice(0, 7) === to.slice(0, 7)) return `${a.getUTCDate()}–${end}`;
  const startYear = from.slice(0, 4) !== to.slice(0, 4) ? ` ${from.slice(0, 4)}` : "";
  return `${shortDate.format(a)}${startYear}–${end}`;
};

export function tripsList(trips: ReturnType<typeof holidayTrips>, currency: string, selected: string) {
  const parts = [["Transport", "transport", "var(--trip-transport)"], ["Other costs", "other", "var(--trip-destination)"]] as const;
  if (!trips.length) return empty("No holiday spending in this period. Link expenses to a trip in the transaction editor.");
  const max = Math.max(...trips.map(({ value }) => value), 1);
  const total = trips.reduce((sum, { value }) => sum + value, 0);
  return `${caption(`${plural(trips.length, "trip")}${trips.some(({ missing }) => missing) ? " · some need exchange rates" : ""}`,
      `Total · <strong>${moneyLabel(total, currency)}</strong>`)}
    ${ranking("Trips", selected, trips.map((trip) => {
      const { id, name, from, to, value, transactionIds } = trip;
      const range = tripRange(from, to), title = name ?? range;
      return {
        id, name: escape(title), amount: moneyLabel(value, currency, total),
        attributes: tip({ title, sub: [...range === title ? [] : [range], plural(transactionIds.length, "payment")].join(" · "),
          rows: parts.map(([label, part, color]) => [label, plain(trip[part], currency, value), color]) }, false),
        more: `<span class="payee-meter split-meter" aria-hidden="true">${parts.map(([, part, color]) =>
          trip[part] ? `<span style="width:${100 * trip[part] / max}%;background:${color}"></span>` : "").join("")}</span>`,
      };
    }))}
    ${legend(parts.map(([name, , color]) => ({ name, color })))}`;
}

/** Recurring payments; with amounts hidden, their total is a share of the average monthly `income` and each a share of it. */
export function recurringList({ rows, total, missing }: ReturnType<typeof recurringPayments>, reference: string, currency: string, selected: string, income?: number) {
  if (!rows.length) return empty(missing ? "Exchange rates needed." : "No payments marked monthly or yearly. Set Repeats in a payment’s editor or a payee’s defaults.");
  const due = (next: string, cadence: string) => next >= reference
    ? `next ${cadence === "Yearly" ? monthTitle(next) : next}`
    : "not charged recently";
  const max = Math.max(...rows.map(({ value }) => value), 1);
  return `${caption(`${plural(rows.length, "payment")} · monthly cost${missing ? " · some need exchange rates" : ""}`,
      `Total · <strong>${moneyLabel(total, currency, income)}</strong>${amountsHidden() && income ? " of income" : ""}`)}
    ${ranking("Recurring payments", selected, rows.map(({ id, name, cadence, next, amount, price, value }) => ({
      id, name: escape(name), amount: moneyLabel(value, currency, total), className: "recurring-row",
      more: `<small>${amountsHidden() ? cadence : price && price.currency !== currency ? `${amountLabel(price)} ${cadence.toLowerCase()}`
        : cadence === "Yearly" ? `${moneyLabel(amount, currency)} yearly` : cadence} · ${due(next, cadence)}</small>${meter(value / max)}`,
    })))}`;
}
