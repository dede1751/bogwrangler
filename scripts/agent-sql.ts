import { execFile } from "node:child_process";
import type { sqlTables } from "./agent-data";

// Runs in a process of its own, without file access or this server's environment: a slow query can then be stopped, and
// nothing a query does can reach a ledger file.
const program = `
const { DatabaseSync } = require("node:sqlite");
let input = "";
process.stdin.setEncoding("utf8").on("data", (chunk) => input += chunk).on("end", () => {
  let result;
  try {
    const { tables, sql, limit } = JSON.parse(input), db = new DatabaseSync(":memory:");
    db.exec("BEGIN");
    for (const [name, { columns, rows }] of Object.entries(tables)) {
      db.exec("CREATE TABLE " + name + " (" + columns.join(", ") + ")");
      const insert = db.prepare("INSERT INTO " + name + " VALUES (" + columns.map(() => "?").join(", ") + ")");
      for (const row of rows) insert.run(...row);
    }
    db.exec("COMMIT");
    const rows = [];
    let more = false;
    for (const row of db.prepare(sql).iterate()) {
      if (rows.length === limit) { more = true; break; }
      rows.push(row);
    }
    result = { rows, more };
  } catch (error) { result = { error: error.message }; }
  process.stdout.write(JSON.stringify(result));
});`;

/** Answers one SELECT over a copy of the tables. */
export function runSql(tables: ReturnType<typeof sqlTables>, sql: string, limit: number, timeout = 10_000): Promise<{ rows: Record<string, unknown>[]; more: boolean }> {
  // ATTACH, PRAGMA and VACUUM can only start a statement, and only the first statement runs.
  if (!/^\s*(select|with)\b/i.test(sql)) throw new Error("Write one SELECT statement, which may start with WITH.");
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, ["--permission", "--no-warnings", "-e", program], { env: {}, timeout, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024 }, (error, output) => {
      if (error) return reject(new Error(child.killed ? `The query took longer than ${timeout / 1000} seconds.` : "The query failed or returned too much. Select fewer rows or columns."));
      const { error: message, ...result } = JSON.parse(output);
      if (message) reject(new Error(message));
      else resolve(result);
    });
    // A child that stops early closes its input.
    child.stdin!.on("error", () => {}).end(JSON.stringify({ tables, sql, limit }));
  });
}
