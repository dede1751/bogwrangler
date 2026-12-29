import { randomInt } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync, gzipSync } from "node:zlib";
import { validateLedger } from "../src/core/ledger-state";
import { emptyLedger, type Ledger } from "../src/core/model";
import type { BankState } from "./banks";

export type LedgerField = keyof Ledger;
export const ledgerFields = ["sources", "quotes", "transferDecisions", "transferLinks", "transferRules", "annotations", "connections", "dashboard", "dashboardOptions", "trips", "places"] as const satisfies LedgerField[];

export interface LedgerStore {
  /** Names the latest save. Whoever opens the file reads the same one. */
  revision(): number;
  read(known?: number): { revision: number; ledger: Ledger } | undefined;
  /** Returns the new revision, or undefined when `expected` is no longer the latest. With `history`, "keep" keeps the previous sources blob for undo and "drop" drops the snapshot being restored. */
  save(expected: number, ledger: Ledger, fields: readonly LedgerField[], history?: "keep" | "drop"): number | undefined;
  /** The blob before the latest import, if one is kept. */
  previousSources(): Ledger["sources"] | undefined;
  /** The bank connections, with their secrets; the ledger never includes them. */
  banks(): BankState | undefined;
  saveBanks(state: BankState): void;
  /** The original statement files, by the ID of their document in the ledger. */
  fileIds(): string[];
  file(id: string): Uint8Array | undefined;
  saveFile(id: string, bytes: Uint8Array): void;
  /** Copies the database, bank connections included, into `backups` beside it and returns the copy's name. */
  backup(): string;
  /** The same copy as a file to keep elsewhere. */
  download(): Uint8Array;
  close(): void;
}

/** Opens a database only this user can read, with `schema` applied. A file that is no database is left as it is. */
export function openDatabase(path: string, schema: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  closeSync(openSync(path, "a", 0o600));
  const db = new DatabaseSync(path, { timeout: 5000 });
  try {
    db.exec(schema);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

const parseSections = (rows: Record<string, unknown>[]): Ledger =>
  ({ ...emptyLedger(), ...Object.fromEntries(rows.map(({ name, data }) => [name, JSON.parse(String(data))])) });

// Random and not counted, so that a restored backup never reaches a revision that an open page has of another ledger.
const newRevision = () => randomInt(1, 2 ** 47);

const schema = `
  CREATE TABLE IF NOT EXISTS revision (id INTEGER PRIMARY KEY CHECK(id = 1), value INTEGER NOT NULL) STRICT;
  INSERT OR IGNORE INTO revision VALUES (1, 0);
  CREATE TABLE IF NOT EXISTS ledger_sections (name TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data))) STRICT;
  CREATE TABLE IF NOT EXISTS sources_history (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL CHECK(json_valid(data))) STRICT;
  CREATE TABLE IF NOT EXISTS banks (id INTEGER PRIMARY KEY CHECK(id = 1), data TEXT NOT NULL CHECK(json_valid(data))) STRICT;
  CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, gzip BLOB NOT NULL) STRICT;
`;

/** Runs `use` with the path of a file beside the ledger that only lasts as long. */
function withFile<T>(path: string, use: (path: string) => T) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 }); // a restore can come before the first ledger
  const directory = mkdtempSync(join(dirname(path), ".copy-"));
  try {
    return use(join(directory, "ledger.sqlite"));
  } finally {
    rmSync(directory, { recursive: true });
  }
}

/** The path for a new copy of a ledger, named after the time, in `backups` beside it. */
function backupPath(path: string) {
  const directory = join(dirname(path), "backups");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return join(directory, `${new Date().toISOString().replace(/[:.]/g, "-")}.sqlite`);
}

/**
 * Puts a downloaded copy in the place of a ledger, which may be damaged, and keeps the old file in `backups`.
 * Throws and changes nothing if the copy isn't one. A store opened before still reads the old file, so close it.
 */
export function restoreSqlite(path: string, bytes: Uint8Array) {
  withFile(path, (copy) => {
    const restored = `${copy}-restored`;
    writeFileSync(copy, bytes);
    const db = openDatabase(restored, schema);
    try {
      db.prepare("ATTACH ? AS copy").run(copy);
      validateLedger(parseSections(db.prepare("SELECT name, data FROM copy.ledger_sections").all()));
      for (const table of ["ledger_sections", "sources_history", "banks", "files"]) db.exec(`INSERT INTO main.${table} SELECT * FROM copy.${table}`);
      db.prepare("UPDATE revision SET value = ?").run(newRevision());
    } finally {
      db.close();
    }
    if (existsSync(path)) copyFileSync(path, backupPath(path));
    // What an interrupted write left would be applied to the new file.
    rmSync(`${path}-journal`, { force: true });
    renameSync(restored, path);
  });
}

