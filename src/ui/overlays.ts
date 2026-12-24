import type { Tip } from "./html";

/** A hidden element over the page, outside the re-rendered app. */
function overlay(tag: string, className: string, role: string) {
  const element = Object.assign(document.createElement(tag), { className, hidden: true });
  element.setAttribute("role", role);
  return document.body.appendChild(element);
}

// Confirmations fade on their own over the page; errors stay in the page until the next action.
// A popover, so it also shows over an open dialog.
const toast = overlay("p", "toast", "status");
toast.popover = "manual";
toast.hidden = false;
let toastTimer = 0;
export function showToast(message: string) {
  if (!message) return;
  toast.textContent = message;
  toast.hidePopover();
  toast.showPopover();
  toast.getAnimations().forEach((animation) => animation.cancel());
  toast.animate([{ opacity: 1 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }], 2500);
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.hidePopover(), 2500);
}

function renderTip(element: HTMLElement, { title, sub, rows = [], total, note }: Tip) {
  const part = (tag: string, className: string, text?: string) => Object.assign(document.createElement(tag), { className, textContent: text ?? "" });
  const row = ([label, value, color]: readonly [string, string, string?], className = "") => {
    const name = part("dt", className, label);
    if (color) name.prepend(Object.assign(part("i", "swatch"), { style: `--series:${color}` }));
    return [name, part("dd", className, value)];
  };
  const list = rows.length || total ? part("dl", "tip-rows") : undefined;
  list?.append(...rows.flatMap((item) => row(item)), ...total ? row(total, "tip-total") : []);
  element.replaceChildren(...[title && part("strong", "tip-title", title), sub && part("span", "tip-sub", sub), list, note && part("p", "tip-note", note)]
    .filter((child): child is HTMLElement => Boolean(child)));
}

/** Shows the hover card of the element under the pointer or focus, from its `data-tooltip`. */
export function attachTooltips(root: HTMLElement) {
  const tooltip = overlay("div", "flow-tooltip", "tooltip");
  const hide = () => { tooltip.hidden = true; };
  const show = (event: MouseEvent | FocusEvent) => {
    const target = (event.target as Element).closest<HTMLElement | SVGElement>("[data-tooltip]");
    tooltip.hidden = !target;
    if (!target) return;
    renderTip(tooltip, JSON.parse(target.dataset.tooltip!));
    const { x, y } = event instanceof MouseEvent ? { x: event.clientX, y: event.clientY } : target.getBoundingClientRect();
    tooltip.style.left = `${Math.max(8, Math.min(x + 12, document.documentElement.clientWidth - tooltip.offsetWidth - 8))}px`;
    tooltip.style.top = `${Math.max(8, Math.min(y + 18, innerHeight - tooltip.offsetHeight - 8))}px`;
  };
  root.addEventListener("pointermove", show);
  root.addEventListener("focusin", show);
  root.addEventListener("click", (event) => {
    // Keyboard clicks keep the card that focus showed.
    if (!event.detail) return;
    if ((event.target as Element).closest("g[data-tooltip], [data-dashboard-month], [data-pace-day], [data-tooltip-click]")) show(event);
    else hide();
  });
  root.addEventListener("pointerleave", hide);
  root.addEventListener("focusout", hide);
  window.addEventListener("scroll", hide, true);
}
