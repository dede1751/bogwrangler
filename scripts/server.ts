import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { readFile, stat } from "node:fs/promises";
import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, constants, gunzip, gzip } from "node:zlib";
import { validateLedger } from "../src/core/ledger-state";
import { labelImport } from "../src/core/imports";
import { isFeed, withFeeds, type Blob } from "../src/core/sources";
import { allTransactions } from "../src/core/ledger";
import { categoryIndex, payeeFor, resolveAnnotation } from "../src/core/categories";
import { bankReturn } from "../src/core/banks";
import { ratesOrigin, withRates } from "../src/core/fx";
import { isRecord, type Ledger } from "../src/core/model";
import { ledgerFields, openSqlite, type LedgerField, type LedgerStore } from "./ledger-store";
import { bankAction, BankError, callbackPath, createBanks } from "./banks";
import { agentToken, createAuth, installFiles, parseUsers, type AuthOptions } from "./auth";
import { agentPath, createAgent, uploadPath, type Agent } from "./mcp";

const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml",
  ".png": "image/png", ".webmanifest": "application/manifest+json", ".pmtiles": "application/vnd.pmtiles", ".pbf": "application/x-protobuf",
};

const maxBodyBytes = 64 * 1024 * 1024;
/** A file under `root` for a URL path, or undefined when the path leaves it or cannot be decoded. */
function fileIn(root: string, pathname: string) {
  try {
    const filename = resolve(root, `.${decodeURIComponent(pathname)}`);
    return filename.startsWith(root + sep) ? filename : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Sends a map file whole or as one byte range. Tile files run to hundreds of megabytes and the globe reads them a range
 * at a time, so they are streamed and never compressed.
 */
function sendRange(request: IncomingMessage, response: ServerResponse, filename: string, size: number, modified: number) {
  const headers = { "Content-Type": contentTypes[extname(filename)] ?? "application/octet-stream", "Accept-Ranges": "bytes", ETag: `"${size}-${modified}"`, "Cache-Control": "private, max-age=86400" };
  // "bytes=a-b", "bytes=a-", or the last n bytes as "bytes=-n".
  const [, from, to] = request.headers.range?.match(/^bytes=(\d*)-(\d*)$/) ?? [];
  let [start, end] = [0, size - 1];
  if (from || to) {
    [start, end] = from ? [Number(from), to ? Math.min(Number(to), size - 1) : size - 1] : [Math.max(0, size - Number(to)), size - 1];
    if (start > end) return response.writeHead(416, { ...headers, "Content-Range": `bytes */${size}` }).end();
    response.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1 });
  } else response.writeHead(200, { ...headers, "Content-Length": size });
  if (request.method === "HEAD" || !size) return response.end();
  createReadStream(filename, { start, end }).on("error", () => response.destroy()).pipe(response);
}