export function openSqlite(path: string): LedgerStore {
  const db = openDatabase(path, schema);
  const revision = db.prepare("SELECT value FROM revision WHERE id = 1");
  const bump = db.prepare("UPDATE revision SET value = ? WHERE id = 1 AND value = ?");
  const sections = db.prepare("SELECT name, data FROM ledger_sections");
  const upsertSection = db.prepare("INSERT INTO ledger_sections VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET data = excluded.data");
  const deleteSection = db.prepare("DELETE FROM ledger_sections WHERE name = ?");
  const latestSources = db.prepare("SELECT data FROM sources_history ORDER BY id DESC LIMIT 1");
  // The last five imports can be undone, back to the first saved sources but not to an empty ledger.
  const keepSources = db.prepare("INSERT INTO sources_history (data) SELECT data FROM ledger_sections WHERE name = 'sources'");
  const pruneSources = db.prepare("DELETE FROM sources_history WHERE id NOT IN (SELECT id FROM sources_history ORDER BY id DESC LIMIT 5)");
  const dropSources = db.prepare("DELETE FROM sources_history WHERE id = (SELECT MAX(id) FROM sources_history)");
  const banks = db.prepare("SELECT data FROM banks");
  const saveBanks = db.prepare("INSERT INTO banks VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data");

  const fileIds = db.prepare("SELECT id FROM files");
  const file = db.prepare("SELECT gzip FROM files WHERE id = ?");
  const saveFile = db.prepare("INSERT OR IGNORE INTO files VALUES (?, ?)");
  // An undo can bring back a file that a newer one replaced, so its original stays until no kept import names it.
  const pruneFiles = db.prepare(`DELETE FROM files WHERE id NOT IN (
    SELECT key FROM ledger_sections, json_each(data, '$.documents') WHERE name = 'sources'
    UNION SELECT key FROM sources_history, json_each(data, '$.documents'))`);

  function transaction<T>(begin: string, run: () => T) {
    db.exec(begin);
    try {
      const result = run();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  function backup() {
    const copy = backupPath(path);
    // VACUUM INTO writes to an empty file, which keeps the permissions it was made with.
    closeSync(openSync(copy, "wx", 0o600));
    db.prepare("VACUUM INTO ?").run(copy);
    return basename(copy);
  }

  // Saves are validated before they get here, so only what the file held when it was opened needs a check.
  let validated = false;
  const latest = () => Number(revision.get()!.value);
  return {
    revision: latest,
    read(known) {
      return transaction("BEGIN", () => {
        const current = latest();
        if (current === known) return;
        const ledger = parseSections(sections.all());
        if (!validated) validateLedger(ledger);
        validated = true;
        return { revision: current, ledger };
      });
    },
    save(expected, ledger, fields, history) {
      return transaction("BEGIN IMMEDIATE", () => {
        const saved = newRevision();
        if (bump.run(saved, expected).changes !== 1) return;
        if (history === "drop") dropSources.run();
        if (history === "keep") { keepSources.run(); pruneSources.run(); }
        for (const field of fields) {
          if (ledger[field] === undefined) deleteSection.run(field);
          else upsertSection.run(field, JSON.stringify(ledger[field]));
        }
        if (history) pruneFiles.run();
        return saved;
      });
    },
    previousSources() {
      const row = latestSources.get();
      return row ? JSON.parse(String(row.data)) : undefined;
    },
    banks() {
      const row = banks.get();
      return row ? JSON.parse(String(row.data)) : undefined;
    },
    saveBanks: (state) => void saveBanks.run(JSON.stringify(state)),
    fileIds: () => fileIds.all().map(({ id }) => String(id)),
    file(id) {
      const row = file.get(id);
      return row ? gunzipSync(row.gzip as Uint8Array) : undefined;
    },
    saveFile: (id, bytes) => void saveFile.run(id, gzipSync(bytes)),
    backup,
    download: () => withFile(path, (copy) => {
      db.prepare("VACUUM INTO ?").run(copy);
      return readFileSync(copy);
    }),
    close() { db.close(); },
  };
}
