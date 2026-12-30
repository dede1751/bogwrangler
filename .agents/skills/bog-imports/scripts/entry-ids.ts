// Prints the entry ID and format of every movement in the statement files under a folder (default: data/statements/), and nothing else about them.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parse } from "../../../../src/sources";

const folder = process.argv[2] ?? "data/statements";
const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter(({ name }) => /\.(pdf|csv|xlsx)$/i.test(name));
const keys = new Set<string>();
for (const { parentPath, name } of files) {
  // A file that can't be read has no IDs; check:statements reports it.
  const blob = await parse({ filename: name, bytes: new Uint8Array(readFileSync(join(parentPath, name))), id: name }).catch(() => undefined);
  for (const { format, observations } of Object.values(blob?.documents ?? {})) for (const { entry } of observations) keys.add(`${entry}|${format}`);
}
console.log([...keys].sort().join("\n"));
