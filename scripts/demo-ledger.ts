// Writes the invented ledger of `npm run preview -- --demo`: node --import tsx scripts/demo-ledger.ts <file>
//
// Every name and amount is made up. The dates are fixed, so that two screenshots show the same payments.
import { dashboardLayout, widgetTitles, type DashboardProfile, type DashboardWidget } from "../src/core/dashboard";
import { shift } from "../src/core/dates";
import { hash } from "../src/core/identity";
import { transactionById } from "../src/core/ledger";
import { linkPayments, linkTrip } from "../src/core/links";
import { emptyLedger, type Cadence, type Ledger, type PlaceDefinition } from "../src/core/model";
import { ensureTrip, labelPayment, savePayeeDefaults, savePlace } from "../src/core/organize";
import { ensurePerson, saveBusiness } from "../src/core/people";
import { documentBlob, identify, merge, type Format, type Parsed, type RawAccount } from "../src/core/sources";
import { document, rawAccount } from "../src/sources/common";
import { ledgerFields, openSqlite } from "./ledger-store";

const from = "2026-01-01", to = "2026-12-31";
const ubs = rawAccount("ubs", "current", "CHF", "current", ["CH0000000000000000001"]);
const revolut = rawAccount("revolut", "current", "CHF", "current", ["LT000000000000000002"]);

const places: PlaceDefinition[] = [
  { name: "Bern", country: "CH", region: "Canton of Bern", lat: 46.948, lon: 7.4474, aliases: [] },
  { name: "Thun", country: "CH", region: "Canton of Bern", lat: 46.758, lon: 7.628, aliases: [] },
  { name: "Basel", country: "CH", region: "Basel-Stadt", lat: 47.5596, lon: 7.5886, aliases: [] },
  { name: "Lugano", country: "CH", region: "Ticino", lat: 46.0037, lon: 8.9511, aliases: [] },
  { name: "Lisbon", country: "PT", region: "Lisbon", lat: 38.7223, lon: -9.1393, aliases: ["lisboa"] },
  { name: "Sintra", country: "PT", region: "Lisbon", lat: 38.8029, lon: -9.3817, aliases: [] },
  { name: "Copenhagen", country: "DK", region: "Capital Region", lat: 55.6761, lon: 12.5683, aliases: ["kobenhavn"] },
];

/** Shops of everyday life: visits a month, and the range of their prices in minor units. */
const shops: [name: string, category: string, town: string, visits: number, low: number, high: number][] = [
  ["Alder Market", "groceries", "Bern", 7, 1800, 9400],
  ["Linden Bakery", "eating-out", "Bern", 5, 480, 1650],
  ["Harbour Noodles", "eating-out", "Thun", 1, 1900, 4200],
  ["Tram Tickets", "transport", "Bern", 4, 260, 920],
  ["Paper Fox Books", "shopping", "Basel", 1, 1500, 6800],
  ["Riverside Pool", "sports", "Bern", 2, 800, 1400],
  ["Night Owl Bar", "parties", "Bern", 2, 900, 3800],
  ["Green Leaf Pharmacy", "medical", "Bern", 1, 700, 4100],
];
/** Bills: the day of the month they are paid, and the month if they are yearly. */
const bills: { name: string; category: string; amount: number; day: number; month?: number; account: RawAccount }[] = [
  { name: "Aare Homes", category: "rent", amount: 165000, day: 2, account: ubs },
  { name: "Murmel Health", category: "insurance", amount: 32550, day: 5, account: ubs },
  { name: "Tin Can Mobile", category: "phone", amount: 2900, day: 12, account: ubs },
  { name: "Reel Stream", category: "subscriptions", amount: 1490, day: 8, account: revolut },
  { name: "Murmel Household", category: "insurance", amount: 31200, day: 16, month: 2, account: ubs },
  { name: "Alpine Rail Pass", category: "transport", amount: 19000, day: 3, month: 3, account: ubs },
];
const people = ["Lena Vogt", "Marco Riva"];

