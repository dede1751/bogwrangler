import { createPrivateKey, randomBytes, sign } from "node:crypto";
import { banks, daysLeft, isBank, type Bank, type BankLogin, type BankStatus } from "../src/core/banks";
import { shift } from "../src/core/dates";
import { sourceLabels } from "../src/core/model";
import type { Blob } from "../src/core/sources";
import { addFeed, type ApiBalance, type ApiTransaction, type Feed } from "../src/sources/enablebanking";

interface App { id: string; key: string }
interface Connection extends Omit<BankLogin, "fetching"> { session: string; accounts: { uid: string; iban?: string }[]; failures: number }
/** What the server keeps to fetch from banks. It holds the app's private key, so only the server and a backup file have it. */
export interface BankState { app?: App; pending: Record<string, { bank: Bank; expires: number }>; connections: Partial<Record<Bank, Connection>> }

export const callbackPath = "/api/banks/callback";
const hour = 36e5;
// Enable Banking's name and country for each bank. Revolut and PayPal log you in the same way under any country.
const names: Record<Bank, [name: string, country: string]> = { intesa: ["Intesa Sanpaolo", "IT"], paypal: ["PayPal", "IT"], revolut: ["Revolut", "LT"] };
const endedCodes = ["EXPIRED_SESSION", "REVOKED_SESSION", "CLOSED_SESSION", "SESSION_DOES_NOT_EXIST", "WRONG_SESSION_STATUS"];

const messages: Record<string, string> = {
  ASPSP_ERROR: "The bank reported an error.", ASPSP_TIMEOUT: "The bank didn't answer.", ASPSP_RATE_LIMIT_EXCEEDED: "The bank allows no more fetches for now.",
  REDIRECT_URI_NOT_ALLOWED: "The redirect URL is missing from your Enable Banking app.", NO_ACCOUNTS_ADDED: "No accounts are linked to your Enable Banking app yet.",
};

export class BankError extends Error {
  constructor(message: string, readonly code = "") { super(message); }
}

