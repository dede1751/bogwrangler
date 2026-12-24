import type { Category } from "../core/categories";
import { sumKnown } from "../core/money";
import { countryName, type Place } from "../core/gazetteer";
import { isTrip, mainPlaces, type MapBubble, type PlaceGroup, type PlaceLevel, type PlaceTotal } from "../core/places";
import type { createGlobe, GlobeBubble } from "./globe";
import { amountsHidden, empty, escape, icon, legend, moneyLabel, monthName, plain, plural, ranking, share, tip, type Tip } from "./html";
import { flagIcon, flagPatterns, hasFlag } from "./flags";

const compactMoney = (minor: number, currency: string, base: number) => amountsHidden() ? share(minor, base) :
  `${currency} ${new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: minor >= 1e6 ? 1 : 0 }).format(minor / 100)}`;

const neutral = "var(--neutral-node)";

/* Top places */

export function topPlaces(places: PlaceTotal[], categories: Map<string, Category>, currency: string, selected: string) {
  if (!places.length) return empty("No purchases with a known place in this period.");
  const max = Math.max(1, places[0].value);
  // Hidden amounts are shares of spending at all places, and a place's categories shares of the place.
  const total = places.reduce((sum, { value }) => sum + value, 0);
  return ranking("Top places", selected, places.map((place) => {
    const parts = [...place.categories].sort((a, b) => b[1] - a[1]);
    const rest = parts.slice(3).reduce((sum, [, value]) => sum + value, 0);
    const bars = [...parts.slice(0, 3).map(([id, value]) => ({ value, ...categories.get(id) ?? { name: "Uncategorized", color: neutral } })),
      ...rest ? [{ value: rest, name: "Other", color: neutral }] : []];
    return {
      id: place.id, amount: moneyLabel(place.value, currency, total),
      name: `${flagIcon(place.place.country)}${escape(place.name)}${isTrip(place) ? '<small class="row-tag">Trip</small>' : ""}`,
      // The card names the bar's colours.
      attributes: tip({ title: place.name, sub: plural(place.transactionIds.length, "payment"),
        rows: bars.map(({ name, value, color }) => [name, plain(value, currency, place.value), color]) }, false),
      more: `<span class="payee-meter segment-meter" aria-hidden="true" style="width:${100 * place.value / max}%">${bars.map(({ value, color }) =>
        `<span style="flex:${value};background:${escape(color)}"></span>`).join("")}</span>`,
    };
  }), "compact-ranking");
}

/* Where-was-I calendar */

const tripColor = "var(--map-trip)";
const homeColors = ["#3f7fa8", "#54805a", "#9e5a8a", "#c0a03a"];
const longDate = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const dayLabel = (date: string) => longDate.format(new Date(`${date}T00:00:00Z`));

