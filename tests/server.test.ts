import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { ratesOrigin } from "../src/core/fx";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createServer, get, type Server } from "node:http";
import { register } from "@prometheus-io/client";
import { execFile } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { createAppServer } from "../scripts/server";
import { openAuth } from "../scripts/auth";
import { createOidc, type Oidc } from "../scripts/oidc";
import { emptyLedger, type Ledger } from "../src/core/model";
import { categories, personFor, saveCategory } from "../src/core/categories";
import { saveDashboard } from "../src/core/dashboard";
import { DatabaseSync } from "node:sqlite";
import { ledgerFields, openSqlite } from "../scripts/ledger-store";
import { allTransactions, recentTransactions } from "../src/core/ledger";
import { previewImport, undoImport } from "../src/core/ledger-state";
import { blob, ledger, movement, statement, rows, withRates } from "./fixtures";
import { loadFileIds, loadLedger, readStatement, restoreBackup, saveImport, updateLedger } from "../src/core/storage";
import { internalTransactionIds } from "../src/core/transfers";
import { saveBusiness, savePerson } from "../src/core/people";
import type { Connection } from "../src/core/agents";

const username = "alice";
const realFetch = globalThis.fetch;
const [equipment] = saveCategory(emptyLedger(), { name: "Equipment", icon: "🔧", direction: "expense", spendingGroup: "essential" });

/** Serves on a free loopback port until the test ends, and returns the base URL. */
async function listen(t: TestContext, server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Serves `base` like Envoy with compression on: the app never sees Accept-Encoding, and a strong ETag is dropped. */
const compressingProxy = (t: TestContext, base: string) => listen(t, createServer(async (request, response) => {
  const body: Buffer[] = [];
  for await (const chunk of request) body.push(chunk);
  const headers = Object.fromEntries(["cookie", "content-type", "if-match", "if-none-match"].flatMap((name) => request.headers[name] ? [[name, String(request.headers[name])]] : []));
  const answer = await realFetch(base + request.url, { method: request.method, headers: { ...headers, "Accept-Encoding": "identity" }, ...(body.length && { body: Buffer.concat(body) }) });
  const content = Buffer.from(await answer.arrayBuffer()), etag = answer.headers.get("ETag");
  const compress = content.length > 0 && !answer.headers.has("Content-Encoding");
  response.writeHead(answer.status, { ...(etag && (!compress || etag.startsWith("W/")) && { ETag: etag }), ...(compress && { "Content-Encoding": "gzip" }) });
  response.end(compress ? gzipSync(content) : content);
}));

/** Sends a session cookie with every global fetch, resolving app paths against the test server. */
function signedIn(t: TestContext, base: string, cookie: string) {
  const send = (input: string | URL | Request, init: RequestInit = {}) =>
    realFetch(new URL(String(input), base), { ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), cookie } });
  return { cookie, send, fetch: t.mock.method(globalThis, "fetch", send) };
}

async function fixture(t: TestContext, { signIn = true, loadRates = async (ledger) => withRates(ledger), provider, devUser }: { signIn?: boolean; devUser?: string; loadRates?: (ledger: Ledger) => Promise<Ledger>; provider?: Oidc } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "bogwrangler-server-"));
  const staticRoot = join(directory, "public");
  const ledgerPath = (user: string) => join(directory, "users", user, "ledger.sqlite"), databasePath = ledgerPath(username), openStore = (user: string) => openSqlite(ledgerPath(user));
  await mkdir(staticRoot);
  await writeFile(join(staticRoot, "index.html"), "<h1>bogwrangler</h1>");
  await writeFile(join(staticRoot, "manifest.webmanifest"), "{}");
  const mapsRoot = join(directory, "maps");
  await mkdir(mapsRoot);
  await writeFile(join(mapsRoot, "basemap.pmtiles"), Buffer.from(Array.from({ length: 1000 }, (_, index) => index % 256)));
  const authPath = join(directory, "auth.sqlite"), auth = openAuth(authPath, devUser);
  const base = await listen(t, createAppServer({ ledgerPath, staticRoot, mapsRoot, hostname: "finance.example.ts.net", loadRates, auth, signIn: provider }));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const url = base + "/api/ledger";
  const cookieOf = (user: string) => auth.signIn(user).split(";")[0];
  const signed = signIn ? signedIn(t, base, cookieOf(username)) : undefined;
  const revision = async () => {
    const response = await fetch(url);
    await response.arrayBuffer();
    return response.headers.get("ETag")!;
  };
  const patch = async (body: unknown, ifMatch?: string) =>
    fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json", "If-Match": ifMatch ?? await revision() }, body: JSON.stringify(body) });
  return { staticRoot, databasePath, ledgerPath, openStore, authPath, auth, cookieOf, base, url, cookie: signed?.cookie ?? "", signed, revision, patch };
}

test("shared ledger validates writes, rejects stale revisions, and persists across restarts", async (t) => {
  const { url, ledgerPath, staticRoot, authPath, patch } = await fixture(t);
  const initial = await fetch(url, { headers: { "Accept-Encoding": "gzip" } });
  const revision = initial.headers.get("ETag")!;
  assert.deepEqual(await initial.json(), emptyLedger());
  assert.equal(initial.headers.get("Cache-Control"), "no-store");
  assert.equal(initial.headers.get("Content-Encoding"), "gzip");
  assert.equal(initial.headers.get("Vary"), "Accept-Encoding");
  const plain = await fetch(url, { headers: { "Accept-Encoding": "gzip;q=0, *;q=1" } });
  assert.equal(plain.headers.get("Content-Encoding"), null);
  assert.equal(plain.headers.get("ETag"), revision);
  assert.deepEqual(await plain.json(), emptyLedger());
  assert.equal((await fetch(url, { headers: { "If-None-Match": revision } })).status, 304);
  const save = await patch({ categories: equipment.categories }, revision);
  assert.equal(save.status, 204);
  const latestRevision = save.headers.get("ETag")!;
  assert.notEqual(latestRevision, revision);
  assert.equal((await patch({ annotations: null }, revision)).status, 412);
  assert.equal((await patch({ schemaVersion: 2 }, latestRevision)).status, 422);
  // Sessions survive a restart.
  const restarted = await listen(t, createAppServer({ ledgerPath, staticRoot, auth: openAuth(authPath) }));
  const restored = await fetch(restarted + "/api/ledger");
  assert.equal(restored.headers.get("ETag"), latestRevision);
  assert.deepEqual(await restored.json(), equipment);
});

test("the ledger loads and saves through a proxy that compresses", async (t) => {
  const { base, cookieOf } = await fixture(t, { signIn: false });
  signedIn(t, await compressingProxy(t, base), cookieOf(username));
  const loaded = await loadLedger();
  assert.deepEqual(await updateLedger(() => equipment), equipment);
  assert.notDeepEqual(loaded, equipment);
  assert.deepEqual(await loadLedger(), equipment);
});

test("metrics time answered requests, but not health checks", async (t) => {
  const { base, revision } = await fixture(t);
  register.resetMetrics();
  await revision();
  await fetch(base + "/api/health");
  assert.deepEqual((await register.metrics()).match(/^httpsrv_request_duration_seconds_count.*$/gm), ['httpsrv_request_duration_seconds_count{method="GET",status="200"} 1']);
});

