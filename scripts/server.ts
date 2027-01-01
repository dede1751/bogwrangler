import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { readFile, stat } from "node:fs/promises";
import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { brotliCompress, constants, gunzip, gzip } from "node:zlib";
import { collectDefaultMetrics, register } from "@prometheus-io/client";
import { applyImportDraft, previewImport, validateLedger, type ImportDraft } from "../src/core/ledger-state";
import { labelImport } from "../src/core/imports";
import { allTransactions } from "../src/core/ledger";
import { isAgent } from "../src/core/agents";
import { bankReturn } from "../src/core/banks";
import { ratesOrigin, withRates } from "../src/core/fx";
import { recordSections } from "../src/core/memo";
import { isRecord, type Ledger } from "../src/core/model";
import { ledgerFields, openSqlite, restoreSqlite, type LedgerStore } from "./ledger-store";
import { bankAction, BankError, callbackPath, createBanks } from "./banks";
import { openAuth, pendingLogin, startLogin, usernamePattern, type Auth } from "./auth";
import { installFiles } from "./install-files";
import { createOidc, type Oidc } from "./oidc";
import { createOAuth, OAuthError, resourceMetadata, serverMetadata, type Request as AgentRequest } from "./oauth";
import { parse } from "../src/sources";
import { escape } from "../src/ui/html";
import { requests } from "./metrics";
import { agentPath, createAgent, uploadPath, type Statement } from "./mcp";

const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml",
  ".png": "image/png", ".webmanifest": "application/manifest+json", ".pmtiles": "application/vnd.pmtiles", ".pbf": "application/x-protobuf",
};

const maxBodyBytes = 64 * 1024 * 1024;
const loginPath = "/api/login", loginCallbackPath = "/api/login/callback";
const oauthPaths = { authorize: "/api/oauth/authorize", token: "/api/oauth/token", register: "/api/oauth/register" };
const resourcePath = `/.well-known/oauth-protected-resource${agentPath}`, oauthServerPath = "/.well-known/oauth-authorization-server";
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
const loginPolicy = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'";

