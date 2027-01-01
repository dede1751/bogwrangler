import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "@prometheus-io/client";
import { openAuth } from "../scripts/auth";
import { openSqlite } from "../scripts/ledger-store";
import { createAppServer } from "../scripts/server";
import { installFiles } from "../scripts/install-files";
import { runSql } from "../scripts/agent-sql";
import type { Ledger } from "../src/core/model";
import { ledger, movement, statement, withPlaces, withRates } from "./fixtures";

/** A card account with purchases and a repayment, and a second bank a transfer goes to. */
function sample(): Ledger {
  const on = (day: string, text: string, minor: number, extra = {}) => ({ ...movement(text, "main", minor, "CHF", "payment" as const), bookedOn: day, ...extra });
  const main = statement("main", [
    on("2026-01-05", "Corner Market Zurich", -4000), on("2026-01-10", "Dinner Place", -9000), on("2026-01-12", "Ada Lovelace", 3000, { kind: "transfer", counterparty: "Ada Lovelace", counterpartyType: "person" }),
    on("2026-01-15", "To savings", -50000, { kind: "transfer", counterpartyAccount: "CH001234567890second" }), on("2026-01-25", "Employer AG", 500000),
  ], { accountId: "main", opening: 100000 });
  const second = statement("second", [{ ...movement("From UBS", "second", 50000), bookedOn: "2026-01-15" }], { source: "revolut", accountId: "second" });
  return ledger([main, second], { CHFEUR: 1.1 });
}

async function fixture(t: TestContext, data = sample(), loadRates = async (ledger: Ledger) => withRates(ledger, { CHFEUR: 1.1 })) {
  const directory = await mkdtemp(join(tmpdir(), "bogwrangler-mcp-"));
  const ledgerPath = (user: string) => join(directory, "users", user, "ledger.sqlite");
  const seed = openSqlite(ledgerPath("alice"));
  seed.save(0, data, Object.keys(data) as (keyof Ledger)[]);
  seed.saveBanks({ app: { id: "app", key: "SECRET-BANK-KEY" }, pending: {}, connections: {} });
  seed.close();
  const auth = openAuth(join(directory, "auth.sqlite"));
  const [aliceToken, bobToken] = ["alice", "bob"].map((user) => { auth.signIn(user); return auth.newAgentToken(user, "claude"); });
  const server = createAppServer({ ledgerPath, staticRoot: directory, hostname: "finance.example.ts.net", auth, loadRates });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const rpc = (method: string, params: unknown = {}, token = aliceToken) => fetch(`${base}/mcp`, {
    method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...token && { Authorization: `Bearer ${token}` } },
  });
  /** The answer's message, from a JSON or an event-stream body. */
  const message = async (response: Response) => JSON.parse((await response.text()).replace(/^[\s\S]*?^data: /m, ""));
  async function call(name: string, args: unknown = {}, token?: string): Promise<any> {
    const { result, error } = await message(await rpc("tools/call", { name, arguments: args }, token));
    if (error) throw new Error(error.message);
    if (result.isError) throw new Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  const idOf = async (text: string) => (await call("search_payments", { text, transfers: "include" })).payments[0].id as string;
  return { directory, base, rpc, message, call, idOf, bobToken };
}

test("the MCP endpoint needs an agent token and keeps users apart", async (t) => {
  const { base, rpc, message, call, bobToken } = await fixture(t);
  for (const token of ["", "nonsense", `${bobToken}x`]) assert.equal((await rpc("tools/list", {}, token)).status, 401);
  assert.equal((await fetch(`${base}/mcp`)).status, 405);
  // The token opens the MCP endpoint only.
  assert.equal((await fetch(`${base}/api/ledger`, { headers: { Authorization: `Bearer ${bobToken}` } })).status, 401);
  const { result } = await message(await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } }));
  assert.match(result.instructions, /Start with overview/);
  // Clients fetch the icons without the token, so they must be files that load without a session.
  const paths = result.serverInfo.icons.map(({ src }: any) => src.replace(base, ""));
  assert.ok(paths.length && paths.every((path: string) => installFiles.includes(path)), paths.join());
  const { result: { tools } } = await message(await rpc("tools/list"));
  assert.ok(tools.length > 25 && tools.every(({ description, inputSchema }: any) => description && inputSchema.type === "object"));
  assert.equal(tools.find(({ name }: any) => name === "query").annotations.readOnlyHint, true);
  assert.equal(tools.find(({ name }: any) => name === "delete_item").annotations.destructiveHint, true);
  assert.equal((await call("overview")).payments, 4);
  register.resetMetrics();
  assert.equal((await call("overview", {}, bobToken)).payments, 0);
  await assert.rejects(call("query", { sql: "DELETE FROM payments" }));
  assert.match(await register.metrics(), /agent_calls_total\{status="success"\} 1\nbogwrangler_agent_calls_total\{status="error"\} 1\n/);
});