test("hashed assets and ledger snapshots negotiate compression", async (t) => {
  const { staticRoot, base, url, patch } = await fixture(t);
  await mkdir(join(staticRoot, "assets"));
  const script = "export default 42";
  await writeFile(join(staticRoot, "assets", "app-abc.js"), script);
  for (const [accept, encoding] of [["gzip, br", "br"], ["br;q=0.5, gzip", "gzip"], ["br;q=0, gzip;q=0", null]] as const) {
    const asset = await fetch(base + "/assets/app-abc.js", { headers: { "Accept-Encoding": accept } });
    assert.equal(asset.headers.get("Content-Encoding"), encoding);
    assert.equal(asset.headers.get("Vary"), "Accept-Encoding");
    assert.equal(await asset.text(), script);
  }
  const headers = { "Accept-Encoding": "br" };
  const initial = await fetch(url, { headers });
  assert.equal(initial.headers.get("Content-Encoding"), "br");
  assert.deepEqual(await initial.json(), emptyLedger());
  const tag = initial.headers.get("ETag")!;
  const conditional = { ...headers, "If-None-Match": tag };
  assert.equal((await fetch(url, { headers: conditional })).status, 304);
  assert.equal((await patch({ categories: equipment.categories }, tag)).status, 204);
  const changed = await fetch(url, { headers: conditional });
  assert.deepEqual(await changed.json(), equipment);
  assert.notEqual(changed.headers.get("ETag"), tag);
});

test("shared backend restricts hosts, cross-origin writes, methods, and static paths", async (t) => {
  const { url, base, cookie, revision } = await fixture(t);
  const headers = { "Content-Type": "application/json", "If-Match": await revision() };
  assert.equal((await fetch(base)).status, 200);
  for (const path of ["/private/ledger.sqlite", "/..%2fprivate/ledger.sqlite", "/%E0%A4%A", "/%00", "/assets"])
    assert.equal((await fetch(base + path)).status, 404, path);
  const hostStatus = (host: string, address = url) => new Promise<number>((resolve, reject) => {
    get(address, { headers: { Host: host, cookie } }, (response) => {
      response.resume();
      response.once("end", () => resolve(response.statusCode!));
    }).once("error", reject);
  });
  assert.equal(await hostStatus("untrusted.example"), 403);
  assert.equal(await hostStatus("bad host"), 403);
  assert.equal(await hostStatus("finance.example.ts.net"), 200);
  // A cluster's probe names the server by its IP address.
  assert.equal(await hostStatus("10.0.0.7:8787", base + "/api/health"), 204);
  assert.equal((await fetch(url, { method: "POST" })).status, 405);
  assert.equal((await fetch(url, { method: "PATCH", headers: { ...headers, Origin: "https://untrusted.example" }, body: "{}" })).status, 403);
  assert.equal((await fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 428);
  assert.equal((await fetch(url, { method: "PATCH", headers: { "If-Match": headers["If-Match"] }, body: "{}" })).status, 415);
  assert.equal((await fetch(url, { method: "PATCH", headers, body: '{"__proto__":{}}' })).status, 422);
});

test("independent edits retry conflicts and clients observe each other's saved changes", async (t) => {
  const { url, signed } = await fixture(t);
  const patches: number[] = [];
  signed!.fetch.mock.mockImplementation(async (input, init) => {
    const response = await signed!.send(input, init);
    if (init?.method === "PATCH") patches.push(response.status);
    return response;
  });
  const before = await loadLedger();
  assert.equal(await loadLedger(before), before);
  const save = (name: string) => updateLedger(current =>
    saveCategory(current, { name, icon: "🔧", direction: "expense", spendingGroup: "essential" })[0]);
  await Promise.all([save("Equipment"), save("Education")]);
  assert.deepEqual(patches.sort(), [204, 204, 412]);
  const refreshed = await loadLedger(before);
  const names = categories(refreshed, "expense").map((category) => category.name);
  assert.ok(names.includes("Equipment") && names.includes("Education"));
  const edited = await updateLedger(current =>
    saveCategory(current, { name: "Housing", direction: "expense", icon: "🏠", spendingGroup: "essential" }, "expense:rent")[0]);
  assert.deepEqual(await (await signed!.send(url)).json(), edited);
});

test("layout saves reuse reports, validate the layout and retry on top of another device's edits", async (t) => {
  const { patch, signed, url } = await fixture(t);
  const before = await loadLedger();
  const report = recentTransactions(before);
  const requests: string[] = [];
  signed!.fetch.mock.mockImplementation(async (input, init) => {
    const response = await signed!.send(input, init);
    if (input === "/api/ledger") requests.push(`${init?.method ?? "GET"} ${response.status}`);
    return response;
  });
  const mobile = rows("balances", "summary");
  const first = await updateLedger(current => saveDashboard(current, { changes: { mobile }, options: {} }));
  assert.deepEqual(requests.splice(0), ["PATCH 204"]);
  assert.equal(recentTransactions(first), report);
  assert.equal((await patch({ dashboard: { mobile: rows("summary", "summary") } })).status, 422);
  assert.equal((await patch({ dashboardOptions: { mobile: { sankey: "invalid" } } })).status, 422);
  const desktop = rows("sankey");
  assert.equal((await patch({ dashboard: { mobile, desktop }, categories: equipment.categories })).status, 204);
  const saved = await updateLedger(current => saveDashboard(current, { changes: { mobile: rows("pace") }, options: {} }));
  assert.deepEqual(requests, ["PATCH 412", "GET 200", "PATCH 204"]);
  assert.deepEqual(saved.dashboard, { mobile: rows("pace"), desktop });
  assert.deepEqual(saved.categories, equipment.categories);
  assert.deepEqual(await (await fetch(url)).json(), saved);
});

test("a save whose answer is lost goes again and counts once, even after giving up", async (t) => {
  const { signed, url } = await fixture(t);
  await loadLedger();
  const requests: string[] = [];
  let lost = 1;
  signed!.fetch.mock.mockImplementation(async (input, init) => {
    const response = await signed!.send(input, init);
    requests.push(`${init?.method ?? "GET"} ${response.status}`);
    if (init?.method === "PATCH" && lost-- > 0) throw new TypeError("connection lost");
    return response;
  });
  const category = (name: string) => (current: Ledger) => saveCategory(current, { name, icon: "🔧", direction: "expense", spendingGroup: "essential" })[0];
  const saved = await updateLedger(category("Equipment"));
  assert.deepEqual(requests.splice(0), ["PATCH 204", "PATCH 412", "GET 200"]);
  assert.deepEqual(await (await signed!.send(url)).json(), saved);
  // The order of a section's parts is no difference.
  const { sources } = ledger([statement("bank", [movement("paid", "a", -500, "EUR"), movement("other", "a", -100, "EUR")])]);
  await updateLedger((current) => ({ ...current, sources }));
  requests.length = 0;
  lost = 1;
  await updateLedger((current) => ({ ...current, annotations: { paid: { cadence: "once", category: "expense:groceries" } } }));
  assert.deepEqual(requests, ["PATCH 204", "PATCH 412", "GET 200"]);
  // Every try fails, though the first arrived. Saving the same form again finds it done instead of a duplicate.
  lost = 3;
  const layout = (current: Ledger) => saveDashboard(current, { changes: { mobile: rows("pace") }, options: {} });
  await assert.rejects(updateLedger(layout), /Shared server unavailable/);
  requests.length = 0;
  assert.deepEqual((await updateLedger(layout)).dashboard, { mobile: rows("pace") });
  assert.deepEqual(requests, ["PATCH 412", "GET 200"]);
});

test("an import travels compressed, and a broken or oversized body is refused", async (t) => {
  const { signed, url, revision } = await fixture(t);
  await loadLedger();
  const { sources } = ledger([statement("bank", Array.from({ length: 1000 }, (_, i) => movement(`p${i}`, "a", -500 - i, "EUR")))]);
  let sent = 0;
  signed!.fetch.mock.mockImplementation(async (input, init) => {
    if (init?.method === "PATCH") sent = (init.body as ArrayBuffer).byteLength;
    return signed!.send(input, init);
  });
  await updateLedger((current) => ({ ...current, sources }));
  assert.ok(sent > 0 && sent < JSON.stringify(sources).length / 5, `${sent} bytes`);
  assert.deepEqual((await (await signed!.send(url)).json()).sources, sources);
  const headers = { "Content-Type": "application/json", "Content-Encoding": "gzip", "If-Match": await revision() };
  for (const body of ["not gzip", gzipSync(Buffer.alloc(65 * 1024 * 1024))])
    assert.equal((await signed!.send(url, { method: "PATCH", headers, body })).status, 413);
});

test("a large backup gets more time to upload", async (t) => {
  await fixture(t);
  const timeout = t.mock.method(AbortSignal, "timeout");
  await assert.rejects(restoreBackup(new Blob([new Uint8Array(8_000_000)])), /not a bogwrangler backup/);
  assert.equal(timeout.mock.calls[0].arguments[0], 830_000);
});

test("payment edits send only changed records and preserve unrelated labels and links", async (t) => {
  const { patch, signed, url } = await fixture(t);
  const label = { category: "expense:groceries", cadence: "once" as const };
  const sources = ledger([statement("bank", [movement("paid", "a", -500, "EUR"), movement("refund", "a", 100, "EUR")])]).sources;
  const repayments = { a: { type: "refund", receipt: "refund", expense: "paid", amount: 100, settled: 100 } };
  assert.equal((await patch({ sources, repayments, annotations: { paid: { ...label, description: "Old" }, refund: { payee: "" }, other: label } })).status, 204);
  await loadLedger();
  signed!.fetch.mock.resetCalls();
  const saved = await updateLedger(current => ({ ...current, annotations: { paid: label, other: label } }));
  assert.equal(signed!.fetch.mock.callCount(), 1);
  const [, request] = signed!.fetch.mock.calls[0].arguments;
  assert.deepEqual(JSON.parse(String(request?.body)), { annotations: { paid: label, refund: null } });
  assert.deepEqual(await (await fetch(url)).json(), saved);
  assert.equal((await patch({ annotations: null })).status, 422);
  assert.equal((await patch({ annotations: { paid: { payee: "person:missing" } } })).status, 422);
  assert.deepEqual(await (await fetch(url)).json(), saved);
});

test("a refresh that finishes after a save does not bring back the older ledger", async (t) => {
  const { patch, signed } = await fixture(t);
  assert.equal((await patch({ categories: equipment.categories })).status, 204);
  const before = await loadLedger();
  const requests: string[] = [];
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  signed!.fetch.mock.mockImplementation(async (input, init) => {
    const response = await signed!.send(input, init);
    requests.push(`${init?.method ?? "GET"} ${response.status}`);
    if (!init?.method) await held;
    return response;
  });
  const refresh = loadLedger(before);
  const saved = await updateLedger((ledger) => savePerson(ledger, "Alice Example")[0]);
  release();
  await refresh;
  await updateLedger((ledger) => { assert.equal(ledger, saved); return savePerson(ledger, "Bob Example")[0]; });
  assert.deepEqual(requests.filter((entry) => entry.startsWith("PATCH")), ["PATCH 204", "PATCH 204"]);
});

test("server startup rejects a corrupt ledger instead of replacing it", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "bogwrangler-corrupt-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const databasePath = join(directory, "ledger.sqlite");
  await writeFile(databasePath, "invalid database");
  assert.throws(() => openSqlite(databasePath));
  assert.equal(await readFile(databasePath, "utf8"), "invalid database");
});

