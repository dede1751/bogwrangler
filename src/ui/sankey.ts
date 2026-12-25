import { flowColumns, type CashFlows, type FlowLink } from "../core/flows";
import { empty, escape, plain, plural, share, tip } from "./html";

const cashHeadings = ["Payer", "Income category", "Account", "Spending group", "Expense category", "Payee"];
const compactHeadings = ["Payer", "Income", "Account", "Group", "Expense", "Payee"];

/** `tall` keeps a wide chart as high as the sunburst with a card under it, so that a year's extra rows don't rearrange the dashboard. */
export function sankey(flows: CashFlows, currency: string, selection: string, condensed = true, compact = false, tall = false): string {
  const nodes = new Map(flows.nodes.map((node) => [node.id, node]));
  // The condensed view leaves out payers and payees.
  const links = flows.links.filter(({ from, to }) => !condensed ||
    (nodes.get(from)!.column > flowColumns.payer && nodes.get(to)!.column < flowColumns.payee));
  if (!links.length) return empty("No income or expenses in this period.");

  // Detailed flows scroll on narrow cards to keep all six columns legible.
  const small = compact && condensed;
  const width = small ? 360 : condensed ? 960 : 1080;
  const cashColumns = small ? compactHeadings : cashHeadings;
  const headings = condensed ? cashColumns.slice(1, -1) : cashColumns;
  const column = (id: string) => nodes.get(id)!.column - Number(condensed);
  const columns = headings.map(() => new Map<string, { from: number; to: number }>());
  for (const link of links) {
    for (const side of ["from", "to"] as const) {
      const id = link[side];
      const values = columns[column(id)];
      const value = values.get(id) ?? { from: 0, to: 0 };
      value[side] += link.value;
      values.set(id, value);
    }
  }
  const labelHeight = compact ? 26 : 18;
  const gap = labelHeight + 1;
  const padding = 6;
  // Narrow charts name a node above its bar, since a centred name would cover the bar and most of the ribbons beside it.
  const top = compact ? (small ? 22 : 30) + labelHeight : 40;
  const margin = top + 12;
  const rows = Math.max(...columns.map((values) => values.size));
  const height = Math.max(small ? 300 : tall ? 0.9 * width : 420, rows * (compact ? 41 : tall ? 32 : 36) + margin);
  const values = columns.map((entries) => [...entries]
    .map(([id, sides]) => ({ ...nodes.get(id)!, sides, value: Math.max(sides.from, sides.to) }))
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label)));
  // Short category names leave more room for ribbons. Allow for the icon and node gap.
  const categoryInset = (index: number) => Math.min(224, Math.max(80,
    ...values[index].map(({ label, icon }) => 16 + (icon ? 22 : 0) + label.length * 9)));
  const leftInset = small ? 43 : condensed ? Math.max(68, categoryInset(0) / 2) : 162;
  const rightInset = compact ? (small ? 50 : 82) : condensed ? categoryInset(values.length - 1) : 174;
  const step = (width - leftInset - rightInset) / (headings.length - 1);
  const x = headings.map((_, index) => leftInset + index * step);
  if (!condensed) {
    const last = values.length - 1;
    const categoryOrder = new Map(values[last - 1].map(({ id }, index) => [id, index]));
    const payeeOrder = new Map(links.filter(({ from }) => categoryOrder.has(from)).map(({ from, to }) => [to, categoryOrder.get(from)!]));
    values[last].sort((a, b) => payeeOrder.get(a.id)! - payeeOrder.get(b.id)!);
  }
  const scale = Math.min(...values.filter((items) => items.length).map((items) =>
    (height - margin - items.length * padding - (items.length - 1) * gap) / items.reduce((sum, item) => sum + item.value, 0)));
  const positions = values.map((items) => {
    const used = items.reduce((sum, item) => sum + item.value * scale + padding + gap, 0) - gap;
    // Short columns are centred, but start near the top of a tall chart, where a phone shows it first.
    let y = top + Math.min(90, (height - margin - used) / 2);
    return new Map(items.map((node) => {
      const size = node.value * scale + padding;
      const position = { ...node, y, height: size, from: (size - node.sides.from * scale) / 2, to: (size - node.sides.to * scale) / 2 };
      y += size + gap;
      return [node.id, position];
    }));
  });
  const position = (link: FlowLink, side: "from" | "to") => positions[column(link[side])].get(link[side])!;
  // Hidden amounts are shares of the period's income, or of its spending without income.
  const money = (value: number) => plain(value, currency, flows.income || flows.expenses);

  const paths = links
    .sort((a, b) => position(a, "from").y - position(b, "from").y || position(a, "to").y - position(b, "to").y)
    .map((link) => {
      const source = position(link, "from"), target = position(link, "to");
      const left = x[column(link.from)] + 4;
      const right = x[column(link.to)] - 4;
      const middle = (left + right) / 2;
      const thickness = link.value * scale;
      const from = source.y + source.from, to = target.y + target.to;
      source.from += thickness;
      target.to += thickness;
      const count = new Set(link.transactionIds).size;
      const card = tip({ title: `${source.label} → ${target.label}`, sub: plural(count, "payment"),
        rows: [["Amount", money(link.value)], ...link.value < source.value ? [[`Share of ${source.label}`, share(link.value, source.value)] as const] : []] });
      const path = `M ${left} ${from} C ${middle} ${from} ${middle} ${to} ${right} ${to} L ${right} ${to + thickness} C ${middle} ${to + thickness} ${middle} ${from + thickness} ${left} ${from + thickness} Z`;
      const selected = selection === link.id;
      return `<path d="${path}" fill="${escape(link.color)}" class="flow-link${selected ? " selected" : ""}" data-flow="${escape(link.id)}" role="button" tabindex="0" aria-pressed="${selected}" ${card}></path>`;
    })
    .join("");
  const labels = positions.map((items, index) => [...items.values()].map((node) => {
    const last = index === x.length - 1;
    const outer = index === 0 && !condensed ? -1 : last && !compact ? 1 : 0;
    const labelWidth = outer < 0 ? leftInset - 12 : outer > 0 ? rightInset - 12
      : index === 0 ? Math.min(step - 2, 2 * leftInset) : last ? 2 * rightInset : step - 2;
    const labelX = outer < 0 ? 0 : outer > 0 ? x[index] + 12 : x[index] - labelWidth / 2;
    const align = outer < 0 ? "auto 0" : outer > 0 ? "0 auto" : "auto";
    const fill = node.color ?? (node.column === flowColumns.account ? "var(--account-node)" : "var(--neutral-node)");
    return `<g tabindex="0" role="group" ${tip({ title: node.label, rows: [["Total", money(node.value)]] })}>
        <rect x="${x[index] - 7}" y="${node.y}" width="14" rx="2" height="${node.height}" fill="${escape(fill)}"/>
        <foreignObject x="${labelX}" y="${compact ? node.y - labelHeight : node.y + (node.height - labelHeight) / 2}" width="${labelWidth}" height="${labelHeight}" pointer-events="none">
          <div class="node-row"><div class="node-label${outer ? "" : " node-label-inner"}" style="margin-inline:${align}">${node.icon && !small ? `<span class="node-icon" aria-hidden="true">${escape(node.icon)}</span> ` : ""}${escape(node.label)}</div></div>
        </foreignObject>
      </g>`;
  }).join("")).join("");
  return `<div class="flow-scroll"><svg class="sankey${compact ? " wrap-labels" : ""}${small ? " compact-chart" : ""}" viewBox="0 0 ${width} ${height}" aria-label="Cash flows in ${escape(currency)}">
    ${headings.map((label, index) => `<text x="${x[index]}" y="${small ? 14 : 21}" text-anchor="middle" class="column-label">${label}</text>`).join("")}
    ${paths}${labels}
  </svg></div>`;
}