test("an agent's first question in a while waits for the bank, and the next ones don't ask it again", async (t) => {
  const { directory, call } = await fixture(t);
  const store = openSqlite(join(directory, "users", "alice", "ledger.sqlite")), send = globalThis.fetch;
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  store.saveBanks({ app: { id: "app", key: privateKey.export({ type: "pkcs8", format: "pem" }).toString() }, pending: {}, connections: {
    paypal: { session: "session", accounts: [{ uid: "a" }], validUntil: "2099-01-01T00:00:00Z", fetched: "2026-01-20T00:00:00Z" },
  } });
  store.close();
  let asked = 0;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const { hostname, pathname } = new URL(String(input));
    if (hostname !== "api.enablebanking.com") return send(input, init);
    if (pathname.endsWith("/balances")) return Response.json({ balances: [] });
    asked++;
    return Response.json({ transactions: [{ entry_reference: "CODE1", transaction_amount: { currency: "EUR", amount: "12.00" }, credit_debit_indicator: "DBIT",
      status: "BOOK", transaction_date: "2026-01-20", creditor: { name: "Example Shop" } }] });
  });
  const answers = await Promise.all([call("search_payments", { text: "example shop" }), call("search_payments", { text: "example shop" })]);
  assert.deepEqual(answers.map(({ count }) => count), [1, 1]);
  await call("overview");
  assert.equal(asked, 1);
  assert.equal((await call("refresh_bank", { bank: "paypal" })).fetching, false);
  assert.equal(asked, 2);
});

test("agents read payments, reports and SQL without bank secrets", async (t) => {
  const { call, idOf } = await fixture(t);
  const overview = await call("overview", { currency: "EUR" });
  assert.equal(overview.user, "alice");
  assert.equal(overview.accounts.find(({ account }: any) => account.startsWith("UBS")).balance, 5400);
  const found = await call("search_payments", { period: "2026-01", direction: "expense", currency: "EUR" });
  assert.deepEqual([found.count, found.paid, found.payments.map(({ label }: any) => label)], [2, -143, ["Dinner Place", "Corner Market Zurich"]]);
  assert.equal((await call("search_payments", { transfers: "only" })).count, 2);
  const summary = await call("report", { report: "summary", period: "2026-01" });
  assert.deepEqual([summary.income, summary.expenses, summary.internal_transfers], [5030, 130, 500]);
  for (const report of ["months", "movers", "visits", "pace", "balances", "trips", "recurring", "people", "shared", "places", "days"]) assert.equal((await call("report", { report, period: "2026-01" })).report, report);
  assert.equal((await call("report", { report: "pace", period: "2026" })).year, "2026");
  for (const kind of ["categories", "people", "businesses", "trips", "places", "transfer_rules"]) assert.ok(Array.isArray(await call("list_items", { kind })));
  const details = await call("get_payment", { payment: await idOf("To savings") });
  assert.equal(details.transfers[0].status, "confirmed");
  assert.equal(details.statements[0].file, "synthetic.csv, row 4");
  const inEuro = await call("query", { sql: "SELECT amount_minor, value_minor, net_minor FROM payments WHERE label = 'Dinner Place' AND internal = 0", currency: "EUR" });
  assert.deepEqual(inEuro, { currency: "EUR", rows: [{ amount_minor: -9000, value_minor: -9900, net_minor: -9900 }], more: false });
  assert.ok(!JSON.stringify([overview, await call("list_sources")]).includes("SECRET"));
  await assert.rejects(call("search_payments", { period: "January" }), /Write a period as/);
  await assert.rejects(call("search_payments", { categry: "Rent" }), /categry/);
});

