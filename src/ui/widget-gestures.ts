import { isDashboardWidget, packWidgets, spanWidth, type DashboardWidget, type WidgetPlacement, type WidgetWidth } from "../core/dashboard";
import { layoutWidgets, widgetSpacing, widgetWidth } from "./widget-layout";

type Point = { x: number; y: number };
type Edge = "left" | "right";
type Tile = WidgetPlacement & { element: HTMLElement; height: number };

interface Gesture {
  card: HTMLElement;
  grid: HTMLElement;
  id: DashboardWidget;
  contact: number;
  touch: boolean;
  edge?: Edge;
  start: Point;
  point: Point;
  rect: DOMRect;
  others: Tile[];
  originalIndex: number;
  slot: number;
  width: WidgetWidth;
  placeholder?: HTMLElement;
}

const positionOf = ({ clientX, clientY }: MouseEvent | Touch) => ({ x: clientX, y: clientY });
const placementOf = (card: HTMLElement): WidgetPlacement => ({
  id: card.dataset.widget as DashboardWidget, width: widgetWidth(card), ...card.hasAttribute("data-widget-expanded") ? { expanded: true as const } : {},
});

export function widgetGestures(
  root: HTMLElement,
  commit: (layout: WidgetPlacement[], id: DashboardWidget, edge?: Edge) => void,
) {
  let active: Gesture | undefined;
  let frame = 0;
  let hold = 0;
  let dragged = false;

  function finish(save = false) {
    const gesture = active;
    if (!gesture) return false;
    active = undefined;
    clearTimeout(hold);
    cancelAnimationFrame(frame);
    if (!gesture.touch && root.hasPointerCapture(gesture.contact)) root.releasePointerCapture(gesture.contact);
    const { card, grid, placeholder, slot, width, id, edge } = gesture;
    if (!placeholder) return false;
    placeholder.remove();
    grid.classList.remove("widgets-shuffling");
    card.classList.remove("widget-floating");
    for (const property of ["top", "left"]) card.style.removeProperty(property);
    if (save && (slot !== gesture.originalIndex || width !== widgetWidth(card))) {
      const layout = gesture.others.map(({ element }) => placementOf(element));
      layout.splice(slot, 0, { ...placementOf(card), width });
      commit(layout, id, edge);
    } else layoutWidgets(grid);
    return true;
  }

  function update(gesture: Gesture) {
    const { card, grid, start, point, rect, placeholder, edge, others } = gesture;
    if (!placeholder) return;
    const { gap, columns, columnWidth } = widgetSpacing(grid);
    const board = grid.getBoundingClientRect();
    const dx = point.x - start.x;
    const dy = point.y - start.y;
    let left = rect.left + dx;
    let top = rect.top + dy;
    if (edge) {
      const preview = Math.min(grid.clientWidth, Math.max(columnWidth, rect.width + (edge === "left" ? -dx : dx)));
      gesture.width = spanWidth(Math.round((preview + gap) / (columnWidth + gap)), columns);
      left = edge === "left" ? rect.right - preview : rect.left;
      top = rect.top;
      card.style.width = `${preview}px`;
      placeholder.dataset.width = gesture.width;
      placeholder.style.height = `${card.offsetHeight}px`;
    }
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;

    // Score the available insertion points without using the cards' animated positions.
    const item = { width: gesture.width, height: 0 };
    const distance = (index: number) => {
      const slot = packWidgets([...others.slice(0, index), item], gap, columns).positions.at(-1)!;
      return Math.hypot(left - board.left - slot.column * (columnWidth + gap), top - board.top - slot.top);
    };
    let slot = gesture.slot;
    let best = distance(slot) - 10;
    for (let index = 0; index <= others.length; index++) {
      if (index === gesture.slot) continue;
      const score = distance(index);
      if (score < best) {
        slot = index;
        best = score;
      }
    }
    const moved = slot !== gesture.slot;
    if (moved) {
      gesture.slot = slot;
      grid.insertBefore(placeholder, others[slot]?.element ?? null);
    }
    if (edge || moved) layoutWidgets(grid);
  }

  function autoscroll() {
    const gesture = active;
    if (!gesture?.placeholder) return;
    const scroller = gesture.grid.parentElement!;
    const { left, right } = scroller.getBoundingClientRect();
    const { x, y } = gesture.point;
    const speed = (value: number, min: number, max: number, margin: number) =>
      (Math.max(0, value - max + margin) - Math.max(0, min + margin - value)) / 5;
    const dx = speed(x, left, right, 32);
    const toolbar = root.querySelector(".dashboard-edit-bar")?.getBoundingClientRect().bottom ?? 0;
    const dy = speed(y, toolbar, innerHeight, 54);
    if (dx) scroller.scrollLeft += dx;
    if (dy) window.scrollBy(0, dy);
    if (dx || dy) update(gesture);
    frame = requestAnimationFrame(autoscroll);
  }

  function begin(gesture: Gesture) {
    const { card, grid, rect } = gesture;
    dragged = true;
    if (!gesture.touch) root.setPointerCapture(gesture.contact);
    const placeholder = document.createElement("div");
    placeholder.className = "widget-placeholder";
    placeholder.dataset.width = gesture.width;
    placeholder.style.height = `${card.offsetHeight}px`;
    placeholder.setAttribute("aria-hidden", "true");
    card.before(placeholder);
    gesture.placeholder = placeholder;
    card.classList.add("widget-floating");
    Object.assign(card.style, { top: `${rect.top}px`, left: `${rect.left}px`, width: `${rect.width}px` });
    grid.classList.add("widgets-shuffling");
    layoutWidgets(grid);
    if (!gesture.edge) frame = requestAnimationFrame(autoscroll);
  }

  function prepare(origin: Element, point: Point, contact: number, touch: boolean) {
    if (active || root.getAttribute("aria-busy") === "true" || origin.closest("button:not([data-widget-grab]), select, input, :disabled")) return;
    const card = origin.closest<HTMLElement>("[data-widget-edit]");
    const grid = card?.parentElement;
    const id = card?.dataset.widget;
    if (!card || !grid || !isDashboardWidget(id)) return;
    const tiles = [...grid.querySelectorAll<HTMLElement>(":scope > [data-widget]")];
    const originalIndex = tiles.indexOf(card);
    const others = tiles.filter(element => element !== card).map(element => ({ ...placementOf(element), element, height: element.offsetHeight }));
    const edge = origin.closest<HTMLElement>("[data-resize-edge]")?.dataset.resizeEdge as Edge | undefined;
    dragged = false;
    active = { card, grid, id, contact, touch, edge, rect: card.getBoundingClientRect(), start: point, point,
      others, originalIndex, slot: originalIndex, width: widgetWidth(card) };
    return active;
  }

  root.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    dragged = false;
    const origin = event.target as Element;
    if (event.pointerType === "touch" && !origin.closest("[data-resize-edge]")) return;
    prepare(origin, positionOf(event), event.pointerId, false);
  });
  const pointerGesture = ({ pointerId }: PointerEvent) => active && !active.touch && active.contact === pointerId ? active : undefined;
  window.addEventListener("pointermove", event => {
    const gesture = pointerGesture(event);
    if (!gesture) return;
    gesture.point = positionOf(event);
    if (!gesture.placeholder) {
      if (Math.hypot(gesture.point.x - gesture.start.x, gesture.point.y - gesture.start.y) < 6) return;
      begin(gesture);
    }
    update(gesture);
  });
  window.addEventListener("pointerup", event => {
    const gesture = pointerGesture(event);
    if (!gesture) return;
    gesture.point = positionOf(event);
    update(gesture);
    finish(true);
  });
  const cancelPointer = (event: PointerEvent) => { if (pointerGesture(event)) finish(); };
  window.addEventListener("pointercancel", cancelPointer);
  root.addEventListener("lostpointercapture", cancelPointer);

  root.addEventListener("touchstart", event => {
    const origin = event.target as Element;
    if (origin.closest("[data-resize-edge]")) return;
    dragged = false;
    if (event.touches.length !== 1) { finish(); return; }
    const touch = event.touches[0];
    const gesture = prepare(origin, positionOf(touch), touch.identifier, true);
    if (gesture) hold = window.setTimeout(() => begin(gesture), 225);
  }, { passive: true });
  /** The touch gesture an event continues, moved to the touch's position. */
  const touchGesture = ({ changedTouches }: TouchEvent) => {
    const touch = active?.touch && [...changedTouches].find(({ identifier }) => identifier === active!.contact);
    if (!active || !touch) return;
    active.point = positionOf(touch);
    return active;
  };
  root.addEventListener("touchmove", event => {
    const gesture = touchGesture(event);
    if (!gesture) return;
    if (gesture.placeholder && event.cancelable) {
      event.preventDefault();
      update(gesture);
    } else if (Math.hypot(gesture.point.x - gesture.start.x, gesture.point.y - gesture.start.y) >= 6) finish();
  }, { passive: false });
  root.addEventListener("touchend", event => {
    const gesture = touchGesture(event);
    if (!gesture) return;
    if (gesture.placeholder && event.cancelable) event.preventDefault();
    update(gesture);
    finish(true);
  });
  root.addEventListener("touchcancel", () => { if (active?.touch) finish(); });
  root.addEventListener("contextmenu", event => {
    if ((event.target as Element).closest("[data-widget-edit]")) event.preventDefault();
  });
  window.addEventListener("blur", () => finish());
  root.addEventListener("click", event => {
    if (dragged && event.detail) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    dragged = false;
  }, true);
  return () => finish();
}
