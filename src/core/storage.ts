import type { Agent } from "./agents";
import type { BankStatus } from "./banks";
import { validateLedger } from "./ledger-state";
import { reuseReports } from "./memo";
import type { Ledger } from "./model";

const revisions = new WeakMap<Ledger, string>();
// The last ledger the server sent or confirmed. A save starts from it, and If-Match rejects it if another device saved meanwhile.
let latest: Ledger | undefined;
// Cookies are shared between tabs. Never replay a pending edit under a different login.
export let signedInUser: string | undefined;

async function request(init?: RequestInit, url = "/api/ledger") {
  // A save can go again when its answer is lost: if it did arrive, If-Match rejects the repeat.
  const save = init?.method === "PATCH";
  // Files and compressed saves get time for 10 KB a second.
  const { byteLength = 0 } = (init?.body ?? {}) as { byteLength?: number };
  const headers = new Headers(init?.headers);
  if (signedInUser) headers.set("X-Bogwrangler-User", signedInUser);
  let response: Response | undefined;
  for (let left = save ? 3 : 1; !response; left--) try {
    response = await fetch(url, { ...init, headers, cache: "no-store", signal: AbortSignal.timeout((save ? 10_000 : 30_000) + Math.ceil(byteLength / 10)) });
  } catch {
    if (left === 1) throw new Error("Shared server unavailable. Check your connection and try again.");
  }
  const user = response.headers.get("X-Bogwrangler-User");
  if (response.status === 401 || user && signedInUser && user !== signedInUser) {
    if (typeof window !== "undefined") window.location.assign("/login");
    throw new Error("Sign in to continue.");
  }
  if (user) signedInUser = user;
  if (!response.ok && response.status !== 304 && response.status !== 412) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error ?? `Shared server returned ${response.status}.`);
  }
  return response;
}

export async function loadLedger(current = latest): Promise<Ledger> {
  const before = latest;
  const revision = current && revisions.get(current);
  const response = await request({ headers: revision ? { "If-None-Match": revision } : {} });
  const ledger = response.status === 304 && current ? current : validateLedger(await response.json());
  const nextRevision = response.headers.get("ETag");
  if (!nextRevision) throw new Error("Shared server did not supply a ledger revision.");
  revisions.set(ledger, nextRevision);
  // A save that finished during this request is newer than its answer.
  if (latest === before) latest = ledger;
  return ledger;
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** The sections an edit changed. Labels and links are most of what you edit, so those send only the changed payments. */
function ledgerPatch(current: Ledger, next: Ledger) {
  const patch: Record<string, unknown> = {};
  for (const field of Object.keys({ ...current, ...next }) as (keyof Ledger)[]) {
    if (current[field] === next[field]) continue;
    if (field !== "annotations" && field !== "connections" || !current[field] || !next[field]) {
      if (!same(current[field], next[field])) patch[field] = next[field] ?? null;
      continue;
    }
    const { transactions: before, ...rest } = current[field], { transactions: after, ...nextRest } = next[field];
    const changed = Object.keys({ ...before, ...after }).filter((id) => !same(before[id], after[id]));
    // The server may hold the same records in another order, which is no change.
    const metadata = same(rest, nextRest) ? undefined : nextRest;
    if (changed.length || metadata) patch[field] = { ...metadata, transactionChanges: Object.fromEntries(changed.map((id) => [id, after[id] ?? null])) };
  }
  return patch;
}

const gzip = (text: string) => new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();

export async function updateLedger(change: (current: Ledger) => Ledger | Promise<Ledger>, files: Uint8Array<ArrayBuffer>[] = []): Promise<Ledger> {
  let current = latest ?? await loadLedger();
  for (let attempt = 0; attempt < 5; attempt++) {
    const next = await change(current);
    // A competing import can prune unreferenced uploads, so retry the files with the ledger.
    for (const bytes of files) await saveFile(bytes);
    const patch = ledgerPatch(current, next);
    if (!Object.keys(patch).length) {
      // The edit may still be needed if another device changed the same data.
      const refreshed = await loadLedger(current);
      if (refreshed === current) return current;
      current = refreshed;
      continue;
    }
    const body = JSON.stringify(patch), large = body.length > 100_000; // an import sends every statement
    const response = await request({
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": revisions.get(current)!, ...(large && { "Content-Encoding": "gzip" }) },
      body: large ? await gzip(body) : body,
    });
    if (response.status === 412) {
      current = await loadLedger(current);
      // This very save may have arrived earlier without its answer coming back.
      const missing = ledgerPatch(current, next);
      if (!Object.keys(patch).some((field) => field in missing)) return current;
      continue;
    }
    const revision = response.headers.get("ETag");
    if (!revision) throw new Error("Shared server did not confirm the saved revision.");
    revisions.set(next, revision);
    reuseReports(current, next);
    return latest = next;
  }
  throw new Error("Another device is editing the ledger. Please try saving again.");
}

/** The names of the files that undoing the last import removes, and of those it brings back. */
export interface ImportUndo { removes: string[]; restores: string[] }
export const loadUndo = async (): Promise<ImportUndo> => (await request(undefined, "/api/sources/undo")).json();
/** Undo only the import the user saw, even if a refresh has already fetched another one. */
export async function undoImport(current: Ledger): Promise<Ledger> {
  const response = await request({ method: "POST", headers: { "If-Match": revisions.get(current)! } }, "/api/sources/undo");
  if (response.status === 412) throw new Error("Another device changed the ledger. Try again.");
  return loadLedger();
}

export const signOut = async () => void await request({ method: "POST" }, "/api/logout");
/** Replaces the ledger with a downloaded backup. */
export async function restoreBackup(file: Blob): Promise<Ledger> {
  await request({ method: "PUT", body: file }, "/api/backup");
  return loadLedger();
}
/** The agents that have a token. */
export const loadAgents = async (): Promise<Agent[]> => (await (await request(undefined, "/api/session")).json()).agents;
export const newAgentToken = async (agent: Agent): Promise<string> => (await (await request({ method: "POST" }, `/api/agents/${agent}`)).json()).token;
/** The bank connections. An action answers with the new status, and `connect` with the bank's address to go to. */
export const loadBanks = async (): Promise<BankStatus> => (await request(undefined, "/api/banks")).json();
export const bankAction = async (action: string, body: Record<string, string>): Promise<BankStatus & { url?: string }> =>
  (await request({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, `/api/banks/${action}`)).json();
/** The IDs of the imported statements whose original file the server keeps. */
export const loadFileIds = async (): Promise<string[]> => (await request(undefined, "/api/files")).json();
export const saveFile = async (bytes: Uint8Array<ArrayBuffer>) => void await request({ method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: bytes }, "/api/files");
