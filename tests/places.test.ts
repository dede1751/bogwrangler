import assert from "node:assert/strict";
import { test } from "node:test";
import { findPlace, placeInText } from "../src/core/gazetteer";
import { saveBusiness } from "../src/core/people";
import { groupTotals, levelAt, mainPlaces, mapBubbles, mapZoomLevels, paymentPlaces, placeDays, placeGroups, placeTotals, type PlaceLevel, type PlaceTotal } from "../src/core/places";
import { allTransactions } from "../src/core/ledger";
import { reportingPeriod } from "../src/core/period";
import { placeCalendar } from "../src/ui/places";
import { rootShare } from "../src/ui/html";
import { flagIcon } from "../src/ui/flags";
import { ledger, movement, statement, town, withPlaces, labels } from "./fixtures";
import { savePlace } from "../src/core/organize";
import { derived } from "../src/core/memo";

test("statement spellings and towns inside merchant names resolve to known places", () => {
  const data = withPlaces(ledger([]));
  assert.equal(findPlace(data, "Zuerich")?.name, "Zurich");
  assert.equal(findPlace(data, "DESENZANO DEL G")?.name, "Desenzano del Garda");
  assert.equal(findPlace(data, "Nowhere M."), undefined);
  assert.equal(placeInText(data, "MARKET CASTIGLIONE")?.name, "Castiglione delle Stiviere");
  // Street names are not towns.
  assert.equal(placeInText(data, "MARKET DEMO VIA CREMONA 12"), undefined);
  assert.equal(placeInText(data, "BAR DEMO VIA ROMA 12/ VIADANA")?.name, "Viadana");
});

test("ledger-defined towns match in merchant text after place settings change", () => {
  const data = ledger([]);
  const text = "Market Los Llanos de Aridane";
  const locate = () => derived(data, "merchant town", () => placeInText(data, text));
  assert.equal(locate(), undefined);
  let [updated] = savePlace(data, { name: "Los Llanos de Aridane", country: "ES", lat: 28.66, lon: -17.92, aliases: [] });
  [updated] = savePlace(updated, { name: "Αθήνα", country: "GR", lat: 37.98, lon: 23.73, aliases: [] });
  data.places = updated.places;
  assert.equal(locate()?.name, "Los Llanos de Aridane");
  assert.equal(placeInText(data, "Cafe ΑΘΗΝΑ")?.name, "Αθήνα");
});

function payments() {
  const card = (id: string, to: string, minor: number, date = "2026-01-05") =>
    ({ ...movement(id, "revolut", minor, "CHF", "payment"), bookedOn: date, description: id, counterparty: to, town: to.split(", ")[1] });
  const rows = [
    card("market", "Corner Market 7, Zurich", -3000),
    card("market-again", "Corner Market 7", -2000, "2026-01-12"),
    card("unknown", "Unknown venue", -900, "2026-01-12"),
    card("snacks", "Snack Machines Ltd, Langnau", -250),
    card("games", "Game Store Online, Toledo", -5000),
    card("ferry", "Ferry Co", -9000, "2026-01-20"),
    card("lunch", "Caffe Pavia Centro", -1500, "2026-01-21"),
    { ...movement("rent", "revolut", -100000, "CHF", "payment"), description: "Rent" },
  ];
  const data = withPlaces(ledger([statement("revolut", rows, { source: "revolut" })]));
  data.trips = { "trip:a1": "Puglia 01/26" };
  data.annotations = labels({
    ferry: { category: "expense:transport", cadence: "once", tripId: "trip:a1" },
    rent: { category: "expense:rent", cadence: "once" },
  });
  // An online shop is marked as having no place.
  return saveBusiness(data, "Game Store", [], undefined, "remote")[0];
}

