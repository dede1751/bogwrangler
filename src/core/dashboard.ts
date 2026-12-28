import { isRecord, type Ledger } from "./model";
import { placeLevels } from "./places";

export const widgetTitles = {
  summary: "Summary",
  expenses: "Expense breakdown",
  monthly: "Monthly spending",
  pace: "Spending pace",
  comparison: "Income vs expenses",
  payees: "Top payees",
  people: "People cash flow",
  shared: "Shared expenses",
  balances: "Account balances",
  sankey: "Cash flow",
  sunburst: "Sunburst",
  history: "Balance history",
  movers: "Category movers",
  visits: "Visits and prices",
  savings: "Savings rate",
  trips: "Holiday trips",
  recurring: "Recurring payments",
  map: "Places map",
  places: "Top places",
  calendar: "Where was I",
} as const;

export type DashboardWidget = keyof typeof widgetTitles;
export type DashboardProfile = "desktop" | "mobile";
/** A column widget spans one grid column, a wide widget two, and a row widget the full width. */
export type WidgetWidth = "column" | "wide" | "row";
export interface WidgetPlacement {
  id: DashboardWidget;
  width: WidgetWidth;
  expanded?: true;
}
export type DashboardLayouts = Partial<Record<DashboardProfile, WidgetPlacement[]>>;
export const hasWidgetHeight = (id: DashboardWidget) => ["trips", "recurring", "shared", "people", "visits"].includes(id);
/** Charts can stretch to line up with the rest of their row; lists and tables keep their natural height. */
export const canStretch = ({ id, expanded }: Pick<WidgetPlacement, "id" | "expanded">) =>
  !expanded && !["summary", "balances", "people", "shared", "places", "calendar"].includes(id);

// The two flow charts share the first row, then rows of equal chart cards, then the naturally sized lists.
const defaults: Record<DashboardProfile, DashboardWidget[]> = {
  desktop: ["summary", "sunburst", "sankey", "monthly", "savings", "recurring", "pace", "history", "visits", "trips", "map", "places", "calendar", "movers", "balances", "people", "shared"],
  mobile: ["summary", "sunburst", "sankey", "monthly", "pace", "movers", "visits", "savings", "recurring", "history", "trips", "map", "places", "calendar", "balances", "people"],
};
const defaultWidths: Partial<Record<DashboardWidget, WidgetWidth>> = { summary: "row", sankey: "wide", history: "wide", map: "wide", calendar: "wide" };

export const isDashboardWidget = (value: unknown): value is DashboardWidget =>
  typeof value === "string" && Object.hasOwn(widgetTitles, value);

export const dashboardLayout = (ledger: Pick<Ledger, "dashboard">, profile: DashboardProfile): WidgetPlacement[] =>
  ledger.dashboard?.[profile] ?? defaults[profile].map((id) => ({ id, width: profile === "mobile" ? "row" : defaultWidths[id] ?? "column" }));

export const widgetSpan = (width: WidgetWidth, columns: number) =>
  width === "row" ? columns : width === "wide" ? Math.min(2, columns) : 1;
export const spanWidth = (span: number, columns: number): WidgetWidth =>
  span >= columns ? "row" : span === 2 ? "wide" : "column";

/**
 * Places each widget at the leftmost position where it can sit highest, in layout order.
 * When widgets starting at the same height fill the full width, stretchable ones grow to the tallest,
 * so the next row starts level whatever the period makes the charts measure. If the next widget mostly fits
 * under the shortest of them, it stacks there instead, and the stack and the rest of the row end level.
 * With `fill`, a card that leaves the other of two columns empty lets the next narrow card move up into the hole.
 */