// The app's code holds no ledger data, but only the install files and the service worker load before signing in, since
// browsers may fetch them without the session cookie.
const publicFiles = new Set([...installFiles, "/sw.js"]);
// Exchange rates are the only data the browser fetches from elsewhere.
const appPolicy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
  `connect-src 'self' ${ratesOrigin}; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
const loginPolicy = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

function loginPage(error: string | null) {
  const message = error === "limited" ? "Too many attempts. Try again in a few minutes." : error ? "Wrong username or password." : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#375e45"><title>Sign in · bogwrangler</title><link rel="icon" href="/icon.svg">
<style>
  /* The app's colours, controls and radii, following the system's theme. */
  :root { color-scheme: light dark; --accent: light-dark(#375e45, #abc99c); --surface: light-dark(#fcfdf8, #1f2a22); font: 15px system-ui, sans-serif; background: light-dark(#eef2e9, #161e18); color: light-dark(#29372a, #e4eadb); }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; box-sizing: border-box; }
  form { width: min(340px, 100%); display: grid; gap: 14px; padding: 24px; border-radius: 12px; background: var(--surface); border: 1px solid light-dark(#d8e0d4, #405043); box-sizing: border-box; }
  h1 { margin: 0 0 4px; font-size: 22px; font-weight: 600; } label { display: grid; gap: 6px; font-size: 13px; font-weight: 500; }
  input, button { font: inherit; font-size: 16px; min-height: 44px; padding: 10px 12px; border-radius: 8px; border: 1px solid light-dark(#788a73, #758872); background: var(--surface); color: inherit; box-sizing: border-box; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  /* Leaves the button above a phone's keyboard. */
  @media (max-width: 600px) { body { place-items: start center; } }
  button { font-weight: 600; border-color: var(--accent); background: var(--accent); color: light-dark(#fcfdf8, #182112); cursor: pointer; }
  p { margin: 0; color: light-dark(#9e493d, #efaa93); font-size: 14px; }
</style></head>
<body><form method="post" action="/api/login">
  <h1>bogwrangler</h1>
  <label>Username<input type="text" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus maxlength="32"></label>
  <label>Password<input type="password" name="password" autocomplete="current-password" required maxlength="1024"></label>
  ${message ? `<p role="alert">${message}</p>` : ""}
  <button type="submit">Sign in</button>
</form></body></html>`;
}

// A bank's redirect arrives without the session cookie, which stays on this site. This page keeps the bank's answer in the
// tab and opens the app from here, with the cookie, or the sign-in page; the app then finishes the login.
const returnPolicy = "default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'";
const returnPage = `<!doctype html><title>bogwrangler</title><script>sessionStorage.setItem("${bankReturn}", location.search); location.replace("/");</script>`;

/** Rejects requests a browser sent from another site; clients that send no Origin are not browsers acting for a page. */
const sameOrigin = (request: IncomingMessage) => {
  const origin = request.headers.origin;
  return !origin || (URL.canParse(origin) && new URL(origin).host === request.headers.host);
};

const contentType = (request: IncomingMessage) => request.headers["content-type"]?.split(";")[0].trim();

async function readBody(request: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    if ((bytes += chunk.length) > limit) return;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const hash = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

const compressBrotli = promisify(brotliCompress);
const compressGzip = promisify(gzip);
const decompressGzip = promisify(gunzip);
type Encoding = "br" | "gzip" | "identity";

function encodingFor(header = ""): Encoding {
  const encodings = header.toLowerCase().split(",").map(value => value.trim().split(/\s*;\s*q=/));
  const quality = (name: string) => {
    const match = encodings.find(([key]) => key === name) ?? (name === "gzip" && encodings.find(([key]) => key === "*"));
    return match ? Number(match[1] ?? 1) : 0;
  };
  const br = quality("br"), gzip = quality("gzip");
  return br > 0 && br >= gzip ? "br" : gzip > 0 ? "gzip" : "identity";
}

// A save or a conditional GET only needs the revision. Compress once when someone actually downloads the body.
function representations(source: string | Buffer) {
  let br: Promise<Buffer> | undefined, gzip: Promise<Buffer> | undefined;
  return (encoding: Encoding) => {
    if (encoding === "br") return br ??= compressBrotli(source, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });
    if (encoding === "gzip") return gzip ??= compressGzip(source);
    return source;
  };
}

function encodeLedger(json: string) {
  const digest = hash(json);
  const revisions = { identity: `"${digest}"`, gzip: `"${digest}-gzip"`, br: `"${digest}-br"` };
  const headers = (encoding: Encoding) => ({ "Cache-Control": "no-store", Vary: "Accept-Encoding", ETag: revisions[encoding] });
  return { revisions, headers, body: representations(json) };
}

const json = (response: ServerResponse, status: number, body: unknown) =>
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(body));
const reply = (response: ServerResponse, status: number, message: string) => json(response, status, { error: message });

/** The imported files, whose change is what an undo snapshot marks. */
const documentIds = ({ sources }: Ledger) => Object.keys(sources.documents).filter((id) => !isFeed(sources.documents[id])).sort().join();