/** Trips, with prices in the currency paid there and its rate to CHF. A trip without a name is an unnamed holiday. */
const trips: { name: string; currency: string; rate: number; payments: [date: string, shop: string, category: string, town: string, amount: number][] }[] = [
  { name: "Lisbon", currency: "EUR", rate: 0.94, payments: [
    ["2026-02-20", "Blue Wing Air", "transport", "", 21840], ["2026-04-09", "Casa Mirador", "holidays", "Lisbon", 41200],
    ["2026-04-09", "Tasca Azul", "eating-out", "Lisbon", 3650], ["2026-04-10", "Tile Museum Shop", "shopping", "Lisbon", 2400],
    ["2026-04-10", "Bar Miradouro", "parties", "Lisbon", 1850], ["2026-04-11", "Palace Tickets", "holidays", "Sintra", 2800],
    ["2026-04-11", "Cafe Serra", "eating-out", "Sintra", 1920], ["2026-04-12", "Tasca Azul", "eating-out", "Lisbon", 4480],
  ] },
  { name: "Copenhagen", currency: "DKK", rate: 0.126, payments: [
    ["2026-06-15", "Blue Wing Air", "transport", "", 148000], ["2026-08-20", "Hotel Nordlys", "holidays", "Copenhagen", 362000],
    ["2026-08-20", "Smorrebrod Hus", "eating-out", "Copenhagen", 24500], ["2026-08-21", "Bike Rental", "transport", "Copenhagen", 18000],
    ["2026-08-22", "Canal Tours", "holidays", "Copenhagen", 13900], ["2026-08-23", "Smorrebrod Hus", "eating-out", "Copenhagen", 31200],
  ] },
  { name: "", currency: "CHF", rate: 1, payments: [
    ["2026-10-03", "Lakeside Inn", "holidays", "Lugano", 18400], ["2026-10-03", "Grotto Castagna", "eating-out", "Lugano", 6250],
    ["2026-10-04", "Funicular", "transport", "Lugano", 2600],
  ] },
];
/** Dinners that one person pays and the others pay back. */
const dinners = ["2026-02-14", "2026-05-22", "2026-07-11", "2026-10-17", "2026-12-12"];

const away = new Set(trips.flatMap(({ payments }) => payments.filter(([, , , town]) => town).map(([date]) => date)));
const days = Array.from({ length: 365 }, (_, day) => shift(from, day));
const months = [...new Set(days.map((day) => day.slice(0, 7)))];

