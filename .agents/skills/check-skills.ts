// Checks the agent skills and guides against the repo: npm run check:skills
//
// Finds what went stale (missing files, broken links, unknown skills, npm scripts, functions, environment variables, API
// paths and error messages) and bloat (size budgets). Exit code 1 if anything is found. Not part of npm test: the Docker image has no skills.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const skillLines = 250; // SKILL.md budget; move detail to references/
const descriptionLength = 1024; // the skill format's limit
const allDescriptions = 10_000; // every description is loaded into every session

const skillsRoot = import.meta.dirname, repo = resolve(skillsRoot, "../..");
const read = (path: string) => readFileSync(path, "utf8");
const files = (folder: string) => readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
const problems: string[] = [];

const skills = readdirSync(skillsRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name).sort();
let described = 0;
for (const skill of skills) {
  const path = join(skillsRoot, skill, "SKILL.md");
  if (!existsSync(path)) { problems.push(`${skill}: no SKILL.md`); continue; }
  const text = read(path), [, name, description] = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(text) ?? [];
  if (!description) { problems.push(`${skill}/SKILL.md: bad frontmatter`); continue; }
  if (name !== skill) problems.push(`${skill}/SKILL.md: name "${name}" is not the folder's`);
  // Unquoted YAML ends a value at ": " and " #".
  if (/: | #/.test(description)) problems.push(`${skill}/SKILL.md: ": " or " #" in the description breaks its YAML`);
  if (description.length > descriptionLength) problems.push(`${skill}/SKILL.md: description has ${description.length} characters, over ${descriptionLength}`);
  described += description.length;
  const lines = text.split("\n").length - 1;
  if (lines > skillLines) problems.push(`${skill}/SKILL.md: ${lines} lines, over ${skillLines}; move detail to references/`);
}
if (described > allDescriptions) problems.push(`All descriptions: ${described} characters, over ${allDescriptions}; shorten them`);

const scripts: Record<string, string> = JSON.parse(read(join(repo, "package.json"))).scripts;
const code = [
  ...["src", "scripts", "tests"].flatMap((folder) => files(join(repo, folder))).filter((path) => /\.(ts|js|css|sh)$/.test(path)),
  ...["vite.config.ts", "Dockerfile", "compose.yaml", ".env.example"].map((name) => join(repo, name)),
].map(read).join("\n");
const words = new Set(code.match(/[A-Za-z_$][\w$]*/g));
const topFolders = /^(?:src|scripts|tests|public|\.agents|\.claude|\.github)\//;
const known = (path: string) => existsSync(join(repo, path));

const guides = [...["AGENTS.md", "README.md"].map((name) => join(repo, name)), ...files(skillsRoot).filter((path) => path.endsWith(".md"))];
for (const path of guides) {
  const text = read(path), report = (problem: string) => problems.push(`${relative(repo, path)}: ${problem}`);
  for (const [, link] of text.matchAll(/(?:\]\(|(?:src|href)=")([^)#"\s]+)/g))
    if (!/^[a-z]+:/.test(link) && !existsSync(resolve(dirname(path), link))) report(`broken link ${link}`);
  for (const [, script] of text.matchAll(/npm run ([\w:-]+)/g)) if (!scripts[script]) report(`no npm script "${script}"`);
  for (const [name] of text.matchAll(/\bbog-[a-z][a-z-]*[a-z]\b/g)) if (!skills.includes(name)) report(`no skill "${name}"`);
  for (const [name] of text.matchAll(/\bBOGWRANGLER_[A-Z_]+/g)) if (!words.has(name)) report(`${name} is not in the code`);
  for (const [name] of text.matchAll(/(?<![\w./-])(?:src|scripts|tests)\/[\w./-]*\w/g)) if (!known(name) && !existsSync(resolve(dirname(path), name))) report(`no file ${name}`);
  // Tables of error messages quote them as the code has them; "..." stands for a value.
  for (const [, rows] of text.matchAll(/^\| (?:Status and message|Message) \|.*\n\|[-|]+\n((?:\|.*\n)+)/gm))
    for (const row of rows.trim().split("\n")) for (const [, message] of row.split(" | ")[0].matchAll(/`([^`]+)`/g))
      for (const part of message.split("...").map((part) => part.trim())) if (/\w \w/.test(part) && !code.includes(part)) report(`no message "${part}" in the code`);
  // Inline code: paths, API addresses, and names written in camelCase or as a call.
  for (const [, token] of text.replace(/```[\s\S]*?```/g, "").matchAll(/`([^`\n]+)`/g)) {
    if (topFolders.test(token) && !/[<*\s]/.test(token)) { if (!known(token)) report(`no file ${token}`); }
    else if (/^\/api\//.test(token)) {
      const address = token.replace(/<.*/, ""), at = address.lastIndexOf("/") + 1;
      // The code may take the last part as an action, as in /api/banks/connect.
      if (!code.includes(address) && !(code.includes(address.slice(0, at) + '"') && words.has(address.slice(at)))) report(`${token} is not in the code`);
    }
    else {
      const name = /^([a-z]+(?:[A-Z][a-z]*)+)$|^([a-z]\w*)\(.*\)$/.exec(token), found = name?.[1] ?? name?.[2];
      if (found && !words.has(found)) report(`${found} is not in the code`);
    }
  }
}

console.log([...new Set(problems)].join("\n") || "ok");
process.exitCode = problems.length ? 1 : 0;