test("payments get a place from the statement, the merchant, their trip, or other payments that day", () => {
  const data = payments();
  const entries = allTransactions(data);
  const located = paymentPlaces(data, entries, new Set());
  const where = (id: string) => located.get(id) && `${located.get(id)!.place.name} (${located.get(id)!.source})`;
  assert.equal(where("market"), "Zurich (statement)");
  assert.equal(where("market-again"), "Zurich (merchant)");
  assert.equal(where("unknown"), undefined);
  // A vending company's head office is ignored in favour of the day's other payments.
  assert.equal(where("snacks"), "Zurich (day)");
  assert.equal(where("ferry"), "Puglia (trip)");
  assert.equal(where("lunch"), "Pavia (description)");
  assert.equal(where("games"), undefined);
  assert.equal(where("rent"), undefined);

  const totals = placeTotals(data, entries, located, "CHF", () => true);
  assert.deepEqual(totals.places.map(({ name, value, trip }) => [name, value, trip]), [["Puglia", 9000, 9000], ["Zurich", 5250, 0], ["Pavia", 1500, 0]]);
  const days = placeDays(data, entries, located, reportingPeriod("2026"), "CHF");
  assert.deepEqual(days.get("2026-01-05")?.map(({ place, value }) => [place.name, value]), [["Zurich", 3250]]);
  assert.equal(days.has("2026-01-20"), false);
});

test("direct purchases and business place settings resolve multi-stop travel without guessing branches or treating bookings as presence", () => {
  const card = (id: string, city: string, day: string, amount = -1000, merchant = id) => ({
    ...movement(id, "bank", amount, "CHF", "payment"), bookedOn: `2026-01-${day}`,
    description: merchant, town: city || undefined,
  });
  const rows = [card("cafe", "New York", "10"), card("diner", "New York", "10"), card("shop", "Parma", "10", -100000),
    card("museum", "New York", "11"), card("transit", "", "11"), card("hotel", "", "12"), card("booking", "Frankfurt", "09", -50000, "Example Air"),
    card("food-a", "Zurich", "01", -1000, "Burger King"), card("food-b", "Bern", "02", -1000, "Burger King"),
    card("food-c", "", "13", -1000, "Burger King"), card("toll", "Parma", "14", -1000, "Toll Road Co"),
    card("pharmacy", "", "14"), card("friend", "New York", "15"),
    card("vending", "Langnau", "11", -200, "Snack Machines"), card("metro-a", "New York", "11", -300, "Subway Co*city Pass"), card("metro-b", "", "16", -300, "Subway Co")];
  const data = withPlaces(ledger([statement("january", rows, { source: "revolut" })]));
  const entries = allTransactions(data);
  const [tripId, personId] = ["trip:a", "person:a"];
  data.trips = { [tripId]: "Chicago 01/26" };
  data.annotations = labels(Object.fromEntries(["cafe", "diner", "transit", "hotel", "booking"].map(id =>
    [id, { category: "", cadence: "once" as const, tripId }])));
  // Place settings are the user's: a remote booking, a toll passed on the way, a vending company's head office,
  // and one transit business whose statement names differ.
  data.connections = { people: { [personId]: { name: "Example Person", aliases: [] } }, transactions: { friend: { personId } }, businesses: {
    "business:1": { name: "Example Air", aliases: [], location: "remote" }, "business:2": { name: "Toll Road Co", aliases: [], location: "transit" },
    "business:3": { name: "Snack Machines", aliases: [], location: "office" }, "business:4": { name: "Subway Co", aliases: [] } } };
  const located = paymentPlaces(data, entries, new Set());
  for (const id of ["hotel", "booking", "food-c", "pharmacy", "friend"]) assert.equal(located.has(id), false, id);
  assert.equal(located.get("transit")?.place.name, "New York");
  assert.equal(located.get("transit")?.source, "day");
  assert.equal(located.get("toll")?.place.name, "Parma");
  assert.equal(located.get("vending")?.place.name, "New York");
  assert.equal(located.get("metro-b")?.place.name, "New York");
  assert.equal(located.get("metro-b")?.source, "merchant");
  const days = placeDays(data, entries, located, reportingPeriod("2026"), "CHF");
  assert.equal(days.get("2026-01-10")?.[0].place.name, "New York");
  assert.equal(days.has("2026-01-09"), false);
  assert.equal(days.has("2026-01-14"), false);
  const towns = placeGroups([town("Kreuzlingen"), town("Konstanz")], "area");
  assert.notEqual(towns.get(town("Kreuzlingen").id)?.id, towns.get(town("Konstanz").id)?.id);
});