/** A yearly bill, a trip dinner that was partly paid back, a transfer with a fee, an investment, and a payment without a rate. */
function year(): Ledger {
  const on = (id: string, day: string, minor: number, extra = {}) => ({ ...movement(id, "main", minor, "CHF", "payment" as const), bookedOn: day, ...extra });
  const main = statement("main", [
    on("Corner Market", "2026-01-05", -4000, { town: "Zurich" }), on("CORNER MARKET", "2026-03-05", -2000, { town: "Zurich" }), on("Dinner Place", "2026-02-10", -9000, { town: "Sevilla" }),
    on("Ada Lovelace", "2026-03-12", 3000), on("Transit Pass", "2026-07-01", -36500), on("Broker", "2026-03-20", -20000),
    on("To savings", "2026-03-15", -50150, { kind: "transfer", counterpartyAccount: "CH001234567890second", fee: { minor: 150, currency: "CHF" } }),
  ], { period: { from: "2026-01-01", to: "2026-12-31" } });
  const second = statement("second", [{ ...movement("From UBS", "second", 50000), bookedOn: "2026-03-15" }], { source: "revolut", month: "2026-03" });
  const abroad = statement("abroad", [{ ...movement("Kiosk", "abroad", -700, "SEK", "payment"), bookedOn: "2026-03-08" }], { source: "revolut", month: "2026-03" });
  const groceries = { category: "expense:groceries", cadence: "once" as const };
  return {
    ...withPlaces(ledger([main, second, abroad])), trips: { "trip:a": "Sevilla" },
    annotations: {
      "Corner Market": groceries, "CORNER MARKET": groceries, "Dinner Place": { ...groceries, tripId: "trip:a", description: "Birthday" },
      "Transit Pass": { category: "expense:transport", cadence: "yearly" }, Broker: { category: "expense:investments", cadence: "once" },
    },
    repayments: { a1: { type: "refund", receipt: "Ada Lovelace", expense: "Dinner Place", amount: 3000, settled: 3000 } },
  };
}

test("SQL net amounts reconcile to reported expenses", async (t) => {
  const { call } = await fixture(t, year());
  const { rows } = await call("query", { sql: "SELECT label, payee, net_minor FROM payments WHERE id IN ('Dinner Place', 'Ada Lovelace', 'To savings', 'Broker', 'Kiosk') ORDER BY id" });
  assert.deepEqual(rows.map(Object.values), [["Ada Lovelace", "Ada Lovelace", 0], ["Broker", "Broker", 0], ["Birthday", "Dinner Place", -6000], ["Kiosk", "Kiosk", -700], ["To savings", null, -150]]);
  const total = await call("query", { sql: "SELECT -sum(net_minor) / 100.0 AS expenses FROM payments" });
  assert.equal(total.rows[0].expenses, (await call("report", { report: "summary", spread_yearly: false })).expenses);
});

test("the breakdown groups and filters the summary's expenses", async (t) => {
  const { call } = await fixture(t, year());
  const breakdown = (args = {}) => call("report", { report: "breakdown", ...args });
  for (const [period, spread_yearly, group_by] of [
    ["", false, ["category"]], ["2026", true, ["year", "payee"]],
    ["2026-08", false, ["month", "country"]], ["2026-03-10..2026-09-10", true, ["month", "country"]],
  ] as const) {
    const { expenses } = await call("report", { report: "summary", period, spread_yearly });
    assert.equal((await breakdown({ period, spread_yearly, group_by })).total, expenses, period);
  }
  const groceries = { category: "Groceries / supermarket" };
  assert.deepEqual((await breakdown({ ...groceries, group_by: ["payee"] })).rows, [{ payee: "CORNER MARKET", amount: 60, payments: 2 }, { payee: "Dinner Place", amount: 60, payments: 1 }]);
  assert.deepEqual((await breakdown({ ...groceries, group_by: ["month"], exclude_trips: true })).rows, [{ month: "2026-01", amount: 40, payments: 1 }, { month: "2026-03", amount: 20, payments: 1 }]);
  assert.deepEqual((await breakdown({ country: "ES", group_by: ["country"] })).rows, [{ country: "ES", amount: 60, payments: 1 }]);
  // A bill paid in July is spread by days over two years.
  assert.deepEqual((await breakdown({ category: "Transport", group_by: ["year"] })).rows.map(Object.values), [["2026", 184, 1], ["2027", 181, 1]]);
  assert.equal((await breakdown({ group_by: ["month"], limit: 1 })).rows_left_out, 14);
});

