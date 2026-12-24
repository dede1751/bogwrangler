import { packWidgets, widgetSpan, type WidgetWidth } from "../core/dashboard";

export const widgetWidth = (card: HTMLElement) => (card.dataset.width ?? "row") as WidgetWidth;

export function widgetSpacing(grid: HTMLElement) {
  const gap = Number.parseFloat(getComputedStyle(grid).getPropertyValue("--widget-gap"));
  // Wide desktop dashboards get a third column; the phone profile renders full-width rows only.
  const columns = grid.clientWidth >= 1100 ? 3 : 2;
  const columnWidth = (grid.clientWidth - gap * (columns - 1)) / columns;
  return { gap, columns, columnWidth, size: (span: number) => span * columnWidth + (span - 1) * gap };
}

export function layoutWidgets(grid: HTMLElement) {
  const cards = [...grid.children].filter((card): card is HTMLElement =>
    card instanceof HTMLElement && !card.classList.contains("widget-floating"));
  const { gap, columns, columnWidth, size } = widgetSpacing(grid);
  // Set widths before measuring: an absolutely positioned card without one shrinks to its content and measures too tall.
  for (const card of cards) {
    card.style.width = `${size(widgetSpan(widgetWidth(card), columns))}px`;
    card.style.minHeight = "";
  }
  const sizes = cards.map(card => ({
    width: widgetWidth(card), height: card.offsetHeight, stretch: card.hasAttribute("data-widget-stretch"),
  }));
  // The editor keeps the saved order in view, so that a drag starts from it.
  const editing = Boolean(grid.querySelector("[data-resize-edge]"));
  const { positions, height } = packWidgets(sizes, gap, columns, !editing);
  cards.forEach((card, index) => {
    const { column, span, top, height: stretched } = positions[index];
    if (stretched > sizes[index].height) card.style.minHeight = `${stretched}px`;
    for (const handle of card.querySelectorAll<HTMLElement>("[data-resize-edge]")) {
      const left = handle.dataset.resizeEdge === "left";
      handle.hidden = span === 1 && (left ? column === 0 : column + span === columns);
      handle.setAttribute("aria-valuemax", String(columns));
      handle.setAttribute("aria-valuenow", String(widgetSpan(widgetWidth(card), columns)));
    }
    card.style.setProperty("--widget-x", `${column * (columnWidth + gap)}px`);
    card.style.setProperty("--widget-y", `${top}px`);
  });
  grid.style.height = `${height}px`;
}

export function observeWidgetLayout(root: HTMLElement) {
  let grid: HTMLElement | null;
  const observer = new ResizeObserver(() => {
    if (grid) layoutWidgets(grid);
  });
  return () => {
    observer.disconnect();
    grid = root.querySelector(".dashboard-grid");
    if (!grid) return;
    layoutWidgets(grid);
    observer.observe(grid);
    for (const child of grid.children) observer.observe(child);
  };
}