const total = (name: string, value: number, trip = 0): PlaceTotal =>
  ({ id: `place:${town(name).id}`, name, place: town(name), value, trip, transactionIds: ["x"], categories: new Map() });

test("the map groups places by country, region, area, and town, and frames most of the spending", () => {
  const spending = [total("Zurich", 400000), total("Mantova", 150000), total("Suzzara", 40000), total("Milano", 60000), total("New York", 9000, 9000), total("Frankfurt", 3000, 3000)];
  const bubbles = mapBubbles(mapZoomLevels.map(([level]) => [level, groupTotals(spending, level)]));
  const at = (level: string) => bubbles.filter((bubble) => bubble.level === level);
  assert.equal(new Set(bubbles.map(({ id }) => id)).size, bubbles.length);
  // Zoomed out, New York is a United States bubble rather than a town beside Italian ones.
  assert.deepEqual(at("country").map(({ name, trip }) => [name, trip]), [["Switzerland", false], ["Italy", false], ["United States", true], ["Germany", true]]);
  assert.deepEqual(at("area").find(({ name }) => name === "Mantova area")?.members, ["Mantova", "Suzzara"]);
  assert.equal(at("town").length, spending.length);
  assert.ok(bubbles.every(({ share }) => share > 0 && share <= 1));
  // A group sits at the spending-weighted middle of its towns; a single town sits on itself.
  const italy = at("country").find(({ name }) => name === "Italy")!;
  const mantova = town("Mantova"), milano = town("Milano");
  assert.ok(italy.lat < Math.max(mantova.lat, milano.lat) && italy.lat > Math.min(mantova.lat, milano.lat));
  assert.ok(Math.abs(italy.lat - mantova.lat) < Math.abs(italy.lat - milano.lat));
  const usa = at("country").find(({ name }) => name === "United States")!;
  assert.deepEqual([usa.lat, usa.lon].map((value) => value.toFixed(4)), [town("New York").lat, town("New York").lon].map((value) => value.toFixed(4)));
  assert.deepEqual(mainPlaces(spending).map(({ name }) => name).sort(), ["Mantova", "Milano", "Suzzara", "Zurich"]);
  assert.deepEqual([levelAt(0), levelAt(4), levelAt(6.5), levelAt(8.9), levelAt(9), levelAt(14)], ["country", "region", "area", "area", "town", "town"]);
});

test("areas stay the same whichever town led the period", () => {
  const groups = placeGroups([town("Mantova"), town("Suzzara")], "area");
  const area = (spending: PlaceTotal[]) => groupTotals(spending, "area", groups).map(({ id, members }) => [id, members]);
  // Grouped by the period alone, its bigger town anchors the area; with groups made from the whole ledger, the anchor stays put.
  const [mantova, suzzara] = [`place:area:${town("Mantova").id}`, `place:area:${town("Suzzara").id}`];
  assert.deepEqual(area([total("Suzzara", 500), total("Mantova", 100)]), [[mantova, ["Suzzara", "Mantova"]]]);
  assert.deepEqual(area([total("Mantova", 500), total("Suzzara", 100)]), [[mantova, ["Mantova", "Suzzara"]]]);
  assert.equal(groupTotals([total("Suzzara", 500), total("Mantova", 100)], "area")[0].id, suzzara);
});

const calendar = (days: Parameters<typeof placeCalendar>[0], level: PlaceLevel) =>
  placeCalendar(days, "2026", "", "CHF", "", level, false, placeGroups([...days.values()].flat().map(({ place }) => place), level));

test("a payment labelled Holidays is a trip, an unlabelled one reports as Other, and trip names find their town", () => {
  const data = payments();
  data.annotations!.transactions.lunch = { category: "expense:holidays", cadence: "once" };
  const entries = allTransactions(data);
  const located = paymentPlaces(data, entries, new Set());
  assert.equal(located.get("lunch")?.trip, true);
  const zurich = placeTotals(data, entries, located, "CHF", () => true).places.find(({ name }) => name === "Zurich")!;
  assert.deepEqual([...zurich.categories.keys()], ["expense:other"]);
  for (const name of ["Viaggio a Milano 03/24", "Weekend in Sevilla"]) {
    data.trips = { "trip:a1": name };
    assert.equal(paymentPlaces(data, entries, new Set()).get("ferry")?.place.name, name.includes("Sevilla") ? "Sevilla" : "Milano");
  }
});