test("SQL queries can't reach files, change anything or run on", async (t) => {
  const { directory, call } = await fixture(t);
  for (const sql of [`ATTACH '${directory}/alice.sqlite' AS a`, `/**/ ATTACH '${directory}/alice.sqlite' AS a`, "PRAGMA database_list", "VACUUM INTO '/tmp/x'", "DELETE FROM payments"])
    await assert.rejects(call("query", { sql }), /one SELECT/);
  // Only the first statement runs.
  assert.deepEqual((await call("query", { sql: `SELECT 1 AS one; ATTACH '${directory}/alice.sqlite' AS a` })).rows, [{ one: 1 }]);
  await assert.rejects(call("query", { sql: "SELECT load_extension('x')" }), /not authorized|no such function/);
  assert.equal((await call("query", { sql: "SELECT id FROM payments", limit: 2 })).more, true);
  await assert.rejects(runSql({}, "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT max(i) FROM n", 1, 500), /took longer/);
});

test("agents label payments, link repayments and organize items by the app's rules", async (t) => {
  const { call, idOf } = await fixture(t);
  const [dinner, shop, receipt] = [await idOf("Dinner"), await idOf("Corner Market"), await idOf("Ada")];
  const person = await call("save_person", { name: "Ada Lovelace" });
  const business = await call("save_business", { name: "Corner Market", expense_default: { category: "Groceries / supermarket" } });
  assert.equal(business.payments, 1);
  assert.equal((await call("search_payments", { payee: "corner market" })).payments[0].category_from, "default");
  await call("save_trip", { name: "Sevilla" });
  const { payments: [labelled] } = await call("label_payments", { payments: [{ payment: dinner, category: "Eating out", trip: "sevilla", description: "Team dinner" }] });
  assert.deepEqual([labelled.category, labelled.trip, labelled.label], ["Eating out", "Sevilla", "Team dinner"]);
  // Fields left out stay as they are.
  assert.equal((await call("label_payments", { payments: [{ payment: dinner, repeats: "monthly" }] })).payments[0].trip, "Sevilla");
  // One invalid label saves none.
  await assert.rejects(call("label_payments", { payments: [{ payment: shop, category: "Transport" }, { payment: dinner, category: "Salary" }] }), /called “Salary”/);
  assert.equal((await call("get_payment", { payment: shop })).category, "Groceries / supermarket");
  // The two Others have names of their own.
  assert.equal((await call("label_payments", { payments: [{ payment: shop, category: "Other essentials" }] })).payments[0].category, "Other essentials");
  await call("label_payments", { payments: [{ payment: shop, category: "Groceries / supermarket" }] });

  await call("label_payments", { payments: [{ payment: receipt, payee: person.id }] });
  assert.equal((await call("suggest_links", { payment: receipt })).payments[0].id, dinner);
  await call("link_payment", { payment: receipt, with: dinner, type: "repayment" });
  assert.equal((await call("report", { report: "summary", period: "2026-01" })).expenses, 100);
  const [{ link }] = (await call("get_payment", { payment: dinner })).links;
  await assert.rejects(call("delete_item", { kind: "people", id: person.id }), /repayments first/);
  await assert.rejects(call("delete_item", { kind: "businesses", id: person.id }), /None of the businesses/);
  await assert.rejects(call("save_business", { id: person.id, name: "Ada" }), /None of the businesses/);
  await call("unlink_payment", { link });
  assert.equal((await call("get_payment", { payment: dinner })).repaid, undefined);

  const { transfers: [pair] } = await call("list_transfers", { status: "confirmed" });
  await call("review_transfer", { transfer: pair.transfer, decision: "rejected" });
  assert.equal((await call("search_payments", { transfers: "only" })).count, 0);
  const rule = await call("save_transfer_rule", { from: "ubs", to: "revolut", text: "to savings", since: "2026-02-01" });
  await call("delete_item", { kind: "transfer_rules", id: rule.id });
  await call("delete_item", { kind: "businesses", id: business.id });
  assert.deepEqual([await call("list_items", { kind: "transfer_rules" }), await call("list_items", { kind: "businesses" })], [[], []]);
});