function exportLedger(ledger: Ledger) {
  const categories = categoryIndex(ledger);
  return JSON.stringify({
    ...ledger,
    transactions: allTransactions(ledger).map((transaction) => {
      const { annotation } = resolveAnnotation(ledger, transaction);
      const payee = payeeFor(ledger, transaction);
      const person = ledger.connections?.people[payee]?.name;
      const business = ledger.connections?.businesses?.[payee]?.name;
      return { ...transaction, annotation, category: categories.get(annotation?.category ?? "")?.name, person, business };
    }),
  }, null, 2) + "\n";
}

type Snapshot = { version: number; ledger: Ledger; data: ReturnType<typeof encodeLedger> };

/** A user's ledger store with the encoded snapshot of its latest revision, and their bank connections. */
function userLedger(user: string, store: LedgerStore, { hostname, loadRates }: { hostname?: string; loadRates?: (ledger: Ledger) => Promise<Ledger> }) {
  let cached: Snapshot | undefined;
  function current() {
    const stored = store.read(cached?.version);
    if (stored) cached = { version: stored.revision, ledger: stored.ledger, data: encodeLedger(JSON.stringify(stored.ledger)) };
    return cached!;
  }
  /**
   * Saves those of `fields` that differ from `base` and returns the encoded ledger, "stale" when another save came first,
   * or undefined when the store failed. A change to the imported files keeps an undo snapshot.
   */
  function commit(base: Snapshot, next: Ledger, fields: readonly LedgerField[], undo = false) {
    const changed = fields.filter((field) => JSON.stringify(next[field]) !== JSON.stringify(base.ledger[field]));
    if (!changed.length) return base.data;
    const history = undo ? "drop" : documentIds(next) !== documentIds(base.ledger) ? "keep" : undefined;
    try {
      if (!store.save(base.version, next, changed, history)) return "stale";
    } catch (error) {
      return void console.error("Could not save shared ledger", error);
    }
    cached = { version: base.version + 1, ledger: next, data: encodeLedger(JSON.stringify(next)) };
    return cached.data;
  }

  /** Saves a change made here. Another device may save meanwhile, so a stale revision starts again on the newer ledger. */
  async function edit(change: (ledger: Ledger) => Ledger | Promise<Ledger>, undo = false) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const base = current();
      const next = validateLedger(await change(base.ledger));
      const saved = commit(base, next, ledgerFields.filter((field) => next[field] !== base.ledger[field]), undo);
      if (!saved) throw new Error(saveFailed);
      if (saved !== "stale") return { before: base.ledger, after: next };
    }
    throw new Error("The shared ledger kept changing. Please try again.");
  }

  /** Saves changed sources with the labels and rates their new payments need, and returns how many payments that added. */
  async function updateSources(change: (sources: Blob) => Blob) {
    const { before, after } = await edit((ledger) => {
      const next = labelImport(validateLedger({ ...ledger, sources: change(ledger.sources) }));
      return loadRates ? loadRates(next) : next;
    });
    return allTransactions(after).length - allTransactions(before).length;
  }

  /** Loads the rates an import needs or an earlier attempt couldn't get. A save made meanwhile wins, and the next call tries again. */
  async function retryRates() {
    const base = current();
    if (loadRates) commit(base, await loadRates(base.ledger), ["quotes"]);
  }

  const banks = createBanks({
    load: store.banks, store: store.saveBanks, save: updateSources, callback: hostname && `https://${hostname}${callbackPath}`,
  });
  const agent = createAgent({
    user, edit, ledger: () => current().ledger, previousSources: store.previousSources, saveFile: (bytes) => store.saveFile(hash(bytes), bytes), loadRates: retryRates,
    backup: store.backup, bankStatus: banks.status, refreshBank: (bank) => void banks.refresh(bank),
  });
  return { store, current, commit, retryRates, banks, agent };
}
const saveFailed = "Could not save shared data. Please try again.";
type UserLedger = ReturnType<typeof userLedger>;

