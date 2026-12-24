// Prints the entry ID and format of every movement in the statement files under a folder (default: statements/), and nothing else about them.
// Compare the output from before and after a parser change to see whether existing payments keep their IDs and so their labels:
//   node --import tsx .agents/skills/bog-imports/scripts/entry-ids.ts > <scratch folder>/before.txt
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseAll } from "../../../../src/sources";
import { sha256 } from "../../../../src/sources/common";

const folder = process.argv[2] ?? "statements";
const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter(({ name }) => /\.(pdf|csv|xlsx)$/i.test(name));
const inputs = await Promise.all(files.map(async ({ parentPath, name }) => {
  const bytes = new Uint8Array(readFileSync(join(parentPath, name)));
  return { filename: name, bytes, id: await sha256(bytes) };
}));
const keys = new Set<string>();
for (const { result } of await parseAll(inputs)) if (!(result instanceof Error)) for (const key of Object.keys(result.observations)) keys.add(key);
console.log([...keys].sort().join("\n"));
