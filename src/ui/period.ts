import { addMonths } from "../core/dates";
import { escape, icon, monthName, monthTitle } from "./html";
import { anchorMenu } from "./select";

const previousIcon = icon('<path d="m15 6-6 6 6 6"/>', 18);
const nextIcon = icon('<path d="m9 6 6 6-6 6"/>', 18);
const longMonth = new Intl.DateTimeFormat("en", { month: "long", year: "numeric", timeZone: "UTC" });
const periodTitle = (period: string) => !period ? "All time" : period.length === 4 ? period : longMonth.format(new Date(`${period}-01T00:00:00Z`));

/** An arrow; one that leads nowhere stays focusable, so that the focus isn't lost at the last month. */
const arrow = (direction: "Previous" | "Next", unit: string, attribute: string, target: string, first: string, last: string, focus = "") => {
  const possible = target && target >= first.slice(0, target.length) && target <= last.slice(0, target.length);
  const label = `${direction} ${unit}`;
  return `<button type="button" class="period-arrow" ${focus} aria-label="${label}" title="${label}" ${possible ? `${attribute}="${target}"` : 'aria-disabled="true"'}>${direction === "Previous" ? previousIcon : nextIcon}</button>`;
};

/**
 * A year's months, with the arrows to other years and the choice of all of it. While a whole year is reported, its
 * arrows report the next one; otherwise they only turn the page, to choose a month there.
 */
export function yearMenu(year: string, { period = "", first = "", last = "", today = "" }: DOMStringMap) {
  const choice = (value: string, label: string, attributes = "") =>
    `<button type="button" data-period="${value}" aria-pressed="${value === period}" ${attributes}>${label}</button>`;
  const months = Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, "0")}`);
  const browse = (direction: "Previous" | "Next", step: number) => arrow(direction, "year", period.length === 4 ? "data-period" : "data-period-year", String(Number(year) + step), first, last);
  return `<div class="period-year">${browse("Previous", -1)}<strong aria-live="polite">${year}</strong>${browse("Next", 1)}</div>
    <div class="period-months">${months.map((month) => choice(month, monthName(month),
      `aria-label="${periodTitle(month)}" ${month === today ? 'aria-current="date"' : ""} ${month < first || month > last ? "disabled" : ""}`)).join("")}</div>
    <div class="period-spans">${choice(year, `All ${year}`)}${choice("", "All time")}</div>`;
}

/** The reported month or year, with arrows to the ones beside it and a menu of every month from `first` to `last`. */
export function periodPicker(period: string, first: string, last: string, today: string) {
  const yearly = period.length === 4;
  const step = (direction: "Previous" | "Next", by: number) => arrow(direction, yearly ? "year" : "month", "data-period",
    !period ? "" : yearly ? String(Number(period) + by) : addMonths(period, by), first, last, `data-focus="period:${direction}"`);
  return `<div class="period-control" role="group" aria-label="Period">${step("Previous", -1)}
    <button type="button" id="period" class="select-trigger" popovertarget="period-menu" aria-haspopup="dialog"><span class="full-label">${periodTitle(period)}</span><span class="compact-label">${
      period.length === 7 ? monthTitle(period) : periodTitle(period)}</span></button>
    <div id="period-menu" class="select-menu period-menu" popover role="dialog" aria-label="Choose a period"
      data-period="${escape(period)}" data-first="${first}" data-last="${last}" data-today="${today}"></div>${step("Next", 1)}</div>`;
}

/** Opens the menu and moves around in it. A choice is a `data-period` button, which the page handles first and draws again. */
export function attachPeriodPicker(root: HTMLElement) {
  const show = (menu: HTMLElement, year: string, focus: string) => {
    menu.innerHTML = yearMenu(year, menu.dataset);
    if (!menu.matches(":popover-open")) menu.showPopover();
    anchorMenu(menu.parentElement!, menu, 256)();
    menu.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
  };
  root.addEventListener("click", (event) => {
    const button = (event.target as Element).closest<HTMLElement>("#period, [data-period-year], .period-year [data-period]");
    const menu = root.querySelector<HTMLElement>("#period-menu");
    if (!button || !menu) return;
    // The browser would open the menu before it is filled and placed.
    event.preventDefault();
    const year = button.dataset.periodYear ?? button.dataset.period;
    if (year) return show(menu, year, `[aria-label="${button.getAttribute("aria-label")}"]`);
    if (menu.matches(":popover-open")) return menu.hidePopover();
    show(menu, (menu.dataset.period || menu.dataset.last!).slice(0, 4), '[aria-pressed="true"]');
  });
  root.addEventListener("keydown", (event) => {
    const button = event.target as HTMLElement;
    const menu = button.closest<HTMLElement>("#period-menu");
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -4, ArrowDown: 4, PageUp: -12, PageDown: 12 }[event.key];
    const month = button.dataset.period;
    if (!menu || !step) return;
    if (month?.length !== 7) {
      if (Math.abs(step) !== 12) return;
      event.preventDefault();
      return menu.querySelector<HTMLElement>(`[aria-label="${step < 0 ? "Previous" : "Next"} year"]`)!.click();
    }
    event.preventDefault();
    const { first = "", last = "" } = menu.dataset;
    let next = addMonths(month, step);
    // A year away may start later or end earlier than this month.
    if (Math.abs(step) === 12) next = next < first && next.slice(0, 4) === first.slice(0, 4) ? first : next > last && next.slice(0, 4) === last.slice(0, 4) ? last : next;
    if (next >= first && next <= last) show(menu, next.slice(0, 4), `[data-period="${next}"]`);
  });
}