export function createAppServer(options: {
  openStore: (user: string) => LedgerStore; staticRoot: string; hostname?: string; auth: AuthOptions; mapsRoot?: string;
  /** Adds the exchange rates imported movements need; left out in tests, which stay offline. */
  loadRates?: (ledger: Ledger) => Promise<Ledger>;
}) {
  const auth = createAuth(options.auth);
  const ledgers = new Map(Object.keys(options.auth.users).map((user) => [user, userLedger(user, options.openStore(user), options)]));
  const staticRoot = resolve(options.staticRoot);
  const assets = new Map<string, ReturnType<typeof representations>>();
  const mapsRoot = options.mapsRoot ? resolve(options.mapsRoot) : undefined;
  const hosts = new Set(["localhost", "127.0.0.1", "[::1]", options.hostname]);

  const redirect = (response: ServerResponse, location: string, cookie?: string) =>
    response.writeHead(303, { Location: location, "Cache-Control": "no-store", ...(cookie && { "Set-Cookie": cookie }) }).end();

  /** Applies a ledger PATCH or an import undo to the revision the request names. */
  async function write(request: IncomingMessage, response: ServerResponse, { store, current, commit, retryRates }: UserLedger, undo: boolean) {
    if (!undo && contentType(request) !== "application/json") return reply(response, 415, "Expected application/json.");
    if (!request.headers["if-match"]) return reply(response, 428, "A ledger revision is required.");
    let body = undo ? Buffer.alloc(0) : await readBody(request, maxBodyBytes);
    if (body && request.headers["content-encoding"] === "gzip") body = await decompressGzip(body, { maxOutputLength: maxBodyBytes }).catch(() => undefined);
    if (!body) return reply(response, 413, "Request is too large.");
    // Check after reading the body, since another device may have saved meanwhile.
    const base = current();
    if (!Object.values(base.data.revisions).includes(request.headers["if-match"]))
      return reply(response, 412, "The shared ledger has changed.");
    const sources = undo ? store.previousSources() : undefined;
    if (undo && !sources) return reply(response, 409, "There is no import to undo.");
    let patch: Record<string, unknown>;
    let next: Ledger;
    try {
      patch = sources ? { sources: withFeeds(sources, base.ledger.sources) } : JSON.parse(body.toString("utf8"));
      if (!isRecord(patch) || Object.keys(patch).some((key) => !(ledgerFields as readonly string[]).includes(key))) throw new Error("Invalid ledger update.");
      const updated: Record<string, unknown> = { ...base.ledger, ...patch };
      for (const [key, value] of Object.entries(patch)) if (value === null) delete updated[key];
      for (const field of ["annotations", "connections"] as const) {
        const section = patch[field], previous = base.ledger[field];
        if (!isRecord(section) || !Object.hasOwn(section, "transactionChanges")) continue;
        const { transactionChanges, ...rest } = section;
        if (!previous || !isRecord(transactionChanges) || Object.hasOwn(rest, "transactions")) throw new Error("Invalid transaction changes.");
        const transactions = Object.entries({ ...previous.transactions, ...transactionChanges }).filter(([, value]) => value !== null);
        updated[field] = { ...(Object.keys(rest).length ? rest : previous), transactions: Object.fromEntries(transactions) };
      }
      next = validateLedger(updated);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Invalid ledger update.";
      return reply(response, 422, undo ? `Undoing the last import would break edits on its payments: ${message}` : message);
    }
    const data = commit(base, next, Object.keys(patch) as LedgerField[], undo);
    if (data === "stale") return reply(response, 412, "The shared ledger has changed.");
    if (!data) return reply(response, 500, saveFailed);
    response.writeHead(204, data.headers(encodingFor(request.headers["accept-encoding"]))).end();
    // The import is already saved, so a slow or failed rate request never holds it up. Open pages pick the rates up.
    if (patch.sources) void retryRates().catch((error) => console.error("Could not load rates", error));
  }

  /** Passes a request to a user's MCP endpoint, which answers it on its own. */
  async function serveAgent(request: IncomingMessage, response: ServerResponse, agent: Agent) {
    const body = await readBody(request, 4 * 1024 * 1024);
    if (!body) return reply(response, 413, "Request is too large.");
    const left = new AbortController(), headers = new Headers();
    response.once("close", () => left.abort());
    for (const [name, value] of Object.entries(request.headers)) if (typeof value === "string") headers.set(name, value);
    const answer = await agent.fetch(new Request(origin(request) + agentPath, { method: "POST", headers, body, signal: left.signal }));
    response.writeHead(answer.status, { ...Object.fromEntries(answer.headers), "Cache-Control": "no-store" });
    if (!answer.body) return response.end();
    Readable.fromWeb(answer.body as Parameters<typeof Readable.fromWeb>[0]).on("error", () => response.destroy()).pipe(response);
  }
  /** This server's address as the client reached it: only the public host name is served over HTTPS. */
  const origin = ({ headers: { host } }: IncomingMessage) => `${options.hostname && new URL(`http://${host}`).hostname === options.hostname ? "https" : "http"}://${host}`;

  async function handle(request: IncomingMessage, response: ServerResponse) {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Referrer-Policy", "same-origin");
    const host = URL.canParse(`http://${request.headers.host}`) && new URL(`http://${request.headers.host}`).hostname;
    if (!host || !hosts.has(host)) return reply(response, 403, "Host is not allowed.");
    const url = new URL(request.url!, "http://localhost");
    const { pathname } = url;
    const read = request.method === "GET" || request.method === "HEAD";
    const methods = { [agentPath]: ["POST"], "/api/login": ["POST"], "/api/logout": ["POST"], "/api/sources/undo": ["POST"], "/api/files": ["GET", "HEAD", "POST"], "/api/ledger": ["GET", "HEAD", "PATCH"] }[pathname] ??
      (pathname.startsWith("/api/banks/") && pathname !== callbackPath ? ["POST"] : pathname.startsWith(uploadPath) ? ["PUT"] : ["GET", "HEAD"]);
    if (!methods.includes(request.method ?? "")) return reply(response, 405, "Method is not allowed.");
    if (!read && !sameOrigin(request)) return reply(response, 403, "Cross-origin requests are not allowed.");
    if (pathname === "/api/health") return response.writeHead(204, { "Cache-Control": "no-store" }).end();
    if (pathname === agentPath) {
      const user = auth.agent(request.headers.authorization);
      return user ? serveAgent(request, response, ledgers.get(user)!.agent) : reply(response, 401, "An agent token is required.");
    }
    if (pathname.startsWith(uploadPath)) {
      // The address is the permission: the MCP endpoint hands it out for one import.
      const [key, name = ""] = pathname.slice(uploadPath.length).split("/");
      const agent = [...ledgers.values()].map(({ agent }) => agent).find((agent) => agent.awaits(key));
      if (!agent) return reply(response, 404, "This upload address has expired.");
      const bytes = await readBody(request, maxBodyBytes);
      if (!bytes) return reply(response, 413, "Request is too large.");
      try {
        return json(response, 200, await agent.upload(key, decodeURIComponent(name), new Uint8Array(bytes)));
      } catch (error) {
        return reply(response, 422, error instanceof Error ? error.message : "The file could not be read.");
      }
    }
    const session = auth.session(request.headers.cookie);
    const tabUser = request.headers["x-bogwrangler-user"];
    if (session && tabUser && tabUser !== session.user) return reply(response, 401, "Sign in to continue.");
    if (pathname === "/api/logout") return redirect(response, "/login", auth.signOut());
    if (pathname === "/api/login") {
      if (contentType(request) !== "application/x-www-form-urlencoded") return reply(response, 415, "Expected a form submission.");
      const body = await readBody(request, 4096);
      if (!body) return reply(response, 413, "Request is too large.");
      const form = new URLSearchParams(body.toString("utf8"));
      const result = await auth.signIn(form.get("username")?.trim().toLowerCase() ?? "", form.get("password") ?? "");
      if (result === "limited") return redirect(response, "/login?error=limited");
      return result ? redirect(response, "/", result) : redirect(response, "/login?error=password");
    }
    if (pathname === "/login") {
      if (session) return redirect(response, "/");
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": loginPolicy });
      return response.end(loginPage(url.searchParams.get("error")));
    }
    if (pathname === callbackPath) {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": returnPolicy });
      return response.end(returnPage);
    }
    if (!session && !(read && publicFiles.has(pathname))) {
      if (read && !pathname.startsWith("/api/") && request.headers.accept?.includes("text/html")) return redirect(response, "/login");
      return reply(response, 401, "Sign in to continue.");
    }
    const renewal = session && auth.renewal(session);
    if (renewal) response.setHeader("Set-Cookie", renewal);
    // Only the public files pass without a session, and none of them is an API path.
    const ledger = session && ledgers.get(session.user)!;
    if (session && pathname.startsWith("/api/")) response.setHeader("X-Bogwrangler-User", session.user);
    if (ledger && pathname === "/api/session") return json(response, 200, { user: session.user });
    if (ledger && pathname === "/api/banks") return json(response, 200, ledger.banks.status());
    if (ledger && !read && pathname.startsWith("/api/banks/")) {
      if (contentType(request) !== "application/json") return reply(response, 415, "Expected application/json.");
      const action = pathname.slice("/api/banks/".length);
      if (!["setup", "connect", "finish", "refresh", "disconnect"].includes(action)) return reply(response, 404, "Unknown API endpoint.");
      const body = await readBody(request, 65536);
      if (!body) return reply(response, 413, "Request is too large.");
      try {
        return json(response, 200, await bankAction(ledger.banks, action, JSON.parse(body.toString("utf8")), request.headers["user-agent"]));
      } catch (error) {
        if (error instanceof BankError) return reply(response, 422, error.message);
        throw error;
      }
    }
    if (ledger && pathname === "/api/files") {
      if (read) return json(response, 200, ledger.store.fileIds());
      const body = await readBody(request, maxBodyBytes);
      if (!body) return reply(response, 413, "Request is too large.");
      ledger.store.saveFile(hash(body), body);
      return response.writeHead(204, { "Cache-Control": "no-store" }).end();
    }
    if (ledger && read && pathname.startsWith("/api/files/")) {
      const id = pathname.slice("/api/files/".length), document = ledger.current().ledger.sources.documents[id];
      const bytes = document && ledger.store.file(id);
      if (!bytes) return reply(response, 404, "File not found.");
      response.writeHead(200, {
        "Content-Type": "application/octet-stream", "Cache-Control": "no-store",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(document.filename)}`,
      });
      return response.end(bytes);
    }
    if (ledger && !read) return write(request, response, ledger, pathname === "/api/sources/undo");
    const encoding = encodingFor(request.headers["accept-encoding"]);
    const encoded = encoding !== "identity" && { "Content-Encoding": encoding };
    if (ledger && pathname === "/api/export") {
      const body = await representations(exportLedger(ledger.current().ledger))(encoding);
      response.writeHead(200, {
        ...encoded, Vary: "Accept-Encoding",
        "Content-Type": "application/json", "Cache-Control": "no-store",
        "Content-Disposition": 'attachment; filename="bogwrangler-ledger.json"',
      });
      return response.end(body);
    }
    if (ledger && pathname === "/api/ledger") {
      const { data } = ledger.current();
      const headers = data.headers(encoding);
      if (request.headers["if-none-match"] === headers.ETag) return response.writeHead(304, headers).end();
      const body = request.method === "HEAD" ? undefined : await data.body(encoding);
      response.writeHead(200, { ...headers, "Content-Type": "application/json", ...(encoding !== "identity" && { "Content-Encoding": encoding }) });
      return response.end(body);
    }
    if (pathname.startsWith("/api/")) return reply(response, 404, "Unknown API endpoint.");
    if (pathname.startsWith("/maps/")) {
      const filename = mapsRoot && fileIn(mapsRoot, pathname.slice("/maps".length));
      const info = filename ? await stat(filename).catch(() => undefined) : undefined;
      return filename && info?.isFile() ? sendRange(request, response, filename, info.size, Math.floor(info.mtimeMs)) : reply(response, 404, "File not found.");
    }
    const filename = fileIn(staticRoot, pathname === "/" ? "/index.html" : pathname);
    if (!filename) return reply(response, 404, "File not found.");
    const immutable = filename.startsWith(resolve(staticRoot, "assets") + sep);
    let asset = assets.get(filename);
    if (!asset) {
      const contents = await readFile(filename).catch(() => undefined);
      if (!contents) return reply(response, 404, "File not found.");
      asset = representations(contents);
      if (immutable) assets.set(filename, asset);
    }
    const body = await asset(immutable ? encoding : "identity");
    response.writeHead(200, {
      "Content-Type": contentTypes[extname(filename)] ?? "application/octet-stream",
      ...(extname(filename) === ".html" && { "Content-Security-Policy": appPolicy }),
      "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
      ...(immutable && { Vary: "Accept-Encoding" }),
      ...(immutable && encoding !== "identity" && { "Content-Encoding": encoding }),
    });
    response.end(body);
  }

  const server = createServer((request, response) => {
    void handle(request, response).catch((error) => {
      console.error("Request failed", error);
      if (!response.headersSent) reply(response, 500, "Request failed.");
      else response.destroy();
    });
  });
  // Longer than a proxy such as Tailscale keeps an idle connection, so it never sends a save on one closing here.
  server.keepAliveTimeout = 120_000;
  const fetching = setInterval(() => {
    for (const { banks, retryRates } of ledgers.values())
      void banks.tick().then(retryRates).catch((error) => console.error("Could not fetch from banks or load rates", error));
  }, 5 * 60_000).unref();
  server.once("close", () => { clearInterval(fetching); for (const { store, agent } of ledgers.values()) { void agent.close(); store.close(); } });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const users = parseUsers(process.env.BOGWRANGLER_USERS ?? "");
  if (process.argv[2] === "agent-token") {
    const user = process.argv[3] ?? "";
    if (!Object.hasOwn(users, user)) throw new Error("Name one of the users in BOGWRANGLER_USERS.");
    console.log(agentToken(user, users[user]));
    process.exit();
  }
  // Node gives each address 250 ms to connect, too short for banks and exchange rates on a slow network.
  setDefaultAutoSelectFamilyAttemptTimeout(5000);
  const root = fileURLToPath(new URL("../", import.meta.url));
  const ledgers = resolve(root, "private/users");
  const port = Number(process.env.PORT ?? 8787);
  const bind = process.env.BOGWRANGLER_BIND ?? "127.0.0.1";
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT.");
  // Only for plain-HTTP access on this machine: browsers keep Secure cookies over HTTPS and, except Safari, on localhost.
  const secureCookie = process.env.BOGWRANGLER_INSECURE_COOKIE !== "1";
  if (!secureCookie) console.warn("Session cookies are not marked Secure. Serve over HTTPS before allowing other devices.");
  createAppServer({
    openStore: (user) => openSqlite(resolve(ledgers, `${user}.sqlite`)), staticRoot: resolve(root, "dist"), mapsRoot: resolve(root, "maps"),
    hostname: process.env.BOGWRANGLER_HOST, loadRates: withRates, auth: { users, secureCookie },
  }).listen(port, bind, () => console.log(`bogwrangler running at http://${bind}:${port}, ledgers in ${ledgers}`));
}
