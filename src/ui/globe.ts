// Loaded on demand: the only module that pulls in MapLibre, its worker, and the tile reader.
import { addProtocol, LngLat, LngLatBounds, Map as MapLibre, Marker, setWorkerUrl, type GeoJSONSource, type LayerSpecification, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { Protocol } from "pmtiles";
import { layers, namedFlavor } from "@protomaps/basemaps";
import type { FeatureCollection, MultiPolygon, Polygon } from "geojson";
import { levelAt, type MapBubble, type PlaceLevel } from "../core/places";
import type { Tip } from "./html";

setWorkerUrl(workerUrl);
// Tiles are read from single files on this server with range requests, so no map server sees which areas are viewed.
addProtocol("pmtiles", new Protocol().tile);

export interface GlobeBubble extends MapBubble { tooltip: Tip; amount: string }
type Countries = FeatureCollection<Polygon | MultiPolygon>;

/** Whether `npm run fetch-maps` downloaded the map; without it the globe draws the bundled country outlines. */
let prepared: Promise<{ tiles: boolean; countries?: Countries }> | undefined;
export const mapData = () => prepared ??= fetch("/maps/basemap.pmtiles", { method: "HEAD" }).then((response) => response.ok && !response.redirected, () => false)
  .then(async (tiles) => ({ tiles, countries: tiles ? undefined : await countryOutlines() }))
  .catch((error) => { prepared = undefined; throw error; });

async function countryOutlines(): Promise<Countries> {
  const [data, topojson] = await Promise.all([import("world-atlas/countries-50m.json"), import("topojson-client")]);
  const topology = (data as { default?: unknown }).default ?? data;
  const world = topojson.feature(topology as never, (topology as { objects: { countries: never } }).objects.countries) as unknown as Countries;
  // Outlines that cross the 180th meridian continue past it instead of jumping back, which the globe would draw as a band.
  // Antarctica circles the pole and holds no spending, so it is left out.
  const unwrap = (ring: number[][]) => {
    let offset = 0;
    return ring.map(([lon, lat], index) => {
      const jump = index ? lon - ring[index - 1][0] : 0;
      offset -= jump > 180 ? 360 : jump < -180 ? -360 : 0;
      return [lon + offset, lat];
    });
  };
  world.features = world.features.filter(({ id, geometry }) => id !== "010" && geometry).map((feature) => ({ ...feature, geometry: feature.geometry.type === "Polygon"
    ? { ...feature.geometry, coordinates: feature.geometry.coordinates.map(unwrap) }
    : { ...feature.geometry, coordinates: feature.geometry.coordinates.map((polygon) => polygon.map(unwrap)) } }));
  return world;
}

// Physical layers only: land, landcover, water and borders, with country, region and sea names. No roads or buildings.
const physical = new Set(["earth", "landcover", "water", "water_stream", "water_river", "boundaries_country", "boundaries",
  "water_label_ocean", "water_label_lakes", "earth_label_islands", "places_country", "places_region"]);

/**
 * The bubbles and their labels are drawn over the map, so its own names don't know to avoid them. An invisible copy of
 * the labels in the last layer, which is placed first, keeps the names clear of them. A letter O as large as the
 * bubble stands in for it.
 */
const reservedLabels = { id: "reserved", type: "symbol", source: "reserved", paint: { "text-opacity": 0 }, layout: {
  "text-field": ["get", "text"], "text-font": ["Noto Sans Medium"], "text-size": ["get", "size"], "text-line-height": 1.15, "text-allow-overlap": true, "text-padding": 4,
} } as const satisfies LayerSpecification;
const labelPoints = (labels: { text: string; size: number; at: [number, number] }[]): FeatureCollection =>
  ({ type: "FeatureCollection", features: labels.map(({ text, size, at }) => ({ type: "Feature", properties: { text, size }, geometry: { type: "Point", coordinates: at } })) });

function buildStyle(dark: boolean, tiles: boolean, countries?: Countries): StyleSpecification {
  const css = getComputedStyle(document.documentElement);
  const [water, land, border, text, forest, grass, bare, ice, town] = ["water", "land", "border", "text", "forest", "grass", "bare", "ice", "town"]
    .map((name) => css.getPropertyValue(`--map-${name}`).trim());
  const style: LayerSpecification[] = [{ id: "background", type: "background", paint: { "background-color": water } }];
  if (!tiles) return {
    version: 8, projection: { type: "globe" }, sources: { countries: { type: "geojson", data: countries! } },
    layers: [...style, { id: "land", type: "fill", source: "countries", paint: { "fill-color": land } },
      { id: "borders", type: "line", source: "countries", paint: { "line-color": border, "line-width": 0.7 } }],
  };
  const flavor = { ...namedFlavor(dark ? "dark" : "light"), background: water, earth: land, water, boundaries: border, country_label: text, state_label: text, state_label_halo: land, ocean_label: text,
    ...!dark && { subplace_label: text, subplace_label_halo: land },
    landcover: { forest, grassland: grass, scrub: grass, farmland: land, barren: bare, glacier: ice, urban_area: town } };
  const byZoom = (...stops: number[]) => ["interpolate", ["linear"], ["zoom"], ...stops];
  const paint: Record<string, object> = {
    landcover: { "fill-opacity": byZoom(8, 1, 11, 0.3) }, // too coarse up close
    boundaries_country: { "line-width": byZoom(2, 0.8, 5, 1.8, 9, 2.8), "line-dasharray": [1, 0] },
    boundaries: { "line-width": byZoom(4, 0.5, 6, 1, 9, 1.4) },
    // Lighter than the bubbles' own labels, which read first, with an outline that keeps borders off the letters.
    places_country: { "text-opacity": 0.85, "text-halo-width": 1.5 },
    places_region: { "text-opacity": 0.85, "text-halo-width": 1.5 },
  };
  style.push(...layers("world", flavor, { lang: "en" }).filter(({ id }) => physical.has(id))
    .map((layer) => ({ ...layer, paint: { ...layer.paint, ...layer.type === "symbol" && { "text-opacity": dark ? 0.5 : 0.92 }, ...paint[layer.id] } }) as LayerSpecification));
  return {
    version: 8, projection: { type: "globe" }, glyphs: "/maps/assets/fonts/{fontstack}/{range}.pbf",
    sky: { "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 5, 0.4, 7, 0] },
    sources: {
      world: { type: "vector", url: "pmtiles:///maps/basemap.pmtiles", attribution: '<a href="https://protomaps.com">Protomaps</a> © <a href="https://openstreetmap.org/copyright">OpenStreetMap</a>' },
      reserved: { type: "geojson", data: labelPoints([]) },
    },
    layers: [...style, reservedLabels],
  };
}

interface Pin { bubble: GlobeBubble; marker: Marker; element: HTMLButtonElement; label: HTMLElement; r: number; width: number; height: number }

export function createGlobe(container: HTMLElement, options: { dark: boolean; tiles: boolean; countries?: Countries }) {
  const map = new MapLibre({
    // Places go no finer than towns, so zooming stops a little past the town level, and out at the whole globe.
    container, style: buildStyle(options.dark, options.tiles, options.countries), center: [10, 46], zoom: 3, minZoom: 1, maxZoom: 11,
    // The wheel over the map zooms it; on a phone one finger pans the globe and two zoom.
    dragRotate: false, pitchWithRotate: false, touchPitch: false, attributionControl: { compact: true },
  });
  map.touchZoomRotate.disableRotation();
  // A trackpad pinch arrives as small wheel steps with Ctrl set, so it zooms faster than a two-finger scroll.
  container.addEventListener("wheel", ({ ctrlKey }) => map.scrollZoom.setZoomRate(ctrlKey ? 1 / 35 : 1 / 100), { capture: true, passive: true });
  map.keyboard.disableRotation();
  let radius = 34;
  let dark = options.dark, shown: GlobeBubble[] | undefined, level: PlaceLevel | undefined, frame = 0;
  let pins: Pin[] = [];
  let labels: Parameters<typeof labelPoints>[0] = [], reserved = "";

  /** Shows the current level's bubbles on the facing side of the globe, and the labels that fit, largest first. */
  function layout() {
    frame = 0;
    // The globe outlives its card: a frame can still arrive after leaving the dashboard.
    const card = container.parentElement;
    if (!card) return;
    const current = levelAt(map.getZoom());
    if (current !== level) for (const pin of pins) pin.bubble.level === current ? pin.marker.addTo(map) : pin.marker.remove();
    level = current;
    const box = container.getBoundingClientRect();
    // Labels keep clear of the buttons over the map, of each other, and of other bubbles, which would draw over the text.
    const taken = [...card.querySelectorAll<HTMLElement>(".map-controls, .map-all:not([hidden]), .maplibregl-ctrl-attrib")]
      .map((element) => element.getBoundingClientRect()).map(({ left, top, right, bottom }) => [left - box.left, top - box.top, right - box.left, bottom - box.top]);
    const centre = map.getCenter();
    const shown = pins.filter(({ bubble }) => bubble.level === current).map((pin) => ({ ...pin, ...map.project([pin.bubble.lon, pin.bubble.lat]) }))
      // A bubble more than a quarter turn from the centre is behind the globe, where it must not be seen or clicked.
      .filter((pin) => !(pin.element.hidden = centre.distanceTo(new LngLat(pin.bubble.lon, pin.bubble.lat)) > 6371e3 * Math.PI / 2 * 0.98));
    const hits = (a: readonly number[], b: readonly number[]) => a[0] < b[2] - 1 && a[2] > b[0] + 1 && a[1] < b[3] - 1 && a[3] > b[1] + 1;
    labels = shown.map(({ bubble, r }) => ({ text: "O", size: 2 * r, at: [bubble.lon, bubble.lat] }));
    const inside = ([left, top, right, bottom]: readonly number[]) => left >= 2 && top >= 2 && right <= box.width - 2 && bottom <= box.height - 2;
    for (const [index, { bubble, label, x, y, r, width, height }] of shown.entries()) {
      // Right of the bubble first, then left, above, and below.
      const sides = ([["right", 1, 0], ["left", -1, 0], ["top", 0, -1], ["bottom", 0, 1]] as const).map(([side, dx, dy]) => {
        const [cx, cy] = [x + dx * (r + 4 + width / 2), y + dy * (r + 2 + height / 2)];
        return [side, [cx - width / 2, cy - height / 2, cx + width / 2, cy + height / 2]] as const;
      });
      const free = (labelBox: readonly number[]) => inside(labelBox) && !taken.some((other) => hits(labelBox, other)) &&
        !shown.some((other) => other.bubble !== bubble && hits(labelBox, [other.x - other.r, other.y - other.r, other.x + other.r, other.y + other.r]));
      // The largest place is always named, even where every side touches another bubble.
      const side = !inside([x, y, x, y]) ? undefined : sides.find(([, labelBox]) => free(labelBox)) ?? (index ? undefined : sides.find(([, labelBox]) => inside(labelBox)));
      label.hidden = !side;
      if (!side) continue;
      label.dataset.side = side[0];
      const [left, top, right, bottom] = side[1];
      taken.push([left - 6, top - 2, right + 6, bottom + 2]);
      labels.push({ text: `${bubble.name}\n${bubble.amount}`, size: 12, at: map.unproject([(left + right) / 2, (top + bottom) / 2]).toArray() });
    }
  }
  map.on("move", () => { frame ||= requestAnimationFrame(layout); });
  // Placing the map's names again takes a trip to its worker, so it waits until the map rests.
  map.on("idle", () => {
    const next = JSON.stringify(labels);
    if (next === reserved) return;
    map.getSource<GeoJSONSource>("reserved")?.setData(labelPoints(labels));
    reserved = next;
  });
  // A drag that ends over a bubble is not a click on it.
  let pressed = [0, 0];
  container.addEventListener("pointerdown", ({ clientX, clientY }) => { pressed = [clientX, clientY]; }, true);
  container.addEventListener("click", (event) => {
    if (event.detail && Math.hypot(event.clientX - pressed[0], event.clientY - pressed[1]) > 4) event.stopPropagation();
  }, true);

  function frameOn(points: [number, number][]) {
    if (!points.length) return;
    const room = Math.min(radius + 24, container.clientWidth / 6);
    // A camera from the bounds rather than fitBounds, whose padding would stay on the map and push the whole globe
    // off centre once zoomed out.
    const camera = map.cameraForBounds(points.reduce((bounds, point) => bounds.extend(point), new LngLatBounds(points[0], points[0])),
      { padding: { top: room, bottom: room, left: room + 30, right: room + 70 }, maxZoom: 8 });
    if (camera) map.jumpTo({ center: camera.center, zoom: camera.zoom });
  }

  /** One bubble as a button over the globe, so the app's clicks, tooltips, and keyboard focus work as for any other button. */
  function pin(bubble: GlobeBubble): Pin {
    const element = Object.assign(document.createElement("button"), { type: "button", className: `globe-bubble${bubble.trip ? " globe-trip" : ""}` });
    Object.assign(element.dataset, { flow: bubble.id, tooltip: JSON.stringify(bubble.tooltip) });
    element.setAttribute("aria-label", `${bubble.name}, ${bubble.amount}`);
    const r = Math.max(6, bubble.share * radius);
    element.style.setProperty("--size", `${Math.round(2 * r)}px`);
    const label = Object.assign(document.createElement("span"), { className: "globe-label" });
    label.append(bubble.name, Object.assign(document.createElement("small"), { textContent: bubble.amount }));
    element.append(label);
    // Labels are measured once here, while shown, so placing them later never reads a hidden label's size.
    container.append(element);
    const { offsetWidth: width, offsetHeight: height } = label;
    element.remove();
    return { bubble, marker: new Marker({ element }).setLngLat([bubble.lon, bubble.lat]), element, label, r, width, height };
  }

  return {
    show(data: { bubbles: GlobeBubble[]; frame: [number, number][]; selected: string; compact: boolean }, nextDark: boolean, busy: boolean) {
      if (nextDark !== dark) {
        map.setStyle(buildStyle(dark = nextDark, options.tiles, options.countries));
        reserved = "";
      }
      map.resize();
      if (data.bubbles !== shown) {
        radius = data.compact ? 26 : 34;
        for (const { marker } of pins) marker.remove();
        // Larger bubbles first, so smaller ones draw on top and stay clickable.
        pins = [...data.bubbles].sort((a, b) => b.value - a.value).map(pin);
        shown = data.bubbles;
        level = undefined;
        frameOn(data.frame);
        layout();
      }
      for (const { bubble, element } of pins) {
        element.classList.toggle("globe-selected", bubble.id === data.selected);
        element.setAttribute("aria-pressed", String(bubble.id === data.selected));
        element.disabled = busy;
      }
    },
    frame: frameOn,
    zoom: (closer: boolean) => closer ? map.zoomIn() : map.zoomOut(),
  };
}