const base64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function token({ id, key }: App) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${base64({ typ: "JWT", alg: "RS256", kid: id })}.${base64({ iss: "enablebanking.com", aud: "api.enablebanking.com", iat: now, exp: now + 600 })}`;
  return `${body}.${sign("sha256", Buffer.from(body), key).toString("base64url")}`;
}

/** Calls Enable Banking. A browser's name says that you are asking, which lifts the daily limit banks put on background fetches. */
async function request(app: App, method: string, path: string, body?: unknown, browser?: string): Promise<any> {
  let response: Response;
  try {
    response = await fetch(`https://api.enablebanking.com${path}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(120_000),
      headers: { Authorization: `Bearer ${token(app)}`, "Content-Type": "application/json", ...browser && { "Psu-User-Agent": browser } },
    });
  } catch (error) {
    console.error("Could not reach Enable Banking", error);
    throw new BankError("Couldn't reach Enable Banking.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new BankError(messages[data.error] ?? `Enable Banking answered “${data.message ?? response.status}”.`, data.error);
  return data;
}

export function createBanks({ load, store, save, callback, call = request, now = Date.now }: {
  load: () => BankState | undefined;
  store: (state: BankState) => void;
  /** Saves changed sources to the ledger and returns how many payments that added. */
  save: (change: (sources: Blob) => Blob) => Promise<number>;
  /** Where banks send you back, which must be HTTPS. Without it, as on a development copy, no bank is contacted. */
  callback?: string;
  call?: typeof request;
  now?: () => number;
}) {
  const read = (): BankState => load() ?? { pending: {}, connections: {} };
  function edit(change: (state: BankState) => void) {
    const state = read();
    change(state);
    store(state);
  }
  const running = new Map<Bank, Promise<void>>();
  const iso = (time: number) => new Date(time).toISOString();

  async function fetchFeed(app: App, bank: Bank, { accounts, fetched }: Connection, browser?: string) {
    // A payment can book days late, so each fetch looks back two weeks. The first after a login takes all the bank offers.
    const since = fetched && shift(fetched.slice(0, 10), -14), day = iso(now()).slice(0, 10);
    const feeds: Feed[] = [];
    for (const { uid, iban } of accounts) {
      const transactions: ApiTransaction[] = [];
      let next: string | undefined;
      do {
        const query = new URLSearchParams({ ...since ? { date_from: since } : { strategy: "longest" }, ...next && { continuation_key: next } });
        const page = await call(app, "GET", `/accounts/${uid}/transactions?${query}`, undefined, browser);
        if (next && page.continuation_key === next) throw new BankError("The bank kept sending the same page.");
        transactions.push(...page.transactions);
        next = page.continuation_key;
      } while (next);
      const { balances }: { balances: ApiBalance[] } = await call(app, "GET", `/accounts/${uid}/balances`, undefined, browser);
      feeds.push({ bank, iban, since, day, transactions, balances });
    }
    return feeds;
  }

  async function run(bank: Bank, browser?: string) {
    const { app, connections: { [bank]: connection } } = read();
    if (!app || !connection || !callback) return;
    // A login made or dropped meanwhile leaves this fetch without a connection to report on.
    const current = () => read().connections[bank]?.session === connection.session;
    const report = (change: Partial<Connection>) => { if (current()) edit(({ connections }) => void Object.assign(connections[bank]!, change)); };
    // Stored first, so a restart halfway doesn't spend the bank's daily allowance on retries.
    report({ retry: iso(now() + 6 * hour) });
    try {
      const feeds = await fetchFeed(app, bank, connection, browser);
      if (!current()) return;
      const added = await save((sources) => feeds.reduce(addFeed, sources));
      report({ fetched: iso(now()), added, failures: 0, error: undefined, retry: iso(now() + (11.5 + Math.random()) * hour) });
    } catch (error) {
      if (!(error instanceof BankError)) console.error(`Could not fetch from ${bank}`, error);
      const code = error instanceof BankError ? error.code : "", failures = connection.failures + 1;
      report({
        failures, error: error instanceof Error ? error.message : "The fetch failed.", ended: endedCodes.includes(code) || undefined,
        retry: iso(now() + 6 * hour * (code === "ASPSP_RATE_LIMIT_EXCEEDED" ? Math.min(4, 2 ** (failures - 1)) : 1)),
      });
    }
  }
  function refresh(bank: Bank, browser?: string) {
    const job = running.get(bank) ?? run(bank, browser).catch((error) => console.error(`Could not record the fetch from ${bank}`, error)).finally(() => running.delete(bank));
    running.set(bank, job);
    return job;
  }

  const appFor = () => {
    const { app } = read();
    if (!app || !callback) throw new BankError("Set up Enable Banking first.");
    return app;
  };

  return {
    status(): BankStatus {
      const { app, connections } = read();
      return {
        callback, ready: Boolean(app && callback),
        logins: Object.fromEntries(Object.entries(connections).map(([bank, { validUntil, ended, fetched, added, error, retry }]) =>
          [bank, { validUntil, ended, fetched, added, error, retry, fetching: running.has(bank as Bank) }])),
      };
    },
    /** Takes the key file Enable Banking downloads for an app, which is named after the app's ID, once the app is right. */
    async setup(filename: string, key: string) {
      const id = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.exec(filename)?.[0].toLowerCase();
      if (!id) throw new BankError("Keep the key file's name, which is the app's ID.");
      try {
        if (createPrivateKey(key).asymmetricKeyType !== "rsa") throw new Error();
      } catch {
        throw new BankError("That file is not an Enable Banking key.");
      }
      if (!callback) throw new BankError("This server has no HTTPS address yet.");
      const app = await call({ id, key }, "GET", "/application");
      if (app.environment !== "PRODUCTION") throw new BankError("That app is for the sandbox. Register one for production.");
      if (!app.redirect_urls?.includes(callback)) throw new BankError(`Add ${callback} to the app's redirect URLs, then choose the file again.`);
      if (!app.active) throw new BankError("The app is not active yet. Link your bank accounts to it, then choose the file again.");
      edit((state) => {
        if (state.app?.id !== id) state.connections = {};
        state.app = { id, key };
      });
    },
    /** Starts a login and returns the bank's address to send the browser to. */
    async connect(bank: Bank): Promise<string> {
      const [name, country] = names[bank], state = randomBytes(24).toString("base64url");
      const { url } = await call(appFor(), "POST", "/auth", {
        access: { valid_until: iso(now() + 180 * 24 * hour - hour) }, aspsp: { name, country }, state, redirect_url: callback, psu_type: "personal",
      });
      edit(({ pending }) => {
        for (const [key, { expires }] of Object.entries(pending)) if (expires < now()) delete pending[key];
        pending[state] = { bank, expires: now() + hour / 2 };
      });
      return url;
    },
    /** Finishes the login a bank sent the browser back from, and starts the first fetch. */
    async finish(address: string, browser?: string) {
      const query = new URLSearchParams(address), state = query.get("state") ?? "", { pending } = read();
      const login = Object.hasOwn(pending, state) ? pending[state] : undefined;
      edit(({ pending }) => { delete pending[state]; });
      if (!login || login.expires < now()) throw new BankError("That bank login was already used or took too long. Connect again.");
      const { bank } = login, code = query.get("code");
      if (!code) throw new BankError(`${sourceLabels[bank]} didn't finish the login${query.get("error_description") ? `: ${query.get("error_description")}` : "."}`);
      const session = await call(appFor(), "POST", "/sessions", { code });
      const accounts = (session.accounts as { uid?: string | null; account_id?: { iban?: string | null } }[]).flatMap(({ uid, account_id }) =>
        uid ? [{ uid, iban: account_id?.iban ?? undefined }] : []);
      if (!accounts.length) throw new BankError(`None of your ${sourceLabels[bank]} accounts is linked to the app. Link them at Enable Banking, then connect again.`);
      edit(({ connections }) => {
        connections[bank] = { session: session.session_id, accounts, validUntil: session.access.valid_until, retry: iso(now()), failures: 0 };
      });
      // An earlier login's fetch may still run; it would answer for this one.
      void (running.get(bank) ?? Promise.resolve()).then(() => refresh(bank, browser));
    },
    refresh,
    async disconnect(bank: Bank) {
      const { app, connections: { [bank]: connection } } = read();
      edit(({ connections }) => { delete connections[bank]; });
      // The bank forgets the login on its own in time, so a failure here changes nothing.
      if (app && connection && callback) await call(app, "DELETE", `/sessions/${connection.session}`).catch(() => {});
    },
    /** Fetches every bank whose time has come. */
    async tick() {
      const { connections } = read();
      await Promise.all(banks.map(async (bank) => {
        const connection = connections[bank];
        if (connection && daysLeft(connection, now()) && Date.parse(connection.retry) <= now()) await refresh(bank);
      }));
    },
  };
}
export type Banks = ReturnType<typeof createBanks>;

/** Runs one of the Sources page's bank actions; each answers with the status, and `connect` also with the bank's address. */
export async function bankAction(connections: Banks, action: string, body: Record<string, unknown>, browser?: string): Promise<BankStatus & { url?: string }> {
  const text = (name: string) => typeof body[name] === "string" ? body[name] : "";
  const { bank } = body;
  let url: string | undefined;
  if (action === "setup") await connections.setup(text("name"), text("key"));
  else if (action === "finish") await connections.finish(text("address"), browser);
  else if (!isBank(bank)) throw new BankError("Unknown bank.");
  else if (action === "connect") url = await connections.connect(bank);
  else if (action === "disconnect") await connections.disconnect(bank);
  else void connections.refresh(bank, browser);
  return { ...connections.status(), url };
}