test("failed SQLite writes leave the shared ledger and revision unchanged", async (t) => {
  const { url, databasePath, revision, patch } = await fixture(t);
  const unchangedRevision = await revision();
  const db = new DatabaseSync(databasePath);
  db.exec("CREATE TRIGGER deny_save BEFORE INSERT ON ledger_sections BEGIN SELECT RAISE(ABORT, 'test failure'); END");
  db.close();
  t.mock.method(console, "error", () => {});
  const result = await patch({
    sources: ledger([statement("bank", [movement("fee", "a", -100, "EUR", "fee")])]).sources,
    categories: equipment.categories,
  });
  assert.equal(result.status, 500);
  const unchanged = await fetch(url);
  assert.equal(unchanged.headers.get("ETag"), unchangedRevision);
  assert.deepEqual(await unchanged.json(), emptyLedger());
});

test("another SQLite connection keeps its edits", async (t) => {
  const { databasePath, url, revision, patch } = await fixture(t);
  const oldTag = await revision();

  const purchase = { ...movement("purchase", "ubs", -500, "CHF", "payment"), counterparty: "Example Store" };
  const primary = statement("first", [purchase]);
  const overlapping = statement("overlap", [purchase]);
  const [withPerson, person] = savePerson(JSON.parse(JSON.stringify(ledger([primary, overlapping]))), "Example Person");
  const [data] = saveBusiness(withPerson, "Example Store");
  const key = allTransactions(data)[0].id;
  data.annotations = {
    [key]: { category: "expense:eating-out", cadence: "once", holiday: true, description: "My notes", payee: person },
  };
  data.dashboard = { desktop: [{ id: "monthly", width: "column" }, { id: "trips", width: "wide", expanded: true }], mobile: [] };

  const external = openSqlite(databasePath);
  try {
    assert.equal(external.save(0, data, ledgerFields), true);
    assert.equal(external.save(0, emptyLedger(), ledgerFields), false);
    assert.deepEqual(external.read()?.ledger, data);
  } finally {
    external.close();
  }

  assert.equal((await patch({}, oldTag)).status, 412);
  assert.deepEqual(await (await fetch(url)).json(), data);
});

test("a backup restored under a running server, with an older revision, is served and accepts writes", async (t) => {
  const { url, databasePath, patch } = await fixture(t);
  assert.equal((await patch({ categories: equipment.categories })).status, 204);
  const db = new DatabaseSync(databasePath);
  db.exec("UPDATE revision SET value = 0; DELETE FROM ledger_sections");
  db.close();
  assert.deepEqual(await (await fetch(url)).json(), emptyLedger());
  assert.equal((await patch({ categories: equipment.categories })).status, 204);
});

test("only the sign-in page, health check, and install files are reachable without a session", async (t) => {
  const { base, url, patch } = await fixture(t, { signIn: false });
  for (const path of ["/api/ledger", "/api/backup", "/assets/index.js", "/index.html"]) assert.equal((await fetch(base + path)).status, 401, path);
  assert.equal((await patch({}, "x")).status, 401);
  const page = await fetch(base + "/", { headers: { Accept: "text/html" }, redirect: "manual" });
  assert.equal(page.status, 303);
  assert.equal(page.headers.get("Location"), "/login");
  const login = await fetch(base + "/login");
  assert.match(await login.text(), /href="\/api\/login"/);
  assert.match(login.headers.get("Content-Security-Policy")!, /default-src 'none'/);
  assert.equal(login.headers.get("X-Frame-Options"), "DENY");
  assert.equal((await fetch(base + "/manifest.webmanifest")).status, 200);
  assert.equal((await fetch(base + "/api/health")).status, 204);
  for (const cookie of ["__Host-bogwrangler=", `__Host-bogwrangler=${"A".repeat(43)}`]) assert.equal((await fetch(url, { headers: { cookie } })).status, 401);
});

