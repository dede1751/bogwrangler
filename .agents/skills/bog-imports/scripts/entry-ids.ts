// Prints the entry ID and format of every movement in the statement files under a folder (default: data/statements/), and nothing else about them.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseAll } from "../../../../src/sources";
import { sha256 } from "../../../../src/sources/common";

const folder = process.argv[2] ?? "data/statements";
const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter(({ name }) => /\.(pdf|csv|xlsx)$/i.test(name));
const inputs = await Promise.all(files.map(async ({ parentPath, name }) => {
  const bytes = new Uint8Array(readFileSync(join(parentPath, name)));
  return { filename: name, bytes, id: await sha256(bytes) };
}));
const keys = new Set<string>();
for (const { result } of await parseAll(inputs)) if (!(result instanceof Error)) for (const { format, observations } of Object.values(result.documents))
  for (const { entry } of observations) keys.add(`${entry}|${format}`);
console.log([...keys].sort().join("\n"));