test("the calendar colours nearby towns as one area and marks trip days", () => {
  const mantova = town("Mantova"), suzzara = town("Suzzara"), sevilla = town("Sevilla");
  const days = new Map([
    ["2026-01-02", [{ place: mantova, value: 100, trip: false }]],
    ["2026-01-03", [{ place: suzzara, value: 100, trip: false }]],
    ["2026-07-10", [{ place: sevilla, value: 100, trip: true }]],
  ]);
  const html = calendar(days, "area");
  assert.match(html, /Mantova area/);
  assert.equal((html.match(/data-flow="day:/g) ?? []).length, 3);
  // Below country level a tile is only coloured: a trip day takes the trip colour, with no flag.
  assert.match(html, /fill="var\(--map-trip\)" data-flow="day:2026-07-10"/);
  assert.doesNotMatch(html, /url\(#flag-/);
});

test("place totals group into areas, regions, and countries", () => {
  const spending = [total("Zurich", 400), total("Mantova", 150), total("Suzzara", 40), total("Milano", 60), total("Kreuzlingen", 30), total("Sevilla", 90, 90)];
  const names = (level: Parameters<typeof groupTotals>[1]) => groupTotals(spending, level).map(({ name, value }) => `${name} ${value}`);
  assert.deepEqual(names("area"), ["Zurich 400", "Mantova area 190", "Sevilla 90", "Milano 60", "Kreuzlingen 30"]);
  assert.deepEqual(names("region"), ["Canton of Zurich 400", "Lombardy 250", "Andalusia 90", "Canton of Thurgau 30"]);
  assert.deepEqual(names("country"), ["Switzerland 430", "Italy 250", "Spain 90"]);
  assert.equal(groupTotals(spending, "country")[1].transactionIds.length, 3);
  assert.equal(groupTotals(spending, "country")[2].trip, 90);
  assert.equal(groupTotals(spending, "town"), spending);
  const days = new Map([["2026-01-02", [{ place: town("Mantova"), value: 100, trip: false }]], ["2026-01-03", [{ place: town("Zurich"), value: 100, trip: false }]]]);
  assert.match(calendar(days, "country"), /Italy.*Switzerland|Switzerland.*Italy/s);
});

test("the calendar shows a flag per day by country, and people's bars use a square-root scale", () => {
  assert.match(flagIcon("CH"), /<svg class="flag-icon"/);
  assert.equal(flagIcon("XX"), "");
  assert.equal(rootShare(0, 100000), 0);
  assert.equal(rootShare(100000, 100000), 1);
  // A hundredth of the largest amount still gets a bar that can be seen.
  assert.equal(rootShare(1000, 100000), 0.1);
  const days = new Map([["2026-01-02", [{ place: town("Mantova"), value: 100, trip: false }]], ["2026-07-10", [{ place: town("Sevilla"), value: 100, trip: true }]]]);
  const html = calendar(days, "country");
  // Each day's tile is filled with a drawn flag pattern, and the legend shows the same flags.
  assert.match(html, /<pattern id="flag-IT"/);
  assert.match(html, /fill="url\(#flag-IT\)" data-flow="day:2026-01-02"/);
  assert.match(html, /<span><svg class="flag-icon"[^]*?<\/svg>Spain<\/span>/);
  // Flags are drawn at the tile's own shape: square on desktop, wider than tall on phones, never stretched.
  assert.match(html, /<pattern id="flag-IT"[^>]*>\s*<svg[^>]*viewBox="0 0 16 16"/);
  const phone = placeCalendar(days, "2026", "", "CHF", "", "country", true, placeGroups([...days.values()].flat().map(({ place }) => place), "country"));
  assert.match(phone, /<pattern id="flag-IT"[^>]*>\s*<svg[^>]*viewBox="0 0 23.47 16"/);
});
