import type { Agent, Connection } from "./agents";
import type { BankStatus } from "./banks";
import { validateLedger, type ImportDraft } from "./ledger-state";
import { recordSections, reuseReports } from "./memo";
import type { Ledger } from "./model";
import type { Blob as Statements } from "./sources";

const revisions = new WeakMap<Ledger, string>();
// The last ledger the server sent or confirmed. A save starts from it, and If-Match rejects it if another device saved meanwhile.
let latest: Ledger | undefined;
// Cookies are shared between tabs. Never replay a pending edit under a different login.
export let signedInUser: string | undefined;

async function request(init?: RequestInit, url = "/api/ledger", time?: number) {
  // A save can go again when its answer is lost: if it did arrive, If-Match rejects the repeat.
  const save = init?.method === "PATCH";
  // Compressed saves get time for 10 KB a second.
  const { byteLength = 0 } = (init?.body ?? {}) as { byteLength?: number };
  const headers = new Headers(init?.headers);
  if (signedInUser) headers.set("X-Bogwrangler-User", signedInUser);
  let response: Response | undefined;
  for (let left = save ? 3 : 1; !response; left--) try {
    response = await fetch(url, { ...init, headers, cache: "no-store", signal: AbortSignal.timeout(Math.ceil(time ?? (save ? 10_000 : 30_000) + byteLength / 10)) });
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

/** What an edit changed: of a record section only the items, with null for a removed one, and any other section whole. */
function ledgerPatch(current: Ledger, next: Ledger) {
  const patch: Record<string, unknown> = {};
  for (const field of Object.keys({ ...current, ...next }) as (keyof Ledger)[])
    if (!(recordSections as readonly string[]).includes(field) && !same(current[field], next[field])) patch[field] = next[field] ?? null;
  for (const section of recordSections) {
    if (current[section] === next[section]) continue;
    const before: Record<string, unknown> = current[section], after: Record<string, unknown> = next[section];
    const changed = Object.keys({ ...before, ...after }).filter((id) => !same(before[id], after[id]));
    if (changed.length) patch[section] = Object.fromEntries(changed.map((id) => [id, after[id] ?? null]));
  }
  return patch;
}

const gzip = (text: string) => new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();

export async function updateLedger(change: (current: Ledger) => Ledger | Promise<Ledger>): Promise<Ledger> {
  let current = latest ?? await loadLedger();
  for (let attempt = 0; attempt < 5; attempt++) {
    const next = await change(current);
    const patch = ledgerPatch(current, next);
    if (!Object.keys(patch).length) {
      // The edit may still be needed if another device changed the same data.
      const refreshed = await loadLedger(current);
      if (refreshed === current) return current;
      current = refreshed;
      continue;
    }
    const body = JSON.stringify(patch), large = body.length > 100_000; // undoing an import sends every statement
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

export const signOut = async () => void await request({ method: "POST" }, "/api/logout");
/** Replaces the ledger with a downloaded backup. */
export async function restoreBackup(file: Blob): Promise<Ledger> {
  await request({ method: "PUT", body: file }, "/api/backup", 30_000 + file.size / 10); // 10 KB a second
  return loadLedger();
}
/** What may use the ledger through the MCP endpoint. Changing it answers with the new list. */
export const loadAgents = async (): Promise<Connection[]> => (await (await request(undefined, "/api/session")).json()).agents;
export const newAgentToken = async (agent: Agent): Promise<Connection[]> => (await request({ method: "POST" }, `/api/agents/${agent}`)).json();
export const disconnectAgent = async (id: string): Promise<Connection[]> => (await request({ method: "DELETE" }, `/api/agents/${id}`)).json();
/** The bank connections. An action answers with the new status, and `connect` with the bank's address to go to. */
export const loadBanks = async (): Promise<BankStatus> => (await request(undefined, "/api/banks")).json();
export const bankAction = async (action: string, body: Record<string, string>): Promise<BankStatus & { url?: string }> =>
  (await request({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, `/api/banks/${action}`)).json();
/** The IDs of the imported statements whose original file the server keeps. */
export const loadFileIds = async (): Promise<string[]> => (await request(undefined, "/api/files")).json();

async function sendFiles(url: string, files: File[], draft: ImportDraft = {}) {
  const body = new FormData();
  for (const file of files) body.append("file", file);
  body.append("draft", JSON.stringify(draft));
  // The server also reads the files and loads exchange rates.
  return (await request({ method: "POST", body }, url, files.reduce((time, { size }) => time + size / 10, 120_000))).json();
}
/** What a statement file holds, or nothing when it was imported before and only its original was missing. */
export const readStatement = async (file: File): Promise<Statements | undefined> => (await sendFiles("/api/import/review", [file])).blob;
/** Imports statement files with the labels drafted for them, and returns how many of those gave way to saved ones. */
export async function saveImport(files: File[], draft: ImportDraft) {
  const { skipped } = await sendFiles("/api/import", files, draft) as { skipped: number };
  return { ledger: await loadLedger(), skipped };
}