/** A page from before the app opens, with its parts below the name. */
const signInPage = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#31695b"><title>${title} · bogwrangler</title><link rel="icon" href="/icon.svg">
<style>
  /* The app's colours, controls and radii, following the system's theme. */
  :root { color-scheme: light dark; --accent: light-dark(#31695b, #abc99c); --surface: light-dark(#f6f5ef, #1f2a22); font: 15px system-ui, sans-serif; background: light-dark(#e3e8e4, #161e18); color: light-dark(#34413e, #e4eadb); }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 16px; box-sizing: border-box; }
  main { width: min(340px, 100%); display: grid; gap: 14px; padding: 24px; border-radius: 12px; background: var(--surface); border: 1px solid light-dark(#cdd5cf, #405043); box-sizing: border-box; }
  h1 { display: flex; align-items: center; gap: 10px; margin: 0 0 4px; font-size: 22px; font-weight: 600; }
  form { display: grid; gap: 8px; }
  a, button { min-height: 44px; display: grid; place-items: center; border: 1px solid var(--accent); border-radius: 8px; font: 600 16px system-ui, sans-serif; text-decoration: none; background: var(--accent); color: light-dark(var(--surface), #182112); cursor: pointer; }
  button + button { background: none; border-color: light-dark(#78857e, #758872); color: inherit; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  p { margin: 0; line-height: 1.5; overflow-wrap: anywhere; }
  small { color: light-dark(#54645f, #b4c1a9); font-size: 13px; }
  [role="alert"] { color: light-dark(#a1473d, #efaa93); font-size: 14px; }
</style></head>
<body><main>
  <h1><img src="/icon.svg" alt="" width="36" height="36">bogwrangler</h1>
  ${body}
</main></body></html>`;
const loginPage = (failed: boolean) => signInPage("Sign in", `${failed ? '<p role="alert">That sign-in didn’t work. Try again.</p>' : ""}
  <a href="${loginPath}">Sign in</a>`);
/** Asks the user whether an agent may use the ledger. Any program can call itself Claude, so it says where the answer goes. */
const allowPage = (user: string, { name, redirect }: AgentRequest) => {
  const { protocol, host } = new URL(redirect);
  return signInPage("Connect an agent", `<p><strong>${escape(name)}</strong> wants to read and change the ledger of <strong>${escape(user)}</strong>.</p>
  <small>The answer goes to ${protocol === "http:" ? `a program on this computer, at ${escape(host)}` : escape(host)}.</small>
  <form method="post"><button name="allow" value="yes">Allow</button><button name="allow" value="no">Cancel</button></form>`);
};

// A bank's redirect opens this page, which keeps the bank's answer in the tab and opens the app, or the sign-in page first;
// the app then finishes the login.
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
  // Weak, since a proxy that compresses the answer, such as Envoy, removes a strong ETag.
  const revision = `W/"${hash(json)}"`;
  return { revision, headers: { "Cache-Control": "no-store", Vary: "Accept-Encoding", ETag: revision }, body: representations(json) };
}

const json = (response: ServerResponse, status: number, body: unknown) =>
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(body));
const reply = (response: ServerResponse, status: number, message: string) => json(response, status, { error: message });

async function parseFile(file: File): Promise<Statement> {
  const bytes = new Uint8Array(await file.arrayBuffer()), id = hash(bytes);
  return { id, bytes, blob: await parse({ filename: file.name, bytes, id }) };
}

type Snapshot = { version: number; ledger: Ledger; data: ReturnType<typeof encodeLedger> };

/** A user's ledger store with the encoded snapshot of its latest revision, and their bank connections. */
function userLedger(user: string, store: LedgerStore, { hostname, loadRates = withRates }: { hostname?: string; loadRates?: typeof withRates }) {
  let cached: Snapshot | undefined;
  function current() {
    const stored = readable(() => store.read(cached?.version));
    if (stored) cached = { version: stored.revision, ledger: stored.ledger, data: encodeLedger(JSON.stringify(stored.ledger)) };
    return cached!;
  }
  /**
   * Saves what differs from `base` and returns the encoded ledger, "stale" when another save came first,
   * or undefined when the store failed.
   */
  function commit(base: Snapshot, next: Ledger) {
    const changed = ledgerFields.filter((field) => next[field] !== base.ledger[field] && JSON.stringify(next[field]) !== JSON.stringify(base.ledger[field]));
    if (!changed.length) return base.data;
    try {
      if (!store.save(base.version, next, changed)) return "stale";
    } catch (error) {
      return void console.error("Could not save shared ledger", error);
    }
    cached = { version: base.version + 1, ledger: next, data: encodeLedger(JSON.stringify(next)) };
    return cached.data;
  }

  /** Saves a change made here. Another device may save meanwhile, so a stale revision starts again on the newer ledger. */
  async function edit(change: (ledger: Ledger) => Ledger | Promise<Ledger>) {
    for (;;) {
      const base = current();
      const next = validateLedger(await change(base.ledger));
      const saved = commit(base, next);
      if (!saved) throw new Error(saveFailed);
      if (saved !== "stale") return { before: base.ledger, after: next };
    }
  }

  /** Saves new payments with the labels and rates they need, and returns how many that added. */
  async function addPayments(change: (ledger: Ledger) => Ledger) {
    const { before, after } = await edit((ledger) => loadRates(labelImport(change(ledger))));
    return allTransactions(after).length - allTransactions(before).length;
  }

  /** What a new statement file holds, or nothing when it was imported before without its original, which is then kept. */
  async function readStatement(file: File) {
    const statement = await parseFile(file), { id, bytes } = statement;
    if (!current().ledger.sources.documents[id]) return statement;
    if (store.file(id)) throw new Error("This file is already imported.");
    store.saveFile(id, bytes);
  }

  /** Imports statements with the labels drafted for them. Files imported before add nothing, so a save whose answer was lost can go again. */
  async function saveImport(statements: Statement[], draft: ImportDraft = {}) {
    let skipped = 0;
    const added = await addPayments((ledger) => {
      const result = applyImportDraft(previewImport(ledger, statements.map(({ blob }) => blob)).ledger, draft);
      skipped = result.skipped;
      return result.ledger;
    });
    for (const { id, bytes } of statements) store.saveFile(id, bytes);
    return { added, skipped };
  }

  const banks = createBanks({
    load: store.banks, store: store.saveBanks, callback: hostname && `https://${hostname}${callbackPath}`,
    save: (change) => addPayments((ledger) => ({ ...ledger, sources: change(ledger.sources) })),
  });
  const agent = createAgent({
    user, edit, readStatement, saveImport, loadRates, ledger: () => current().ledger, backup: store.backup, banks,
  });
  return { store, current, commit, readStatement, saveImport, banks, agent };
}
/** Its cause goes to the log. */
class UnreadableLedger extends Error {
  override message = "Your ledger can't be read. Restore a backup under Settings, or see the server's log.";
}
function readable<T>(read: () => T) {
  try {
    return read();
  } catch (cause) {
    throw new UnreadableLedger(undefined, { cause });
  }
}
const saveFailed = "Could not save shared data. Please try again.";
type UserLedger = ReturnType<typeof userLedger>;

export function createAppServer(options: {
  ledgerPath: (user: string) => string; staticRoot: string; hostname?: string; mapsRoot?: string;
  auth: Auth;
  /** Who signs users in; a development server has nobody to ask. */
  signIn?: Oidc;
  /** Loads exchange rates; tests stay offline. */
  loadRates?: typeof withRates;
}) {
  const { auth, signIn } = options, oauth = createOAuth(auth);
  const ledgers = new Map<string, UserLedger>();
  function ledgerOf(user: string) {
    let ledger = ledgers.get(user);
    if (!ledger) ledgers.set(user, ledger = userLedger(user, readable(() => openSqlite(options.ledgerPath(user))), options));
    return ledger;
  }
  function closeLedger(user: string) {
    const ledger = ledgers.get(user);
    ledgers.delete(user);
    void ledger?.agent.close();
    ledger?.store.close();
  }
  const staticRoot = resolve(options.staticRoot);
  const assets = new Map<string, ReturnType<typeof representations>>();
  const mapsRoot = options.mapsRoot ? resolve(options.mapsRoot) : undefined;
  const hosts = new Set(["localhost", "127.0.0.1", "[::1]", options.hostname]);

  const redirect = (response: ServerResponse, location: string, cookie?: string) =>
    response.writeHead(303, { Location: location, "Cache-Control": "no-store", ...(cookie && { "Set-Cookie": cookie }) }).end();

  /** Applies a ledger PATCH to the revision the request names. */
  async function write(request: IncomingMessage, response: ServerResponse, { current, commit }: UserLedger) {
    if (contentType(request) !== "application/json") return reply(response, 415, "Expected application/json.");
    if (!request.headers["if-match"]) return reply(response, 428, "A ledger revision is required.");
    let body = await readBody(request, maxBodyBytes);
    if (body && request.headers["content-encoding"] === "gzip") body = await decompressGzip(body, { maxOutputLength: maxBodyBytes }).catch(() => undefined);
    if (!body) return reply(response, 413, "Request is too large.");
    // Check after reading the body, since another device may have saved meanwhile.
    const base = current();
    if (request.headers["if-match"] !== base.data.revision)
      return reply(response, 412, "The shared ledger has changed.");
    let patch: Record<string, unknown>;
    let next: Ledger;
    try {
      patch = JSON.parse(body.toString("utf8"));
      if (!isRecord(patch) || Object.keys(patch).some((key) => !(ledgerFields as readonly string[]).includes(key))) throw new Error("Invalid ledger update.");
      const updated: Record<string, unknown> = { ...base.ledger, ...patch };
      for (const [key, value] of Object.entries(patch)) if (value === null) delete updated[key];
      // Of a record section only the changed items arrive, with null for a removed one.
      for (const section of recordSections) if (isRecord(patch[section]))
        updated[section] = Object.fromEntries(Object.entries({ ...base.ledger[section], ...patch[section] }).filter(([, item]) => item !== null));
      next = validateLedger(updated);
    } catch (error) {
      return reply(response, 422, error instanceof Error ? error.message : "Invalid ledger update.");
    }
    const data = commit(base, next);
    if (data === "stale") return reply(response, 412, "The shared ledger has changed.");
    if (!data) return reply(response, 500, saveFailed);
    response.writeHead(204, data.headers).end();
  }

  /** Passes a request to a user's MCP endpoint, which answers it on its own. */
  async function serveAgent(request: IncomingMessage, response: ServerResponse, { agent, current }: UserLedger) {
    current(); // an unreadable ledger answers with its own message, which the agent's tools can't give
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

  function page(response: ServerResponse, content: string, policy = loginPolicy, status = 200) {
    response.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": policy }).end(content);
  }

  /** What agents call themselves to register and to get their tokens, without a session. */
  async function serveOAuth(request: IncomingMessage, response: ServerResponse, pathname: string) {
    const body = await readBody(request, 16 * 1024);
    if (!body) return reply(response, 413, "Request is too large.");
    try {
      if (pathname === oauthPaths.register) return json(response, 201, oauth.register(JSON.parse(body.toString("utf8"))));
      return json(response, 200, oauth.token(new URLSearchParams(body.toString("utf8"))));
    } catch (error) {
      if (error instanceof SyntaxError) return json(response, 400, { error: "invalid_client_metadata", error_description: "Expected JSON." });
      if (error instanceof OAuthError) return json(response, 400, { error: error.code, error_description: error.message });
      throw error;
    }
  }

  /** Asks the signed-in user about an agent, and takes the answer. */
  async function authorize(request: IncomingMessage, response: ServerResponse, user: string, query: URLSearchParams, read: boolean) {
    const issuer = origin(request);
    try {
      const asked = oauth.read(query, issuer, issuer + agentPath);
      if (typeof asked === "string") return redirect(response, asked);
      if (read) return page(response, allowPage(user, asked));
      const body = await readBody(request, 1024);
      return redirect(response, oauth.decide(asked, issuer, user, new URLSearchParams(body?.toString("utf8")).get("allow") === "yes"));
    } catch (error) {
      if (error instanceof OAuthError) return page(response, signInPage("Connect an agent", `<p role="alert">${escape(error.message)}</p>`), loginPolicy, 400);
      throw error;
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Referrer-Policy", "same-origin");
    const url = new URL(request.url!, "http://localhost");
    const { pathname } = url;
    // A cluster's probe asks by IP address, so this comes before the check of the host.
    if (pathname === "/api/health") return response.writeHead(204, { "Cache-Control": "no-store" }).end();
    const stop = requests.startTimer({ method: request.method });
    response.once("finish", () => stop({ status: response.statusCode }));
    const host = URL.canParse(`http://${request.headers.host}`) && new URL(`http://${request.headers.host}`).hostname;
    if (!host || !hosts.has(host)) return reply(response, 403, "Host is not allowed.");
    const read = request.method === "GET" || request.method === "HEAD";
    const methods = { [agentPath]: ["POST"], "/api/logout": ["POST"], [oauthPaths.authorize]: ["GET", "POST"], [oauthPaths.token]: ["POST"], [oauthPaths.register]: ["POST"], "/api/backup": ["GET", "PUT"], "/api/import": ["POST"], "/api/import/review": ["POST"], "/api/ledger": ["GET", "HEAD", "PATCH"] }[pathname] ??
      (pathname.startsWith("/api/agents/") ? ["POST", "DELETE"] : pathname.startsWith("/api/banks/") && pathname !== callbackPath ? ["POST"] : pathname.startsWith(uploadPath) ? ["PUT"] : ["GET", "HEAD"]);
    if (!methods.includes(request.method ?? "")) return reply(response, 405, "Method is not allowed.");
    if (!read && !sameOrigin(request)) return reply(response, 403, "Cross-origin requests are not allowed.");
    if (pathname === agentPath) {
      const user = auth.agent(request.headers.authorization);
      if (user) return serveAgent(request, response, ledgerOf(user));
      // From here an agent finds its way to the sign-in.
      response.setHeader("WWW-Authenticate", `Bearer resource_metadata="${origin(request)}${resourcePath}"`);
      return reply(response, 401, "Sign in, or send an agent token.");
    }
    if (pathname === resourcePath) return json(response, 200, resourceMetadata(origin(request), origin(request) + agentPath));
    if (pathname === oauthServerPath) return json(response, 200, serverMetadata(origin(request), oauthPaths));
    if (pathname === oauthPaths.token || pathname === oauthPaths.register) return serveOAuth(request, response, pathname);
    if (pathname.startsWith(uploadPath)) {
      // The address is the permission: the MCP endpoint hands it out for one import.
      const [key, name = ""] = pathname.slice(uploadPath.length).split("/");
      const agent = [...ledgers.values()].map(({ agent }) => agent).find((agent) => agent.awaits(key));
      if (!agent) return reply(response, 404, "This upload address has expired.");
      const bytes = await readBody(request, maxBodyBytes);
      if (!bytes) return reply(response, 413, "Request is too large.");
      try {
        return json(response, 200, await agent.upload(key, new File([bytes], decodeURIComponent(name))));
      } catch (error) {
        return reply(response, 422, error instanceof Error ? error.message : "The file could not be read.");
      }
    }
    const { cookie } = request.headers;
    const user = auth.session(cookie);
    const tabUser = request.headers["x-bogwrangler-user"];
    if (user && tabUser && tabUser !== user) return reply(response, 401, "Sign in to continue.");
    if (pathname === "/api/logout") return redirect(response, "/login", auth.signOut(cookie));
    if (signIn && (pathname === loginPath || pathname === loginCallbackPath)) {
      const callback = origin(request) + loginCallbackPath;
      try {
        if (pathname === loginCallbackPath) {
          const [pending, page] = pendingLogin(cookie);
          return redirect(response, page, auth.signIn(await signIn.finish(url.searchParams, pending, callback)));
        }
        const { url: address, pending } = await signIn.start(callback);
        // Only an agent's question is worth coming back to, and another page could be another site's trap.
        const query = url.searchParams.get("authorize");
        return redirect(response, address, startLogin(pending, query === null ? "/" : `${oauthPaths.authorize}?${new URLSearchParams(query)}`));
      } catch (error) {
        console.error("Could not sign in", error);
        return redirect(response, "/login?failed");
      }
    }
    if (pathname === "/login") {
      if (user) return redirect(response, "/");
      return page(response, loginPage(url.searchParams.has("failed")));
    }
    if (pathname === callbackPath) {
      return page(response, returnPage, returnPolicy);
    }
    if (pathname === oauthPaths.authorize) return user ? authorize(request, response, user, url.searchParams, read)
      : redirect(response, `${loginPath}?${new URLSearchParams({ authorize: url.searchParams.toString() })}`);
    if (!user && !(read && publicFiles.has(pathname))) {
      if (read && !pathname.startsWith("/api/") && request.headers.accept?.includes("text/html")) return redirect(response, "/login");
      return reply(response, 401, "Sign in to continue.");
    }
    // Only the public files pass without a session, and none of them is an API path.
    return user && pathname.startsWith("/api/") ? serveApi(request, response, user, pathname, read) : serveFile(request, response, pathname);
  }

  /** Answers a signed-in user's request, whose method `handle` has checked. */
  async function serveApi(request: IncomingMessage, response: ServerResponse, user: string, pathname: string, read: boolean) {
    response.setHeader("X-Bogwrangler-User", user);
    if (pathname === "/api/session") return json(response, 200, { user, agents: auth.connections(user) });
    if (pathname.startsWith("/api/agents/")) {
      const id = pathname.slice("/api/agents/".length);
      if (request.method === "DELETE") auth.disconnect(user, id);
      else if (isAgent(id)) auth.newAgentToken(user, id);
      else return reply(response, 404, "Not found.");
      return json(response, 200, auth.connections(user));
    }
    // Before the ledger is opened, which a damaged one can't be.
    if (pathname === "/api/backup" && !read) {
      const body = await readBody(request, maxBodyBytes);
      if (!body) return reply(response, 413, "Request is too large.");
      try {
        restoreSqlite(options.ledgerPath(user), body);
      } catch (error) {
        // The disk failed, which isn't the file's fault.
        if (error instanceof Error && "syscall" in error) throw error;
        console.error("Could not restore a ledger", error);
        return reply(response, 422, "That file is not a bogwrangler backup, or it is damaged. Nothing was changed.");
      }
      closeLedger(user);
      return response.writeHead(204, { "Cache-Control": "no-store" }).end();
    }
    const ledger = ledgerOf(user);
    void ledger.banks.fetchDue(); // the page loads the new payments once they are saved
    if (pathname === "/api/backup") {
      const copy = ledger.store.download();
      response.writeHead(200, {
        "Content-Type": "application/vnd.sqlite3", "Cache-Control": "no-store",
        "Content-Disposition": `attachment; filename="bogwrangler-${new Date().toISOString().slice(0, 10)}.sqlite"`,
      });
      return response.end(copy);
    }
    if (pathname === "/api/banks") return json(response, 200, ledger.banks.status());
    if (pathname.startsWith("/api/banks/")) {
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
    if (pathname === "/api/import" || pathname === "/api/import/review") {
      const body = await readBody(request, maxBodyBytes);
      if (!body) return reply(response, 413, "Request is too large.");
      try {
        const form = await new Response(body, { headers: { "Content-Type": request.headers["content-type"] ?? "" } }).formData(), files = form.getAll("file") as File[];
        if (pathname === "/api/import/review") return json(response, 200, { blob: (await ledger.readStatement(files[0]))?.blob });
        const statements: Statement[] = [];
        for (const file of files) statements.push(await parseFile(file)); // all at once would take much more memory
        return json(response, 200, await ledger.saveImport(statements, JSON.parse(String(form.get("draft")))));
      } catch (error) {
        return reply(response, 422, error instanceof Error ? error.message : "The file could not be read.");
      }
    }
    if (pathname === "/api/files") return json(response, 200, ledger.store.fileIds());
    if (pathname.startsWith("/api/files/")) {
      const id = pathname.slice("/api/files/".length), document = ledger.current().ledger.sources.documents[id];
      const bytes = document && ledger.store.file(id);
      if (!bytes) return reply(response, 404, "File not found.");
      response.writeHead(200, {
        "Content-Type": "application/octet-stream", "Cache-Control": "no-store",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(document.filename)}`,
      });
      return response.end(bytes);
    }
    if (!read) return write(request, response, ledger);
    if (pathname === "/api/ledger") {
      const { data } = ledger.current(), encoding = encodingFor(request.headers["accept-encoding"]);
      if (request.headers["if-none-match"] === data.revision) return response.writeHead(304, data.headers).end();
      const body = request.method === "HEAD" ? undefined : await data.body(encoding);
      response.writeHead(200, { ...data.headers, "Content-Type": "application/json", ...(encoding !== "identity" && { "Content-Encoding": encoding }) });
      return response.end(body);
    }
    return reply(response, 404, "Unknown API endpoint.");
  }

  /** Sends one of the app's own files or a map file. */
  async function serveFile(request: IncomingMessage, response: ServerResponse, pathname: string) {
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
    const encoding = immutable ? encodingFor(request.headers["accept-encoding"]) : "identity";
    const body = await asset(encoding);
    response.writeHead(200, {
      "Content-Type": contentTypes[extname(filename)] ?? "application/octet-stream",
      ...(extname(filename) === ".html" && { "Content-Security-Policy": appPolicy }),
      "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
      ...(immutable && { Vary: "Accept-Encoding" }),
      ...(encoding !== "identity" && { "Content-Encoding": encoding }),
    });
    response.end(body);
  }

  const server = createServer((request, response) => {
    void handle(request, response).catch((error) => {
      console.error("Request failed", error);
      if (!response.headersSent) reply(response, 500, error instanceof UnreadableLedger ? error.message : "Request failed.");
      else response.destroy();
    });
  });
  // Longer than a proxy keeps an idle connection, which is an hour for Envoy, so it never sends a save on one closing here.
  server.keepAliveTimeout = 65 * 60_000;
  server.once("close", () => { [...ledgers.keys()].forEach(closeLedger); auth.close(); });
  return server;
}

if (import.meta.main) {
  const { values: { "dev-user": devUser } } = parseArgs({ options: { "dev-user": { type: "string" } } });
  const { PUBLIC_URL: publicUrl, OIDC_ISSUER: issuer, OIDC_CLIENT_ID: clientId, OIDC_CLIENT_SECRET: clientSecret } = process.env;
  const port = Number(process.env.PORT ?? 8787), metricsPort = Number(process.env.METRICS_PORT ?? 8146), bind = devUser === undefined ? "0.0.0.0" : "127.0.0.1";
  if ([port, metricsPort].some((value) => !Number.isInteger(value) || value < 1 || value > 65535)) throw new Error("Invalid PORT or METRICS_PORT.");
  const root = fileURLToPath(new URL("../", import.meta.url)), data = resolve(process.env.DATA_DIR ?? join(root, "data"));
  if (publicUrl && !publicUrl.startsWith("https://")) throw new Error("PUBLIC_URL needs to start with https://.");
  let signIn: Oidc | undefined;
  if (devUser !== undefined) {
    // Everyone who reaches the server is this user. With PUBLIC_URL, the proxy at that address decides who does.
    if (issuer) throw new Error("--dev-user turns sign-in off, so it works only without OIDC_ISSUER.");
    if (!usernamePattern.test(devUser)) throw new Error("Use lowercase letters, digits, dots, - and _ for --dev-user.");
  } else if (!publicUrl || !issuer || !clientId || !clientSecret) {
    throw new Error("Set PUBLIC_URL, OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET, or develop with --dev-user <name>.");
  } else {
    signIn = createOidc({ issuer, clientId, clientSecret });
  }
  // Node gives each address 250 ms to connect, too short for banks and exchange rates on a slow network.
  setDefaultAutoSelectFamilyAttemptTimeout(5000);
  const server = createAppServer({
    ledgerPath: (user) => join(data, "users", user, "ledger.sqlite"), staticRoot: join(root, "dist"), mapsRoot: join(data, "maps"),
    hostname: publicUrl && new URL(publicUrl).hostname, auth: openAuth(join(data, "auth.sqlite"), devUser), signIn,
  }).listen(port, bind, () => console.log(`bogwrangler running at http://${bind}:${port}, data in ${data}`));
  // On a port of their own, since a proxy makes the app's public. A development server has nobody to read them.
  if (signIn) {
    collectDefaultMetrics();
    createServer((_, response) => {
      register.metrics().then((text) => response.setHeader("Content-Type", register.contentType).end(text)).catch(console.error);
    }).listen(metricsPort, bind).unref();
  }
  // Finishes open requests and closes the ledgers. As a container's first process, Node would otherwise ignore the signal.
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => {
    server.close();
    setTimeout(() => server.closeAllConnections(), 5000).unref();
  });
}
