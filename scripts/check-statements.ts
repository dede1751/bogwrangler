// Parses every statement file under the given folders (default: data/statements/), merges them and reports what the merge found.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "../src/sources";
import { collisions, coverageGaps, entries, merge, reconcile, type Blob } from "../src/core/sources";

const folders = process.argv.slice(2).length ? process.argv.slice(2) : ["data/statements"];
const files = (await Promise.all(folders.map(async (folder) => (await readdir(folder, { recursive: true }))
  .filter((name) => /\.(pdf|csv|xlsx)$/i.test(name)).map((name) => join(folder, name))))).flat().sort();
if (!files.length) throw new Error(`No statement files found under ${folders.join(", ")}`);
const blobs: Blob[] = [];
let failures = 0;
for (const file of files) try {
  const bytes = new Uint8Array(await readFile(file));
  blobs.push(await parse({ filename: basename(file), bytes, id: createHash("sha256").update(bytes).digest("hex") }));
} catch (error) {
  console.error(basename(file), error instanceof Error ? error.message : error);
  failures++;
}
const blob = merge(...blobs);
if (!isDeepStrictEqual(entries(merge(...[...blobs].reverse())), entries(blob))) {
  console.error("Merge results differ by order");
  failures++;
}
const { checkpoints, problems } = reconcile(blob), twins = collisions(blob);
console.log(`${files.length} files, ${entries(blob).length} movements, ${checkpoints} balances`);
for (const o of twins) console.error("Twins given one ID:", o.account, o.amount, o.description);
for (const e of coverageGaps(blob)) console.log("Only in", e.formats.join(", "), e.account, e.dates, e.amount, e.description);
for (const p of problems) console.error(`Balance: ${p.account} ${p.from} to ${p.to} off by ${p.difference / 100}`);
if (failures || problems.length || twins.length) process.exitCode = 1;
