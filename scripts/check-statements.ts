// Parses every statement file under the given folders (default: data/statements/), merges them and reports what the merge found.
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { parseAll } from "../src/sources";
import { sha256 } from "../src/sources/common";
import { collisions, coverageGaps, entries, merge, reconcile, type Blob } from "../src/core/sources";

const folders = process.argv.slice(2).length ? process.argv.slice(2) : ["data/statements"];
const files = (await Promise.all(folders.map(async (folder) => (await readdir(folder, { recursive: true }))
  .filter((name) => /\.(pdf|csv|xlsx)$/i.test(name)).map((name) => join(folder, name))))).flat().sort();
if (!files.length) throw new Error(`No statement files found under ${folders.join(", ")}`);
const blobs: Blob[] = [];
let failures = 0;
const inputs = await Promise.all(files.map(async (file) => {
  const bytes = new Uint8Array(await readFile(file));
  return { filename: basename(file), bytes, id: await sha256(bytes) };
}));
for (const { input, result } of await parseAll(inputs)) {
  if (result instanceof Error) { console.error(input.filename, result.message); failures++; }
  else blobs.push(result);
}
const blob = merge(...blobs);
const canonical = (value: unknown) => JSON.stringify(value, (_, v) =>
  v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v);
const expected = canonical(blob);
if ([merge(...[...blobs].reverse()), blobs.reduce((result, next) => merge(result, next), merge()), merge(blob, blob)]
  .some((result) => canonical(result) !== expected)) {
  console.error("Merge results differ by order, batch size, or repetition");
  failures++;
}
const { checkpoints, problems } = reconcile(blob), twins = collisions(blob);
console.log(`${files.length} files, ${entries(blob).length} movements, ${checkpoints} balances`);
for (const o of twins) console.error("Twins given one ID:", o.account, o.amount, o.description);
for (const e of coverageGaps(blob)) console.log("Only in", e.formats.join(", "), e.account, e.dates, e.amount, e.description);
for (const p of problems) console.error(`Balance: ${p.account} ${p.from} to ${p.to} off by ${p.difference / 100}`);
if (failures || problems.length || twins.length) process.exitCode = 1;
