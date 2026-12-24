import {
  dashboardLayout, hasWidgetHeight, isDashboardWidget, moveWidget, optionDefaults, saveDashboard, spanWidth, widgetSpan,
  type DashboardWidget, type WidgetPlacement,
} from "../core/dashboard";
import { updateLedger } from "../core/storage";
import { activeProfile, type AppState } from "./view";
import { widgetGestures } from "./widget-gestures";
import { widgetSpacing } from "./widget-layout";

/**
 * The layout editor's controls: moving, resizing, adding and removing cards, list heights, profiles, and saving.
 * Returns a function that cancels a drag in progress, and says whether there was one; a render calls it first.
 */
export function dashboardEditing(root: HTMLElement, state: AppState, render: (focus?: string) => void,
  act: (action: () => Promise<void>) => Promise<boolean>) {
  const editingLayout = () => {
    const { profile, changes } = state.dashboardEdit!;
    return changes[profile] ?? dashboardLayout(state.ledger, profile);
  };
  const change = (widgets: WidgetPlacement[], focus?: string) => {
    const editor = state.dashboardEdit!;
    editor.changes[editor.profile] = widgets;
    render(focus);
  };
  const resizeFocus = (id: DashboardWidget) => `[data-widget-resize="${id}"]:not([hidden])`;
  const cancel = () => {
    state.dashboardEdit = undefined;
    render("[data-dashboard-edit]");
  };
  const cancelGesture = widgetGestures(root, (layout, id, edge) => {
    if (state.dashboardEdit) change(layout, edge ? resizeFocus(id) : `[data-widget-grab="${id}"]`);
  });

  root.addEventListener("click", (event) => {
    const element = (event.target as Element).closest("button");
    if (!element || state.busy || element.disabled) return;
    if (element.hasAttribute("data-dashboard-edit")) {
      state.dashboardEdit = { profile: activeProfile(state), changes: {}, options: {} };
      return render("[data-dashboard-save]");
    }
    const editor = state.dashboardEdit;
    if (!editor) return;
    const { widgetRemove, widgetHeight } = element.dataset;
    if (element.hasAttribute("data-dashboard-cancel")) cancel();
    else if (element.hasAttribute("data-dashboard-save")) {
      if (!editor.changes.desktop && !editor.changes.mobile && !Object.keys(editor.options).length) return cancel();
      void act(async () => {
        state.ledger = await updateLedger(current => saveDashboard(current, editor));
        // The saved defaults now apply instead of variants picked while browsing.
        state.dashboardEdit = undefined;
        state.choices = undefined;
      });
    } else if (element.hasAttribute("data-dashboard-profile") && (element.value === "desktop" || element.value === "mobile")) {
      editor.profile = element.value;
      render();
    } else if (element.hasAttribute("data-dashboard-reset")) {
      editor.options[editor.profile] = { ...optionDefaults };
      change(dashboardLayout({}, editor.profile));
    } else if (isDashboardWidget(widgetRemove)) change(editingLayout().filter(({ id }) => id !== widgetRemove), "#dashboard-add-toggle");
    else if (isDashboardWidget(widgetHeight) && hasWidgetHeight(widgetHeight)) {
      const expanded = element.value === "1" ? true as const : undefined;
      const layout = editingLayout();
      if (layout.find(item => item.id === widgetHeight)?.expanded !== expanded)
        change(layout.map(item => item.id === widgetHeight ? { ...item, expanded } : item));
    }
  });

  root.addEventListener("change", (event) => {
    const input = event.target as HTMLSelectElement;
    if (input.id === "dashboard-add" && state.dashboardEdit && isDashboardWidget(input.value))
      change([...editingLayout(), { id: input.value, width: "row" }]);
  });

  root.addEventListener("keydown", (event) => {
    const target = event.target as HTMLElement;
    if (!state.dashboardEdit || state.view !== "flow" || state.busy) return;
    if (event.key === "Escape" && !target.closest(":popover-open, dialog")) {
      event.preventDefault();
      if (!cancelGesture()) cancel();
      return;
    }
    const { widgetResize, resizeEdge, widgetGrab: id } = target.dataset;
    if (isDashboardWidget(widgetResize) && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const { columns } = widgetSpacing(root.querySelector<HTMLElement>(".dashboard-grid")!);
      const layout = editingLayout();
      const current = widgetSpan(layout.find(item => item.id === widgetResize)!.width, columns);
      const step = event.key === (resizeEdge === "left" ? "ArrowLeft" : "ArrowRight") ? 1 : -1;
      const span = event.key === "Home" ? 1 : event.key === "End" ? columns : current + step;
      const width = spanWidth(Math.max(1, span), columns);
      change(layout.map(item => item.id === widgetResize ? { ...item, width } : item), resizeFocus(widgetResize));
    } else if (isDashboardWidget(id) && ["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      const layout = editingLayout();
      const step = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
      const next = layout[layout.findIndex(item => item.id === id) + step];
      if (!next) return;
      change(moveWidget(layout, id, next.id));
      root.querySelector(`[data-widget-grab="${id}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  });

  return cancelGesture;
}
