import { createInterface } from "node:readline/promises";
import { hashPassword, minimumPasswordLength, usernamePattern } from "./auth";

const input = createInterface({ input: process.stdin, terminal: true });
async function ask(prompt: string) {
  process.stdout.write(prompt);
  const answer = await input.question("");
  process.stdout.write("\n");
  return answer;
}
try {
  const username = (await ask("Username: ")).trim();
  if (!usernamePattern.test(username)) throw new Error("Use up to 32 lowercase letters, digits, - and _, starting with a letter or digit.");
  const password = await ask(`Password (at least ${minimumPasswordLength} characters): `);
  if (password !== await ask("Repeat password: ")) throw new Error("The passwords differ.");
  console.log(`Add this entry to BOGWRANGLER_USERS in .env, separated from others by a comma:\n${username}:${await hashPassword(password)}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  input.close();
}