export function placeCalendar(days: ReadonlyMap<string, { place: Place; value: number | undefined; trip: boolean }[]>, year: string, month: string, currency: string, selected: string,
  level: PlaceLevel, compact: boolean, groups: Map<string, PlaceGroup>) {
  if (!days.size) return empty(`No purchases with a known place in ${year}.`);
  // Places are grouped at the chosen level; the four groups with the most non-trip days get their own tile colour.
  const groupDays = new Map<string, { group: PlaceGroup; days: number }>();
  for (const day of days.values()) for (const { place, trip } of day) if (!trip) {
    const group = groups.get(place.id)!;
    groupDays.set(group.id, { group, days: (groupDays.get(group.id)?.days ?? 0) + 1 });
  }
  const home = [...groupDays.values()].sort((a, b) => b.days - a.days).slice(0, homeColors.length).map(({ group }) => group.id);
  const colorOf = (place: Place) => {
    const index = home.indexOf(groups.get(place.id)?.id ?? "");
    return index < 0 ? neutral : homeColors[index];
  };
  // Desktop draws a row per month. Phones draw a column per month and a row per day, so tiles stay large enough to see and tap.
  const [cellWidth, cellHeight, gap] = compact ? [22, 15, 3] : [16, 16, 3];
  const left = compact ? 20 : 34, top = compact ? 16 : 0;
  const position = (m: number, d: number) => compact
    ? [left + m * (cellWidth + gap), top + (d - 1) * (cellHeight + gap)]
    : [left + (d - 1) * (cellWidth + gap), m * (cellHeight + gap)];
  const cells: string[] = [];
  if (compact) for (const d of [1, 5, 10, 15, 20, 25, 30])
    cells.push(`<text x="${left - 5}" y="${top + (d - 1) * (cellHeight + gap) + 11}" text-anchor="end" class="calendar-month" font-size="10">${d}</text>`);
  for (let m = 0; m < 12; m++) {
    const row: string[] = [];
    const key = `${year}-${String(m + 1).padStart(2, "0")}`;
    const length = new Date(Date.UTC(Number(year), m + 1, 0)).getUTCDate();
    cells.push(compact
      ? `<text x="${left + m * (cellWidth + gap) + cellWidth / 2}" y="11" text-anchor="middle" class="calendar-month" font-size="10">${monthName(key)}</text>`
      : `<text x="0" y="${m * (cellHeight + gap) + 12}" class="calendar-month" font-size="11">${monthName(key)}</text>`);
    for (let d = 1; d <= length; d++) {
      const date = `${key}-${String(d).padStart(2, "0")}`;
      const spots = days.get(date);
      const [x, y] = position(m, d);
      if (!spots) {
        row.push(`<rect x="${x}" y="${y}" width="${cellWidth}" height="${cellHeight}" rx="3" class="calendar-empty"/>`);
        continue;
      }
      const [first] = spots;
      const id = `day:${date}`;
      // Hidden amounts are shares of the day.
      const day = sumKnown(spots.map(({ value }) => value));
      const card = tip({ title: dayLabel(date), rows: spots.map(({ place, value, trip }) =>
        [`${place.name}${trip ? " · trip" : ""}`, value === undefined ? "Rate needed" : plain(value, currency, day), trip ? tripColor : colorOf(place)] as const) });
      // Grouped by country, a day's tile is its country's flag; finer groupings colour it by place.
      const flag = level === "country" && hasFlag(first.place.country);
      row.push(`<rect x="${x}" y="${y}" width="${cellWidth}" height="${cellHeight}" rx="3" fill="${flag ? `url(#flag-${first.place.country})` : first.trip ? tripColor : colorOf(first.place)}" data-flow="${id}"
        ${card} role="button" tabindex="0" aria-pressed="${selected === id}" class="${[flag && "calendar-flag", selected === id && "calendar-selected"].filter(Boolean).join(" ")}"/>`);
    }
    // Other months fade.
    cells.push(month && Number(month) !== m + 1 ? `<g opacity="0.35">${row.join("")}</g>` : row.join(""));
  }
  const [width, height] = compact
    ? [left + 12 * (cellWidth + gap) - gap, top + 31 * (cellHeight + gap) - gap]
    : [left + 31 * (cellWidth + gap), 12 * (cellHeight + gap)];
  const countries = [...new Set([...days.values()].flat().map(({ place }) => place.country))];
  return `<svg class="place-calendar${compact ? " calendar-columns" : ""}" viewBox="0 0 ${width} ${height}" role="group" aria-label="Where you paid each day of ${year}"><defs>${level === "country" ? flagPatterns(countries, cellWidth / cellHeight) : ""}</defs>${cells.join("")}</svg>
    ${level === "country" ? `<div class="chart-legend">${countries.map((country) => `<span>${flagIcon(country)}${escape(countryName(country))}</span>`).join("")}</div>` : legend([...home.map((id, index) => ({ name: groupDays.get(id)!.group.name, color: homeColors[index] })),
      { name: "Trips", color: tripColor }, { name: "Elsewhere", color: neutral }])}`;
}

/* Places globe */

const mapSizes = { column: [460, 380], wide: [860, 480], row: [1240, 520], compact: [400, 380] } as const;

// One globe is kept for the whole visit; each render moves its element into the new map card.
let data: { source: MapBubble[]; bubbles: GlobeBubble[]; frame: [number, number][]; all: [number, number][]; selected: string; compact: boolean; hidden: boolean } | undefined;
let globe: ReturnType<typeof createGlobe> | undefined;
let host: HTMLDivElement | undefined;
// Whether the reader asked to see every place; new bubbles go back to the main ones.
let showingAll = false;

/** A bubble's labels; with amounts hidden, its spending is a share of `total`, the spending at every place. */
function bubbleText(bubble: MapBubble, currency: string, total: number): GlobeBubble {
  const { members } = bubble;
  const tooltip: Tip = { title: bubble.name, sub: plural(bubble.payments, "payment"), rows: [[amountsHidden() ? "Share of spending" : "Spent", plain(bubble.value, currency, total)]],
    note: members.length > 1 ? `Includes ${members.slice(0, 4).join(", ")}${members.length > 4 ? ` and ${members.length - 4} more` : ""}` : undefined };
  return { ...bubble, tooltip, amount: compactMoney(bubble.value, currency, total) };
}

const allLabel = (further: number) => showingAll ? "Show main places" : `Show all places <small>+${further} further away</small>`;

/** The map card: a slot the globe moves into after each render. The same `bubbles` array keeps the globe as it is. */
export function placesMap(places: PlaceTotal[], bubbles: MapBubble[], size: keyof typeof mapSizes, currency: string, selected: string) {
  if (!places.length) return empty("No purchases with a known place in this period.");
  const [width, height] = mapSizes[size];
  const compact = size === "compact";
  if (data?.source !== bubbles || data.compact !== compact || data.hidden !== amountsHidden()) {
    showingAll = false;
    const total = places.reduce((sum, { value }) => sum + value, 0);
    data = { source: bubbles, bubbles: bubbles.map((bubble) => bubbleText(bubble, currency, total)), frame: mainPlaces(places).map(({ place }) => [place.lon, place.lat]),
      all: places.map(({ place }) => [place.lon, place.lat]), selected, compact, hidden: amountsHidden() };
  }
  data.selected = selected;
  // The starting view leaves out cheap far-away places such as a stopover.
  const further = data.all.length - data.frame.length;
  return `<div class="places-map" data-map-slot style="aspect-ratio:${width} / ${height}">
    <div class="map-controls">
      <button type="button" class="icon-button" data-map-action="in" aria-label="Zoom in">${icon('<path d="M12 5v14M5 12h14"/>')}</button>
      <button type="button" class="icon-button" data-map-action="out" aria-label="Zoom out">${icon('<path d="M5 12h14"/>')}</button>
      <button type="button" class="icon-button" data-map-action="reset" aria-label="Show the main places">${icon('<path d="M3 3v5h5"/><path d="M3 8a9 9 0 1 1-1 6"/>')}</button>
    </div>
    ${further ? `<button type="button" class="map-all" data-map-action="all">${allLabel(further)}</button>` : ""}
  </div>
  ${legend([{ name: "Everyday", color: "var(--map-home)" }, { name: "Trips", color: "var(--map-trip)" }])}`;
}

let loading = false, theme = false, busy = false;
let pendingMap: IntersectionObserver | undefined;

export function mountMap(root: ParentNode, dark: boolean, disabled: boolean) {
  pendingMap?.disconnect();
  const slot = root.querySelector<HTMLElement>("[data-map-slot]");
  if (!slot || !data) return host?.remove();
  theme = dark;
  busy = disabled;
  host ??= Object.assign(document.createElement("div"), { className: "globe-host" });
  slot.prepend(host);
  if (globe) return globe.show(data, theme, busy);
  if (loading) return;
  // The default dashboard puts the map several screens down, especially on phones.
  pendingMap = new IntersectionObserver(([entry], observer) => {
    if (!entry.isIntersecting || !slot.isConnected) return;
    observer.disconnect();
    loadGlobe();
  }, { rootMargin: "600px 0px" });
  pendingMap.observe(slot);
}

function loadGlobe() {
  loading = true;
  host!.textContent = "Loading map…";
  host!.classList.add("widget-empty");
  void import("./globe").then(async (module) => {
    const options = await module.mapData();
    if (!host?.isConnected || !data) return;
    host.replaceChildren();
    host.classList.remove("widget-empty");
    globe = module.createGlobe(host, { dark: theme, ...options });
    globe.show(data, theme, busy);
  }).catch(() => {
    // The next render tries again.
    host!.textContent = "Couldn’t load the Places globe.";
    host!.classList.add("widget-empty");
  }).finally(() => { loading = false; });
}

/** The zoom buttons over the globe. */
export function attachMap(root: HTMLElement) {
  root.addEventListener("click", (event) => {
    const button = (event.target as Element).closest<HTMLElement>("[data-map-action]");
    const action = button?.dataset.mapAction;
    if (!action || !globe || !data) return;
    if (action === "in" || action === "out") return globe.zoom(action === "in");
    showingAll = action === "all" && !showingAll;
    globe.frame(showingAll ? data.all : data.frame);
    const toggle = root.querySelector<HTMLElement>("[data-map-action=all]");
    if (toggle) toggle.innerHTML = allLabel(data.all.length - data.frame.length);
  });
}