/** An OpenID Connect provider that signs in whoever `claims` says, and checks what the app sends it. */
async function provider(t: TestContext, claims: Record<string, unknown> = {}) {
  const challenges = new Map<string, URLSearchParams>();
  const issuer: string = await listen(t, createServer(async (request, response) => {
    const answer = (status: number, body: unknown) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    if (request.url === "/.well-known/openid-configuration") return answer(200, { issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token` });
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const form = new URLSearchParams(Buffer.concat(chunks).toString()), asked = challenges.get(form.get("code")!);
    challenges.delete(form.get("code")!);
    if (request.headers.authorization !== `Basic ${Buffer.from("bogwrangler:s%2Fcret").toString("base64")}` || form.get("grant_type") !== "authorization_code" ||
      form.get("redirect_uri") !== asked?.get("redirect_uri") || createHash("sha256").update(form.get("code_verifier")!).digest("base64url") !== asked?.get("code_challenge"))
      return answer(400, { error: "invalid_grant" });
    const token = { iss: issuer, aud: "bogwrangler", sub: "CgVhbGljZRIEbGRhcA", preferred_username: username, exp: Date.now() / 1000 + 300, ...claims };
    answer(200, { id_token: `e30.${Buffer.from(JSON.stringify(token)).toString("base64url")}.` });
  }));
  /** Follows the app's redirect as a browser would, and returns the query the provider sends it back with. */
  function authorize(address: string) {
    const { searchParams } = new URL(address), code = `code-${challenges.size}`;
    challenges.set(code, searchParams);
    return new URLSearchParams({ code, state: searchParams.get("state")! });
  }
  return { authorize, oidc: createOidc({ issuer, clientId: "bogwrangler", clientSecret: "s/cret" }) };
}

test("signing in goes through the provider, opens the user's ledger, and signing out ends the session", async (t) => {
  const { oidc, authorize } = await provider(t);
  const { base, url } = await fixture(t, { signIn: false, provider: oidc });
  const start = await fetch(base + "/api/login", { redirect: "manual" });
  assert.equal(start.status, 303);
  const address = new URL(start.headers.get("Location")!), pending = start.headers.get("Set-Cookie")!;
  assert.equal(address.pathname, "/authorize");
  assert.deepEqual(["response_type", "client_id", "scope", "code_challenge_method", "redirect_uri"].map((name) => address.searchParams.get(name)),
    ["code", "bogwrangler", "openid profile", "S256", `${base}/api/login/callback`]);
  assert.match(pending, /^__Host-bogwrangler-login=[\w-]{43}\.[\w-]{43}~\/; Max-Age=600; Path=\/; HttpOnly; SameSite=Lax; Secure$/);
  const callback = `${base}/api/login/callback?${authorize(address.href)}`;
  const back = (headers: Record<string, string>, to = callback) => fetch(to, { headers, redirect: "manual" });
  // Only the browser that started the sign-in can finish it.
  t.mock.method(console, "error", () => {});
  assert.equal((await back({})).headers.get("Location"), "/login?failed");
  const cookie = pending.split(";")[0];
  assert.equal((await back({ cookie }, `${base}/api/login/callback?code=x&state=other`)).headers.get("Location"), "/login?failed");
  const finished = await back({ cookie });
  assert.deepEqual([finished.status, finished.headers.get("Location")], [303, "/"]);
  const issued = finished.headers.get("Set-Cookie")!;
  assert.match(issued, /^__Host-bogwrangler=[\w-]{43}; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Lax; Secure$/);
  const session = issued.split(";")[0];
  assert.deepEqual(await (await fetch(base + "/api/session", { headers: { cookie: session } })).json(), { user: username, agents: [] });
  // Imports fetch exchange rates, which the app's policy must allow.
  const policy = (await fetch(base + "/", { headers: { cookie: session } })).headers.get("Content-Security-Policy")!;
  assert.ok(policy.split(";").find((part) => part.trim().startsWith("connect-src"))!.includes(ratesOrigin), policy);
  assert.equal((await fetch(base + "/login", { headers: { cookie: session }, redirect: "manual" })).status, 303);
  const signOut = (headers: Record<string, string>) => fetch(base + "/api/logout", { method: "POST", redirect: "manual", headers: { cookie: session, ...headers } });
  assert.equal((await signOut({ Origin: "https://untrusted.example" })).status, 403);
  const signedOut = await signOut({});
  assert.equal(signedOut.headers.get("Location"), "/login");
  assert.match(signedOut.headers.get("Set-Cookie")!, /^__Host-bogwrangler=; Max-Age=0;/);
  // A copy of the cookie is worthless too.
  assert.equal((await fetch(url, { headers: { cookie: session } })).status, 401);
  // The browser follows the redirect with the tab's header and no longer has the cookie.
  assert.equal((await fetch(base + "/login", { headers: { "X-Bogwrangler-User": username } })).status, 200);
});

test("a refused or foreign sign-in opens nothing, and can be repeated", async (t) => {
  t.mock.method(console, "error", () => {});
  const attempt = async (claims: Record<string, unknown>, change: (query: URLSearchParams) => void = () => {}) => {
    const { oidc, authorize } = await provider(t, claims);
    const { base } = await fixture(t, { signIn: false, provider: oidc });
    const start = await fetch(base + "/api/login", { redirect: "manual" });
    const query = authorize(start.headers.get("Location")!);
    change(query);
    const answer = await fetch(`${base}/api/login/callback?${query}`, { redirect: "manual", headers: { cookie: start.headers.get("Set-Cookie")!.split(";")[0] } });
    assert.ok(!answer.headers.getSetCookie().some((cookie) => cookie.startsWith("__Host-bogwrangler=")));
    return answer.headers.get("Location");
  };
  assert.equal(await attempt({}, (query) => { query.delete("code"); query.set("error", "access_denied"); }), "/login?failed");
  const { base } = await fixture(t, { signIn: false });
  assert.match(await (await fetch(`${base}/login?failed`)).text(), /Try again\.<\/p>\s*<a href="\/api\/login">/);
  for (const claims of [{ aud: "another-app" }, { iss: "https://evil.example" }, { exp: 1 }, { preferred_username: "../alice" }, { preferred_username: "" }, { preferred_username: undefined }])
    assert.equal(await attempt(claims), "/login?failed", JSON.stringify(claims));
  assert.equal(await attempt({}, (query) => query.set("code", "guessed")), "/login?failed");
  assert.throws(() => createOidc({ issuer: "http://login.example", clientId: "a", clientSecret: "b" }), /HTTPS/);
});

test("an unreachable provider fails the sign-in and nothing else, and is asked again", async (t) => {
  t.mock.method(console, "error", () => {});
  const { oidc } = await provider(t);
  const { base, url, cookie, signed } = await fixture(t, { provider: oidc });
  let online = false;
  signed!.fetch.mock.mockImplementation(async (input, init) => { if (!online) throw new TypeError("offline"); return realFetch(input, init); });
  const signIn = async () => (await realFetch(base + "/api/login", { redirect: "manual" })).headers.get("Location")!;
  assert.equal(await signIn(), "/login?failed");
  assert.equal((await realFetch(url, { headers: { cookie } })).status, 200);
  online = true;
  assert.match(await signIn(), /\/authorize\?/);
});

test("each user signs in to their own ledger", async (t) => {
  const { base, url, patch, signed, cookieOf } = await fixture(t);
  assert.equal((await patch({ categories: equipment.categories })).status, 204);
  assert.deepEqual(await (await fetch(base + "/api/session")).json(), { user: username, agents: [] });
  const bob = cookieOf("bob");
  assert.deepEqual(await (await realFetch(url, { headers: { cookie: bob } })).json(), emptyLedger());
  assert.deepEqual(await (await realFetch(base + "/api/session", { headers: { cookie: bob } })).json(), { user: "bob", agents: [] });

  // Another tab signs in while the first has an unsaved edit. A 412 retry must never apply it to Bob.
  await loadLedger();
  signed!.fetch.mock.mockImplementation((input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("Cookie", bob);
    return realFetch(new URL(String(input), base), { ...init, headers });
  });
  await assert.rejects(updateLedger(current => savePerson(current, "Example Person")[0]), /Sign in to continue/);
  assert.deepEqual(await (await realFetch(url, { headers: { cookie: bob } })).json(), emptyLedger());
});

test("sessions and agents end 30 days after the last sign-in, and the database shows only the tokens that Settings shows", async (t) => {
  const { auth, authPath } = await fixture(t, { signIn: false });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const days = (count: number) => t.mock.timers.tick(count * 86400 * 1000);
  const cookie = () => auth.signIn(username).split(";")[0];
  const first = cookie(), token = auth.newAgentToken(username, "codex"), bearer = `Bearer ${token}`, { access, refresh } = auth.allowClient(username, "client", "Codex");
  assert.deepEqual([auth.session(first), auth.agent(bearer), auth.agent(`Bearer ${access}`)], [username, username, username]);
  for (const wrong of ["", "Bearer ", `Bearer ${token}x`, `Basic ${token}`, `Bearer ${first.split("=")[1]}`, `Bearer ${refresh}`]) assert.equal(auth.agent(wrong), undefined, wrong);
  assert.equal(auth.session(`__Host-bogwrangler=${token}`), undefined);
  const stored = await readFile(authPath, "latin1");
  assert.deepEqual([token, access, refresh, first.split("=")[1]].map((secret) => stored.includes(secret)), [true, false, false, false]);
  days(29);
  assert.equal(auth.session(first), username);
  const renewed = auth.refresh(refresh)!;
  days(2);
  assert.deepEqual([auth.session(first), auth.agent(bearer), auth.refresh(renewed.refresh)], [undefined, undefined, undefined]);
  // Signing in again brings the agents back, but not the old session.
  const second = cookie();
  assert.deepEqual([auth.session(first), auth.agent(bearer), auth.session(second)], [undefined, username, username]);
  assert.ok(auth.refresh(renewed.refresh));
});

test("an access token lasts an hour, a used refresh token a minute, and an agent unused for 30 days is forgotten", async (t) => {
  const { auth } = await fixture(t, { signIn: false });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  auth.signIn(username);
  const first = auth.allowClient(username, "client", "Claude Code (bogwrangler)");
  const works = (token: string) => auth.agent(`Bearer ${token}`) === username;
  t.mock.timers.tick(3599 * 1000);
  assert.ok(works(first.access));
  const second = auth.refresh(first.refresh)!;
  t.mock.timers.tick(30 * 1000);
  // Another process of the same agent, or a client whose answer got lost.
  const third = auth.refresh(first.refresh)!;
  assert.deepEqual([first, second, third].map(({ access }) => works(access)), [false, true, true]);
  t.mock.timers.tick(31 * 1000);
  assert.equal(auth.refresh(first.refresh), undefined);
  assert.deepEqual(auth.connections(username).map(({ agent, name }) => [agent, name]), [["claude-code", "Claude Code (bogwrangler)"]]);
  t.mock.timers.tick(31 * 86400 * 1000);
  auth.signIn(username);
  assert.deepEqual(auth.connections(username), []);
});

test("Settings shows each agent's token again, a new one ends the one before, and it opens the MCP endpoint only", async (t) => {
  t.mock.method(console, "error", () => {});
  const { base, cookieOf } = await fixture(t);
  const change = async (path: string, method = "POST") => (await fetch(`${base}/api/agents/${path}`, { method })).json();
  const asAgent = async (token: string, path = "/mcp", method = "POST") => (await realFetch(base + path, { method, headers: { Authorization: `Bearer ${token}` } })).status;
  const tokenOf = (agents: Connection[], agent: string) => agents.find((connection) => connection.agent === agent)!.token!;
  const first = tokenOf(await change("claude-code"), "claude-code");
  assert.notEqual(await asAgent(first), 401);
  const codex = tokenOf(await change("codex"), "codex"), shown = async () => (await (await fetch(base + "/api/session")).json()).agents as Connection[];
  assert.deepEqual([tokenOf(await shown(), "claude-code"), tokenOf(await shown(), "codex")], [first, codex]);
  const second = tokenOf(await change("claude-code"), "claude-code");
  assert.equal(await asAgent(first), 401);
  for (const token of [second, codex]) assert.notEqual(await asAgent(token), 401);
  assert.equal((await fetch(base + "/api/agents/unknown", { method: "POST" })).status, 404);
  for (const [path, method] of [["/api/ledger", "GET"], ["/api/backup", "GET"], ["/api/agents/codex", "POST"]]) assert.equal(await asAgent(second, path, method), 401, path);
  // Another user can't end it.
  const { id } = (await shown()).find(({ agent }) => agent === "codex")!;
  await realFetch(`${base}/api/agents/${id}`, { method: "DELETE", headers: { cookie: cookieOf("bob") } });
  assert.notEqual(await asAgent(codex), 401);
  assert.deepEqual((await change(id, "DELETE")).map(({ agent }: Connection) => agent), ["claude-code"]);
  assert.equal(await asAgent(codex), 401);
});

/** What an agent does to sign in, up to the address of the page that asks the user. */
async function agentSignIn(base: string, name = "Codex", redirect = "http://127.0.0.1:5555/callback") {
  const verifier = "v".repeat(43), post = (path: string, body: BodyInit) => realFetch(base + path, { method: "POST", body });
  const { client_id: client } = await (await post("/api/oauth/register", JSON.stringify({ client_name: name, redirect_uris: [redirect] }))).json();
  const query = (change: Record<string, string> = {}) => `${base}/api/oauth/authorize?${new URLSearchParams({
    response_type: "code", client_id: client, redirect_uri: redirect, state: "s&1", resource: `${base}/mcp`,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", ...change,
  })}`;
  const token = (form: Record<string, string>) => post("/api/oauth/token", new URLSearchParams(form));
  const exchange = (code: string, change: Record<string, string> = {}) =>
    token({ grant_type: "authorization_code", code, client_id: client, redirect_uri: redirect, code_verifier: verifier, ...change });
  return { client, query, token, exchange };
}
const answerOf = (response: Response) => new URL(response.headers.get("Location")!).searchParams;

test("an agent finds the sign-in, the user allows it, and it gets tokens that it can renew", async (t) => {
  t.mock.method(console, "error", () => {});
  const { base, cookie } = await fixture(t);
  const refused = await realFetch(base + "/mcp", { method: "POST" });
  const found = /^Bearer resource_metadata="([^"]+)"$/.exec(refused.headers.get("WWW-Authenticate")!)![1];
  const { resource, authorization_servers: [issuer] } = await (await realFetch(found)).json();
  assert.deepEqual([refused.status, resource, issuer], [401, `${base}/mcp`, base]);
  const server = await (await realFetch(`${issuer}/.well-known/oauth-authorization-server`)).json();
  assert.deepEqual([server.issuer, server.code_challenge_methods_supported, server.token_endpoint_auth_methods_supported], [base, ["S256"], ["none"]]);
  assert.deepEqual([server.registration_endpoint, server.authorization_endpoint, server.token_endpoint], ["register", "authorize", "token"].map((name) => `${base}/api/oauth/${name}`));

  const agent = await agentSignIn(base, "<b>Codex</b>");
  const page = await realFetch(agent.query(), { headers: { cookie } }), html = await page.text();
  assert.match(html, /<strong>&lt;b&gt;Codex&lt;\/b&gt;<\/strong> wants to read and change the ledger of <strong>alice<\/strong>[\s\S]*a program on this computer, at 127\.0\.0\.1:5555/);
  assert.match(page.headers.get("Content-Security-Policy")!, /default-src 'none'.*frame-ancestors 'none'/);
  const decide = (allow: string, headers = {}) =>
    realFetch(agent.query(), { method: "POST", redirect: "manual", headers: { cookie, ...headers }, body: new URLSearchParams({ allow }) });
  assert.equal((await decide("yes", { Origin: "https://untrusted.example" })).status, 403);
  const cancelled = answerOf(await decide("no"));
  assert.deepEqual([cancelled.get("error"), cancelled.get("code")], ["access_denied", null]);

  const answer = answerOf(await decide("yes")), code = answer.get("code")!;
  assert.deepEqual([answer.get("state"), answer.get("iss")], ["s&1", base]);
  const tokens = await (await agent.exchange(code)).json();
  assert.deepEqual([tokens.token_type, tokens.expires_in], ["Bearer", 3600]);
  const asAgent = async (token: string, path = "/mcp") => (await realFetch(base + path, { method: path === "/mcp" ? "POST" : "GET", headers: { Authorization: `Bearer ${token}` } })).status;
  assert.notEqual(await asAgent(tokens.access_token), 401);
  for (const [token, path] of [[tokens.access_token, "/api/ledger"], [tokens.refresh_token, "/mcp"]]) assert.equal(await asAgent(token, path), 401);
  // A code works once.
  assert.equal((await (await agent.exchange(code)).json()).error, "invalid_grant");
  const renewed = await (await agent.token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token })).json();
  assert.notEqual(await asAgent(renewed.access_token), 401);
  const shown = async () => (await (await fetch(base + "/api/session")).json()).agents as Connection[];
  const [connection, ...others] = await shown();
  assert.deepEqual([connection.name, connection.token, others.length], ["<b>Codex</b>", undefined, 0]);
  assert.ok(connection.used);
  // The same agent replaces its own connection.
  await agent.exchange(answerOf(await decide("yes")).get("code")!);
  assert.equal((await shown()).length, 1);
  assert.equal(await asAgent(renewed.access_token), 401);
});

test("an agent's sign-in goes through the provider and returns to the question, and nowhere else", async (t) => {
  const { oidc, authorize } = await provider(t);
  const { base } = await fixture(t, { signIn: false, provider: oidc });
  const go = (address: string, headers = {}) => fetch(new URL(address, base), { redirect: "manual", headers });
  const signIn = async (address: string) => {
    const start = await go(address);
    return (await go(`/api/login/callback?${authorize(start.headers.get("Location")!)}`, { cookie: start.headers.get("Set-Cookie")!.split(";")[0] })).headers.get("Location")!;
  };
  const question = (await agentSignIn(base)).query(), login = (await go(question)).headers.get("Location")!;
  assert.match(login, /^\/api\/login\?/);
  assert.deepEqual(new URL(await signIn(login), base).href, question);
  assert.equal(await signIn("/api/login"), "/");
  assert.equal(await signIn("/api/login?authorize=https://evil.example"), "/api/oauth/authorize?https%3A%2F%2Fevil.example=");
});

test("an agent can't register an unsafe address, answer elsewhere, or skip a check", async (t) => {
  const { base, cookie } = await fixture(t);
  const register = async (metadata: unknown) => {
    const response = await realFetch(base + "/api/oauth/register", { method: "POST", body: JSON.stringify(metadata) });
    return [response.status, (await response.json()).error];
  };
  for (const uri of ["http://evil.example/callback", "javascript:alert(1)", "https://a.example/#x", "http://localhost.evil.example/", "myapp://callback", "", 1])
    assert.deepEqual(await register({ client_name: "Codex", redirect_uris: [uri] }), [400, "invalid_redirect_uri"], String(uri));
  assert.deepEqual(await register({ client_name: "x".repeat(101), redirect_uris: ["https://a.example/"] }), [400, "invalid_client_metadata"]);
  assert.deepEqual(await register([]), [400, "invalid_redirect_uri"]);

  const agent = await agentSignIn(base), ask = (change: Record<string, string>) => realFetch(agent.query(change), { headers: { cookie }, redirect: "manual" });
  // Without a registered address there is nowhere to send an error.
  for (const change of [{ redirect_uri: "https://evil.example/callback" }, { redirect_uri: "http://127.0.0.1:5555/other" }, { redirect_uri: "http://localhost:5555/callback" }, { client_id: "made-up" }, { client_id: "" }] as Record<string, string>[]) {
    const response = await ask(change);
    assert.deepEqual([response.status, response.headers.get("Location")], [400, null], JSON.stringify(change));
  }
  for (const [change, error] of [[{ code_challenge: "" }, "invalid_request"], [{ code_challenge_method: "plain" }, "invalid_request"], [{ response_type: "token" }, "unsupported_response_type"], [{ resource: "https://other.example/mcp" }, "invalid_target"]] as const)
    assert.equal(answerOf(await ask(change)).get("error"), error, JSON.stringify(change));
  // A program on this computer listens on another port each time.
  assert.equal((await ask({ redirect_uri: "http://127.0.0.1:6666/callback" })).status, 200);

  const code = async () => answerOf(await realFetch(agent.query(), { method: "POST", redirect: "manual", headers: { cookie }, body: "allow=yes" })).get("code")!;
  for (const change of [{ code_verifier: "w".repeat(43) }, { client_id: (await agentSignIn(base, "Claude")).client }, { redirect_uri: "http://127.0.0.1:6666/callback" }, { code: "guessed" }] as Record<string, string>[]) {
    const response = await agent.exchange(await code(), change);
    assert.deepEqual([response.status, (await response.json()).error], [400, "invalid_grant"], JSON.stringify(change));
  }
  assert.equal((await (await agent.token({ grant_type: "password" })).json()).error, "unsupported_grant_type");
  assert.equal((await (await agent.token({ grant_type: "refresh_token", refresh_token: "guessed" })).json()).error, "invalid_grant");
});

test("a development server belongs to one user without a sign-in, and still refuses other sites", async (t) => {
  t.mock.method(console, "error", () => {});
  const { base, url } = await fixture(t, { signIn: false, devUser: "demo" });
  assert.deepEqual(await (await fetch(base + "/api/session")).json(), { user: "demo", agents: [] });
  assert.equal((await fetch(url)).status, 200);
  assert.notEqual((await fetch(base + "/mcp", { method: "POST" })).status, 401);
  assert.equal((await fetch(base + "/mcp", { method: "POST", headers: { Origin: "https://evil.example" } })).status, 403);
  assert.equal((await fetch(base + "/login", { redirect: "manual" })).headers.get("Location"), "/");
});

test("the server starts only with a provider, or as a development server without one", async () => {
  const provider = { PUBLIC_URL: "https://finance.example", OIDC_ISSUER: "https://login.example", OIDC_CLIENT_ID: "a", OIDC_CLIENT_SECRET: "b" };
  const { OIDC_CLIENT_SECRET: _, ...incomplete } = provider;
  const refused = (stderr: RegExp, args: string[], env: Record<string, string>) =>
    assert.rejects(promisify(execFile)(process.execPath, ["--import", "tsx", "scripts/server.ts", ...args], { env: { PATH: process.env.PATH, ...env } }), { code: 1, stderr });
  await Promise.all([
    refused(/Set PUBLIC_URL/, [], {}),
    refused(/Set PUBLIC_URL/, [], incomplete),
    refused(/turns sign-in off/, ["--dev-user", "demo"], provider),
    refused(/start with https/, [], { ...provider, PUBLIC_URL: "finance.example" }),
    refused(/start with https/, ["--dev-user", "demo"], { PUBLIC_URL: "http://finance.example" }),
    refused(/Use lowercase letters/, ["--dev-user", "../demo"], {}),
  ]);
});

test("a downloaded backup restores the whole ledger into another account, and a wrong file changes nothing", async (t) => {
  const { base, url, databasePath, ledgerPath, staticRoot, authPath, openStore, cookieOf, patch, revision } = await fixture(t);
  const bytes = Buffer.from("Date;Amount\n"), id = createHash("sha256").update(bytes).digest("hex");
  assert.equal((await patch({ sources: ledger([statement("first", [movement("a", "bank", -100, "EUR")])]).sources })).status, 204);
  assert.equal((await patch({ sources: ledger([statement(id, [movement("b", "bank", -200, "EUR")])]).sources, categories: equipment.categories })).status, 204);
  const store = openStore(username);
  store.saveFile(id, bytes);
  store.saveBanks({ app: { id: "app", key: "SECRET" }, pending: {}, connections: {} });
  store.close();
  const saved = await (await fetch(url)).json();
  const download = await fetch(base + "/api/backup");
  assert.match(download.headers.get("Content-Disposition")!, /^attachment; filename="bogwrangler-\d{4}-\d\d-\d\d\.sqlite"$/);
  const backup = Buffer.from(await download.arrayBuffer());

  assert.equal((await realFetch(base + "/api/backup")).status, 401);
  const asBob = (path: string, init: RequestInit = {}) => realFetch(base + path, { ...init, headers: { cookie: bob } });
  const bob = cookieOf("bob");
  assert.deepEqual(await (await asBob("/api/ledger")).json(), emptyLedger());
  assert.equal((await asBob("/api/backup", { method: "PUT", body: backup })).status, 204);
  assert.deepEqual(await (await asBob("/api/ledger")).json(), saved);
  assert.deepEqual(Buffer.from(await (await asBob(`/api/files/${id}`)).arrayBuffer()), bytes);
  const copy = openStore("bob");
  t.after(() => copy.close());
  assert.equal(copy.banks()!.app!.key, "SECRET");

  // Moving to a new server, where nobody has opened a ledger yet.
  const newAuth = openAuth(join(staticRoot, "..", "new", "auth.sqlite"));
  const moved = await listen(t, createAppServer({ ledgerPath: (user) => join(staticRoot, "..", "new", "users", user, "ledger.sqlite"), staticRoot, auth: newAuth }));
  const headers = { cookie: newAuth.signIn("carol").split(";")[0] };
  assert.equal((await realFetch(moved + "/api/backup", { method: "PUT", body: backup, headers })).status, 204);
  assert.deepEqual(await (await realFetch(moved + "/api/ledger", { headers })).json(), saved);

  t.mock.method(console, "error", () => {});
  const before = await revision();
  const old = join(staticRoot, "..", "old.sqlite");
  await writeFile(old, backup);
  const db = new DatabaseSync(old);
  db.exec("INSERT INTO ledger_sections VALUES ('connections', '{}')");
  db.close();
  for (const body of [await readFile(old), Buffer.from("not a database"), Buffer.alloc(0), await readFile(authPath), backup.subarray(0, backup.length / 2)])
    assert.equal((await fetch(base + "/api/backup", { method: "PUT", body: new Uint8Array(body) })).status, 422);
  assert.equal(await revision(), before);
  // The ledger a restore replaces stays on the server, and nothing else is left behind.
  assert.deepEqual(await readdir(join(databasePath, "..")), ["ledger.sqlite"]);
  assert.deepEqual((await readdir(join(ledgerPath("bob"), ".."))).sort(), ["backups", "ledger.sqlite"]);
  assert.equal((await readdir(join(ledgerPath("bob"), "..", "backups"))).length, 1);
});

test("a backup replaces a ledger that the server can't read or open, and the old file is kept", async (t) => {
  const { base, url, databasePath, ledgerPath, staticRoot, authPath, cookieOf, patch } = await fixture(t);
  assert.equal((await patch({ categories: equipment.categories })).status, 204);
  const saved = await (await fetch(url)).json(), backup = new Uint8Array(await (await fetch(base + "/api/backup")).arrayBuffer());
  const bob = { cookie: cookieOf("bob") }, [{ token }] = await (await fetch(base + "/api/agents/codex", { method: "POST" })).json();
  t.mock.method(console, "error", () => {});
  const db = new DatabaseSync(databasePath);
  db.exec("UPDATE ledger_sections SET data = '[]' WHERE name = 'annotations'");
  db.close();
  const unreadable = await readFile(databasePath), damaged = Buffer.from(unreadable).fill(0xff, 4096);
  for (const file of [unreadable, damaged, Buffer.from("not a database".repeat(100))]) {
    await writeFile(databasePath, file);
    const server = await listen(t, createAppServer({ ledgerPath, staticRoot, auth: openAuth(authPath) }));
    const answer = await fetch(server + "/api/ledger");
    assert.equal(answer.status, 500);
    assert.match((await answer.json()).error, /^Your ledger can't be read\. Restore a backup under Settings/);
    const agent = await fetch(server + "/mcp", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: "{}" });
    assert.match((await agent.json()).error, /^Your ledger can't be read\./);
    assert.equal((await realFetch(server + "/api/ledger", { headers: bob })).status, 200, "the other ledgers still open");
    assert.equal((await fetch(server + "/api/backup", { method: "PUT", body: "not a backup" })).status, 422);
    assert.deepEqual(await readFile(databasePath), file, "a wrong file changes nothing");
    assert.equal((await fetch(server + "/api/backup", { method: "PUT", body: backup })).status, 204);
    assert.deepEqual(await (await fetch(server + "/api/ledger")).json(), saved);
    const backups = join(databasePath, "..", "backups"), [kept] = (await readdir(backups)).sort().slice(-1);
    assert.deepEqual(await readFile(join(backups, kept)), file);
    assert.equal((await stat(databasePath)).mode & 0o777, 0o600);
  }
});

test("map files are served in byte ranges to signed-in clients only", async (t) => {
  const { base, cookieOf } = await fixture(t, { signIn: false });
  const file = base + "/maps/basemap.pmtiles";
  assert.equal((await fetch(file)).status, 401);
  signedIn(t, base, cookieOf(username));
  const get = (range?: string, method = "GET") => fetch(file, { method, headers: range ? { Range: range } : {} });
  const part = await get("bytes=10-19");
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("Content-Range"), "bytes 10-19/1000");
  assert.equal(part.headers.get("Accept-Ranges"), "bytes");
  assert.deepEqual([...new Uint8Array(await part.arrayBuffer())], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  // The tile reader checks that the file has not changed between ranges.
  assert.equal((await get("bytes=0-0")).headers.get("ETag"), part.headers.get("ETag"));
  assert.equal((await get("bytes=990-")).headers.get("Content-Range"), "bytes 990-999/1000");
  const tail = await get("bytes=-5");
  assert.equal(tail.headers.get("Content-Range"), "bytes 995-999/1000");
  assert.equal((await tail.arrayBuffer()).byteLength, 5);
  const beyond = await get("bytes=2000-");
  assert.equal(beyond.status, 416);
  assert.equal(beyond.headers.get("Content-Range"), "bytes */1000");
  const head = await get(undefined, "HEAD");
  assert.deepEqual([head.status, head.headers.get("Content-Length")], [200, "1000"]);
  const whole = await get();
  assert.equal((await whole.arrayBuffer()).byteLength, 1000);
  assert.equal(whole.headers.get("Content-Encoding"), null);
  for (const path of ["/maps/missing.pmtiles", "/maps/%2e%2e/auth.sqlite", "/maps/..%2fauth.sqlite"])
    assert.equal((await fetch(base + path)).status, 404, path);
});

test("undo takes the last import out again, keeps the decision on a transfer it takes apart, and refuses to orphan a refund", async (t) => {
  await fixture(t);
  const add = (...files: Parameters<typeof blob>) => updateLedger((current) => withRates(previewImport(current, [blob(...files)]).ledger));
  await assert.rejects(updateLedger((current) => undoImport(current)), /no import to undo/);
  const first = await add(statement("first", [movement("out", "bank", -100, "EUR")]));
  const both = await add(statement("second", [movement("in", "savings", 100, "EUR")]));
  await updateLedger((current) => ({ ...current, repayments: { a: { type: "refund", receipt: "in", expense: "out", amount: 100, settled: 100 } } }));
  await assert.rejects(updateLedger((current) => undoImport(current)), /Undoing the last import would break edits/);
  await updateLedger((current) => ({ ...current, repayments: {}, transfers: { a: { debitId: "out", creditId: "in", decision: "confirmed" } } }));
  const undone = await updateLedger((current) => undoImport(current, both.sources.imports[1].added));
  assert.deepEqual(undone.sources, first.sources);
  assert.deepEqual([undone.transfers.a.decision, internalTransactionIds(undone).size], ["confirmed", 0]);
  await assert.rejects(updateLedger((current) => undoImport(current, both.sources.imports[1].added)), /Another device changed the imports/);
});

/** A Revolut export of one purchase, whose name holds the days it covers. */
const revolutFile = (month: string, shop: string) => new File([`Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance
Card Payment,Current,${month}-03 10:00:00,${month}-04 11:00:00,${shop},-7.50,0.00,CHF,COMPLETED,492.50
`], `account-statement_${month}-01_${month}-28_en-us_x.csv`);

test("the browser reviews a statement, imports it with its drafted labels and original, and can send it again", async (t) => {
  const { base } = await fixture(t);
  const file = revolutFile("2026-01", "Bakery");
  await assert.rejects(readStatement(new File(["not a statement"], "notes.csv")), /format not recognized/);
  const review = previewImport(await loadLedger(), [(await readStatement(file))!]);
  const [{ id: payment }] = review.newTransactions, [id] = Object.keys(review.ledger.sources.documents);
  assert.deepEqual(allTransactions(await loadLedger()), [], "a review saves nothing");
  const draft = { annotations: { [payment]: { category: "expense:groceries", cadence: "once" as const, tripId: "trip:1" } }, trips: { "trip:1": "Lakes" } };
  const { ledger: saved, skipped } = await saveImport([file], draft);
  assert.deepEqual([saved.annotations[payment], saved.trips, skipped], [draft.annotations[payment], draft.trips, 0]);
  const download = await fetch(`${base}/api/files/${id}`);
  assert.match(download.headers.get("Content-Disposition")!, /^attachment; filename\*=UTF-8''Revolut%20CHF/);
  assert.equal(await download.text(), await file.text());
  await assert.rejects(readStatement(file), /already imported/);
  // The answer to a save can get lost, and the user then saves again.
  assert.deepEqual((await saveImport([file], draft)).ledger, saved);
  await updateLedger((current) => undoImport(current));
  assert.deepEqual(await loadFileIds(), []);
});

test("a file imported before without its original only adds the original", async (t) => {
  const { patch } = await fixture(t);
  const file = revolutFile("2026-01", "Bakery"), { sources } = previewImport(await loadLedger(), [(await readStatement(file))!]).ledger;
  assert.equal((await patch({ sources, rates: withRates({ ...emptyLedger(), sources }).rates })).status, 204);
  assert.equal(await readStatement(file), undefined);
  assert.deepEqual(await loadFileIds(), Object.keys(sources.documents));
});

test("an import that another save overtakes keeps both, and its original", async (t) => {
  let overtake: (() => Promise<unknown>) | undefined;
  await fixture(t, { loadRates: async (ledger) => {
    const save = overtake;
    overtake = undefined;
    await save?.();
    return withRates(ledger);
  } });
  await loadLedger();
  overtake = () => saveImport([revolutFile("2026-02", "Florist")], {});
  const { ledger: saved } = await saveImport([revolutFile("2026-01", "Bakery")], {});
  assert.deepEqual(allTransactions(saved).map(({ description }) => description).sort(), ["Bakery", "Florist"]);
  assert.deepEqual((await loadFileIds()).sort(), Object.keys(saved.sources.documents).sort());
});

test("the originals of replaced files stay for exactly five imports", async (t) => {
  const { base, openStore } = await fixture(t);
  await loadLedger();
  const store = openStore(username);
  t.after(() => store.close());
  const id = (n: number) => createHash("sha256").update(String(n)).digest("hex");
  const files = async () => (await fetch(base + "/api/files")).json();
  // Each file covers the days of the one before, so it replaces it.
  const replace = async (n: number) => {
    const file = blob(statement(id(n), [movement("a", "bank", -100, "EUR")]));
    file.documents[id(n)].generated = `2026-02-0${n + 1}`;
    await updateLedger((current) => withRates(previewImport(current, [file]).ledger));
    store.saveFile(id(n), new TextEncoder().encode(String(n)));
  };
  for (let n = 0; n <= 5; n++) await replace(n);
  assert.deepEqual((await files()).sort(), [0, 1, 2, 3, 4, 5].map(id).sort());
  await replace(6);
  assert.deepEqual((await files()).sort(), [1, 2, 3, 4, 5, 6].map(id).sort());
  for (let n = 5; n >= 1; n--) assert.deepEqual(Object.keys((await updateLedger((current) => undoImport(current))).sources.documents), [id(n)]);
  assert.deepEqual(await files(), [id(1)]);
  assert.equal(await (await fetch(`${base}/api/files/${id(1)}`)).text(), "1");
});

test("a bank login returns without the session cookie, finishes with it, and keeps its secrets out of the ledger", async (t) => {
  const { base, url, openStore, patch } = await fixture(t);
  const [known, personId] = savePerson(emptyLedger(), "Alice Example");
  assert.equal((await patch({ payees: known.payees })).status, 204);
  const send = globalThis.fetch;
  let state = "", fetches = 0;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const target = new URL(String(input), base);
    if (target.hostname !== "api.enablebanking.com") return send(input, init);
    if (target.pathname.endsWith("/transactions")) fetches++;
    assert.match(new Headers(init.headers).get("Authorization")!, /^Bearer \S+\.\S+\.\S+$/);
    if (target.pathname === "/application") return Response.json({ environment: "PRODUCTION", active: true, redirect_urls: ["https://finance.example.ts.net/api/banks/callback"] });
    if (target.pathname === "/auth") return state = JSON.parse(String(init.body)).state, Response.json({ url: "https://bank.example/" });
    if (target.pathname === "/sessions") return Response.json({ session_id: "session-secret", accounts: [{ uid: "a", account_id: {} }], access: { valid_until: "2099-01-01T00:00:00Z" } });
    if (target.pathname.endsWith("/balances")) return Response.json({ balances: [] });
    return Response.json({ transactions: [{ entry_reference: "CODE1", transaction_amount: { currency: "EUR", amount: "12.00" }, credit_debit_indicator: "DBIT",
      status: "BOOK", transaction_date: "2026-01-05", creditor: { name: "Alice Example" } }] });
  });
  const act = (action: string, body: unknown, headers = {}) => fetch(`${base}/api/banks/${action}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  assert.equal((await realFetch(base + "/api/banks")).status, 401);
  assert.equal((await realFetch(base + "/api/banks/connect", { method: "POST" })).status, 401);
  assert.equal((await act("connect", { bank: "paypal" }, { Origin: "https://evil.example" })).status, 403);
  const refused = await act("connect", { bank: "paypal" });
  assert.deepEqual([refused.status, (await refused.json()).error], [422, "Set up Enable Banking first."]);
  assert.equal((await act("setup", { name: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.pem", key })).status, 200);
  assert.equal((await (await act("connect", { bank: "paypal" })).json()).url, "https://bank.example/");
  const page = await realFetch(`${base}/api/banks/callback?code=code&state=${state}`);
  assert.equal(page.status, 200);
  assert.ok(!(await page.text()).includes(state));
  assert.equal((await act("finish", { address: `?code=code&state=${state}` })).status, 200);

  let status;
  do status = await (await fetch(base + "/api/banks")).json(); while (status.logins.paypal.fetching);
  const saved = await (await fetch(url)).text();
  // New payments get the known people they name and the rates they need, as an import's do.
  const fetched: Ledger = JSON.parse(saved);
  assert.equal(allTransactions(fetched).length, 1);
  assert.deepEqual(fetched.rates, withRates(fetched).rates);
  assert.equal(personFor(fetched, allTransactions(fetched)[0]), personId);
  for (const text of [saved, JSON.stringify(status)]) assert.doesNotMatch(text, /PRIVATE KEY|session-secret/);
  assert.deepEqual(fetched.sources.imports, [], "a fetch is no import to undo");
  const store = openStore(username);
  t.after(() => store.close());
  const kept = store.banks()!;
  assert.match(kept.app!.key, /PRIVATE KEY/);
  // Opening the app starts the next fetch, once the last one is long enough ago.
  await fetch(url);
  assert.equal(fetches, 1);
  delete kept.connections.paypal!.asked;
  store.saveBanks(kept);
  await fetch(url);
  assert.equal(fetches, 2);
});