test("an import is saved together with its exchange rates, or not at all", async (t) => {
  let online = false;
  const { call } = await fixture(t, sample(), async (ledger) => {
    if (!online) throw new Error("Couldn't load exchange rates");
    return withRates(ledger, { CHFEUR: 1.08 });
  });
  const { import: key, upload } = await call("start_import");
  const csv = "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance\nCard Payment,Current,2026-02-03 10:00:00,2026-02-04 11:00:00,Bakery,-7.50,0.00,CHF,COMPLETED,492.50\n";
  await fetch(`${/"(http[^"]+)"$/.exec(upload)![1]}account-statement_2026-02-01_2026-02-28_en-us_x.csv`, { method: "PUT", body: csv });
  await assert.rejects(call("save_import", { import: key }), /Couldn't load exchange rates/);
  assert.equal((await call("search_payments", { text: "bakery" })).count, 0);
  online = true;
  assert.equal((await call("save_import", { import: key })).new_payments, 1);
  assert.equal((await call("report", { report: "summary", period: "2026-02", currency: "EUR" })).expenses, 8.1);
});

test("agents import a statement through an upload address, undo it, and back up the ledger", async (t) => {
  const { call, base, directory } = await fixture(t);
  const { import: key, upload } = await call("start_import");
  const address = /"(http[^"]+)"$/.exec(upload)![1];
  assert.ok(address.startsWith(base));
  const send = (body: string, url = address) => fetch(url + encodeURIComponent("account-statement_2026-02-01_2026-02-28_en-us_x (1).csv"), { method: "PUT", body });
  const csv = "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance\nCard Payment,Current,2026-02-03 10:00:00,2026-02-04 11:00:00,Bakery,-7.50,0.00,CHF,COMPLETED,492.50\n";
  assert.equal((await send("not a statement")).status, 422);
  assert.equal((await send(csv, `${base}/mcp/upload/unknown/`)).status, 404);
  assert.equal((await send(csv)).status, 200);
  assert.equal((await send(csv)).status, 422);
  const review = await call("review_import", { import: key });
  assert.deepEqual(review.files, ["Revolut CHF 2026-02-01 to 2026-02-28.csv"]);
  assert.deepEqual([review.new_payments, review.payments[0].amount], [1, -7.5]);
  assert.equal((await call("search_payments", { text: "bakery" })).count, 0);
  assert.equal((await call("save_import", { import: key })).new_payments, 1);
  assert.equal((await call("search_payments", { text: "bakery" })).count, 1);
  await assert.rejects(call("save_import", { import: key }), /already saved/);
  assert.equal((await send(csv)).status, 404);

  const { backup } = await call("backup_ledger");
  const backups = join(directory, "users", "alice", "backups");
  assert.deepEqual(await readdir(backups), [backup]);
  assert.equal((await stat(join(backups, backup))).mode & 0o777, 0o600);
  const copy = openSqlite(join(backups, backup));
  assert.equal(copy.fileIds().length, 1);
  copy.close();

  assert.equal((await call("undo_import")).removed.length, 1);
  assert.equal((await call("search_payments", { text: "bakery" })).count, 0);
  await assert.rejects(call("refresh_bank", { bank: "revolut" }), /in the app first/);
});