export function packWidgets(widgets: { width: WidgetWidth; height: number; stretch?: boolean }[], gap: number, columns = 2, fill = false) {
  const bottoms: number[] = Array(columns).fill(0);
  const positions: { column: number; span: number; top: number; height: number }[] = [];
  const rows = new Map<number, number[]>();
  // A card stacked under the shortest card of a full row, and the row it lines up with.
  let stack: { below: number; top: number; bottom: number; row: number[] } | undefined;
  let hole: { column: number; top: number; height: number } | undefined;
  widgets.forEach(({ width, height, stretch }, index) => {
    const span = widgetSpan(width, columns);
    if (hole && span === 1) {
      const { column, top, height: room } = hole;
      hole = undefined;
      positions.push({ column, span, top, height: stretch ? room : height });
      return;
    }
    let column = 0, top = Infinity;
    for (let start = 0; start + span <= columns; start++) {
      const candidate = Math.max(...bottoms.slice(start, start + span));
      if (candidate < top) [column, top] = [start, candidate];
    }
    if (fill && columns === 2 && span === 2 && bottoms[0] !== bottoms[1]) {
      const start = Math.min(...bottoms), empty = bottoms.indexOf(start), room = top - gap - start;
      const next = widgets.slice(index + 1).find((widget) => widgetSpan(widget.width, columns) === 1);
      if (next && next.height * 0.75 <= room) {
        // A card a little too tall for the hole pushes this one down, and the card beside the hole ends level with it.
        const extra = Math.max(0, next.height - room);
        const beside = positions.map(({ column }) => column).lastIndexOf(1 - empty);
        if (widgets[beside].stretch) positions[beside].height += extra;
        hole = { column: empty, top: start, height: room + extra };
        top += extra;
      }
    }
    bottoms.fill(top + height + gap, column, column + span);
    positions.push({ column, span, top, height });
    if (stack) {
      // The stacked card and the rest of its row end on the same line: whichever side is shorter stretches.
      const { below, top: rowTop, bottom: rowBottom, row: members } = stack;
      stack = undefined;
      const end = top + height;
      if (column === positions[below].column && top === rowTop + positions[below].height + gap) {
        if (end < rowBottom && stretch) {
          positions[index].height = rowBottom - top;
          bottoms.fill(rowBottom + gap, column, column + span);
        } else if (end > rowBottom) for (const member of members) {
          const other = positions[member];
          if (member === below || !widgets[member].stretch || bottoms.slice(other.column, other.column + other.span).some(value => value !== rowBottom + gap)) continue;
          other.height = end - rowTop;
          bottoms.fill(end + gap, other.column, other.column + other.span);
        }
      }
    }
    const row = [...rows.get(top) ?? [], index];
    rows.set(top, row);
    if (row.reduce((sum, member) => sum + positions[member].span, 0) !== columns) return;
    const bottom = Math.max(...row.map(member => top + positions[member].height));
    // When the next card mostly fits under the row's shortest card, it stacks there instead of that card stretching.
    const next = widgets[index + 1];
    const shortest = row.reduce((a, b) => positions[b].height < positions[a].height ? b : a);
    const stacks = next && widgetSpan(next.width, columns) <= positions[shortest].span &&
      next.height * 0.75 <= bottom - top - positions[shortest].height - gap;
    if (stacks) stack = { below: shortest, top, bottom, row };
    for (const member of row) {
      const position = positions[member];
      const end = top + position.height + gap;
      if (stacks && member === shortest) continue;
      if (!widgets[member].stretch || bottoms.slice(position.column, position.column + position.span).some(value => value !== end)) continue;
      position.height = bottom - top;
      bottoms.fill(bottom + gap, position.column, position.column + position.span);
    }
  });
  return { positions, height: Math.max(0, Math.max(...bottoms) - gap) };
}

export function moveWidget(layout: WidgetPlacement[], id: DashboardWidget, target: DashboardWidget) {
  const from = layout.findIndex(item => item.id === id);
  const to = layout.findIndex(item => item.id === target);
  if (from < 0 || to < 0 || from === to) return layout;
  const result = [...layout];
  const [moved] = result.splice(from, 1);
  result.splice(to, 0, moved);
  return result;
}

/** Card variants a layout remembers, such as the sunburst's direction, keyed by widget. */
export type WidgetOptions = Partial<Record<DashboardWidget, string>>;
export const optionDefaults: WidgetOptions = { sunburst: "expense", sankey: "condensed", places: "town", calendar: "area", pace: "" };
const levels = placeLevels.map(([level]) => level);
// The values each card accepts; the spending pace card takes any category ID.
const optionValues: Partial<Record<DashboardWidget, string[] | undefined>> =
  { sunburst: ["expense", "income"], sankey: ["condensed", "detailed"], places: levels, calendar: levels, pace: undefined };

const isProfile = (value: string) => value === "desktop" || value === "mobile";

export const isWidgetOptions = (value: unknown): value is Partial<Record<DashboardProfile, WidgetOptions>> =>
  isRecord(value) && Object.entries(value).every(([profile, options]) => isProfile(profile) && isRecord(options) &&
    Object.entries(options).every(([id, option]) => Object.hasOwn(optionValues, id) && typeof option === "string" &&
      (optionValues[id as DashboardWidget]?.includes(option) ?? option.length <= 64)));

const isPlacement = (value: unknown): value is WidgetPlacement => {
  if (!isRecord(value)) return false;
  const { id, width, expanded, ...rest } = value;
  return isDashboardWidget(id) && ["column", "wide", "row"].includes(width as string) &&
    (expanded === undefined || expanded === true && hasWidgetHeight(id)) && !Object.keys(rest).length;
};

export const isDashboardLayouts = (value: unknown): value is DashboardLayouts =>
  isRecord(value) && Object.entries(value).every(([profile, layout]) => isProfile(profile) && Array.isArray(layout) &&
    layout.every(isPlacement) && new Set(layout.map(({ id }) => id)).size === layout.length);

/** Stores edited layouts and each profile's chosen card variants. */
export function saveDashboard<T extends Pick<Ledger, "dashboard" | "dashboardOptions">>(
  ledger: T,
  { changes, options }: { changes: DashboardLayouts; options: Partial<Record<DashboardProfile, WidgetOptions>> },
): T {
  const dashboard = { ...ledger.dashboard }, dashboardOptions = { ...ledger.dashboardOptions };
  for (const [profile, chosen] of Object.entries(options) as [DashboardProfile, WidgetOptions][])
    dashboardOptions[profile] = { ...dashboardOptions[profile], ...chosen };
  for (const [profile, layout] of Object.entries(changes) as [DashboardProfile, WidgetPlacement[]][])
    dashboard[profile] = layout.map(({ id, width, expanded }) => ({ id, width, ...expanded && hasWidgetHeight(id) && { expanded } }));
  return { ...ledger, dashboard, dashboardOptions };
}