export async function demoLedger(): Promise<Ledger> {
  let seed = 2026;
  /** A repeatable random number in a range, by the generator of Park and Miller. */
  function between(low: number, high: number) {
    seed = seed * 48271 % 2147483647;
    return Math.round(low + seed / 2147483647 * (high - low));
  }
  const movements: Parsed[] = [];
  function add(account: RawAccount, date: string, description: string, amount: number, more: Partial<Parsed> = {}) {
    const time = `${String(between(8, 21)).padStart(2, "0")}:${String(between(0, 59)).padStart(2, "0")}:00`;
    const movement: Parsed = { entry: "", seen: [], account: account.id, amount, kind: "payment", description,
      dates: { started: `${date}T${time}`, booked: date, completed: `${date}T${time}` }, ...more };
    movements.push(movement);
    return movement;
  }
  const buy = (date: string, name: string, amount: number, town = "", original?: Parsed["original"]) =>
    add(revolut, date, name, -amount, { merchant: { name, ...town && { town } }, ...original && { original } });
  const transfer = (account: RawAccount, date: string, description: string, amount: number, name: string, number?: string) =>
    add(account, date, description, amount, { kind: "transfer", counterparty: { name, ...number && { account: number } } });

  for (const month of months) {
    transfer(ubs, `${month}-25`, "Juniper Studio", month.endsWith("12") ? 780000 : 580000, "Juniper Studio");
    transfer(ubs, `${month}-03`, "Own Revolut account", -170000, "Own Revolut account", revolut.identifiers[0]);
    transfer(revolut, `${month}-03`, "Top-up from UBS", 170000, "Own UBS account", ubs.identifiers[0]);
    for (const [name, , town, visits, low, high] of shops)
      for (let visit = 0; visit < visits; visit++) {
        const date = `${month}-${String(between(1, 28)).padStart(2, "0")}`;
        if (!away.has(date)) buy(date, name, between(low, high), town);
      }
    for (const { name, amount, day, month: only, account } of bills)
      if (!only || only === Number(month.slice(5))) add(account, `${month}-${String(day).padStart(2, "0")}`, name, -amount, { merchant: { name } });
  }
  // Left for the user to do: payments without a category, and a transfer to confirm.
  for (const date of ["2026-11-19", "2026-12-04", "2026-12-18"]) buy(date, "Corner Kiosk", between(600, 2400), "Bern");
  transfer(revolut, "2026-12-15", "To savings", -20000, "Savings");
  transfer(ubs, "2026-12-16", "Incoming payment", 20000, "Savings");

  const travel = trips.map(({ currency, rate, payments, ...trip }) => ({ ...trip, payments: payments.map(([date, name, category, town, amount]) => ({
    category, movement: buy(date, name, Math.round(amount * rate), town, currency === "CHF" ? undefined : { minor: -amount, currency }),
  })) }));
  const share = transfer(revolut, "2026-04-20", "Transfer from Lena Vogt", 34000, "Lena Vogt");
  const shared = dinners.map((date) => ({ dinner: buy(date, "Trattoria Oliva", 14700, "Bern"),
    receipts: people.map((name, i) => transfer(revolut, shift(date, i + 1), `Transfer from ${name}`, 4900, name)) }));
  const coat = buy("2026-11-06", "Wool and Thread", 12900, "Basel");
  const refund = add(revolut, "2026-11-13", "Wool and Thread", 12900, { merchant: { name: "Wool and Thread", town: "Basel" } });

  movements.sort((a, b) => a.dates.started!.localeCompare(b.dates.started!));
  const blobs = [
    ...statements(ubs, "UBS account", ["ubs-csv"], [[from, to]], 1250000),
    ...statements(revolut, "Revolut CHF", ["revolut-csv", "revolut-pdf"], ["01-01/03-31", "04-01/06-30", "07-01/09-30", "10-01/12-31"]
      .map((quarter) => quarter.split("/").map((day) => `2026-${day}`)), 90000),
  ];
  function statements(account: RawAccount, title: string, formats: Format[], periods: string[][], opening: number) {
    let balance = opening;
    const own = movements.filter((movement) => movement.account === account.id);
    own.forEach((movement, i) => {
      movement.balanceAfter = balance += movement.amount;
      if (account === ubs) movement.ids = { ubs: String(1000 + i) };
    });
    identify(own, account.institution);
    return periods.flatMap(([start, end]) => {
      const listed = own.filter(({ dates }) => dates.booked! >= start && dates.booked! <= end);
      const balances = [{ account: account.id, date: shift(start, -1), amount: listed[0].balanceAfter! - listed[0].amount },
        { account: account.id, date: end, amount: listed.at(-1)!.balanceAfter! }];
      return formats.map((format) => {
        const file = document({ id: hash(`${format} ${start}`), filename: "", bytes: new Uint8Array() }, format, title, end, [{ account: account.id, from: start, to: end }]);
        return documentBlob(file, [account], listed.map((movement, i) => ({ ...movement, seen: [{ document: file.id, position: `row ${i + 1}` }] })), balances);
      });
    });
  }

  let ledger: Ledger = { ...emptyLedger(), sources: merge(...blobs),
    quotes: days.map((day, i) => ({ base: "CHF", quote: "EUR", requestedDate: day, rateDate: day, rate: (1.06 + 0.02 * Math.sin(i / 40)).toFixed(4), provider: "invented" })) };
  for (const place of places) [ledger] = savePlace(ledger, place);
  for (const name of people) [ledger] = ensurePerson(ledger, name);

  const none = { category: "", cadence: "once" as const };
  function business(name: string, category: string, cadence: Cadence = "once", location = "", direction: "expense" | "income" = "expense") {
    let id: string;
    [ledger, id] = saveBusiness(ledger, name, [], undefined, location);
    ledger = savePayeeDefaults(ledger, id, { expense: none, income: none, [direction]: { category: `${direction}:${category}`, cadence } });
  }
  business("Juniper Studio", "salary", "once", "remote", "income");
  for (const { name, category, month } of bills) business(name, category, month ? "yearly" : "monthly", "remote");
  for (const [name, category] of shops) business(name, category);
  business("Trattoria Oliva", "eating-out");
  business("Wool and Thread", "shopping");

  for (const { name, payments } of travel) {
    let trip = "holiday";
    if (name) [ledger, trip] = ensureTrip(ledger, name);
    for (const { category, movement } of payments)
      ledger = labelPayment(ledger, transactionById(ledger, movement.entry)!, { category: `expense:${category}`, cadence: "once", description: "", trip, month: "" });
    if (name === "Lisbon") ledger = linkTrip(ledger, share.entry, trip);
  }
  for (const { dinner, receipts } of shared) for (const receipt of receipts) ledger = await linkPayments(ledger, receipt.entry, dinner.entry, "repayment");
  ledger = await linkPayments(ledger, refund.entry, coat.entry, "refund");

  // Every card, so that a new one also shows up here.
  const every = (profile: DashboardProfile) => {
    const shown = dashboardLayout({}, profile), missing = (Object.keys(widgetTitles) as DashboardWidget[]).filter((id) => !shown.some((card) => card.id === id));
    return [...shown, ...missing.map((id) => ({ id, width: profile === "mobile" ? "row" as const : "column" as const }))];
  };
  return { ...ledger, dashboard: { desktop: every("desktop"), mobile: every("mobile") } };
}

if (import.meta.main) {
  const ledger = await demoLedger(), store = openSqlite(process.argv[2]);
  store.save(0, ledger, ledgerFields);
  store.close();
}
