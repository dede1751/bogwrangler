// Password login for a fixed set of users. The server keeps only a scrypt hash of each password and signs a user's
// session cookies with a key derived from their hash, so changing a password signs out that user's devices.
import { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

// "scrypt:<log2 N>:<r>:<p>:<salt>:<hash>" in base64url, which has no characters .env files or Compose interpolate.
const hashPattern = /^scrypt:(1[4-9]|20):([1-9]|1[0-6]):([1-4]):([A-Za-z0-9_-]{22,}):([A-Za-z0-9_-]{43})$/;
// Usernames also name the ledger file, so they have no dots or slashes.
export const usernamePattern = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const derive = (password: string, salt: Buffer, cost: number, blockSize: number, parallelism: number) => new Promise<Buffer>((resolve, reject) =>
  scrypt(password.normalize("NFKC"), salt, 32, { N: 2 ** cost, r: blockSize, p: parallelism, maxmem: 256 * 2 ** 20 }, (error, key) => error ? reject(error) : resolve(key)));

/**
 * The token a user's agents send to the MCP endpoint. It follows from their password hash as session cookies do, so
 * nothing more is stored, and changing the password revokes it.
 */
export const agentToken = (user: string, passwordHash: string) => `${user}.${createHmac("sha256", passwordHash).update("bogwrangler agent v1").digest("base64url")}`;

export const minimumPasswordLength = 12;

export async function hashPassword(password: string) {
  if (password.length < minimumPasswordLength) throw new Error(`Use at least ${minimumPasswordLength} characters.`);
  const salt = randomBytes(16);
  return ["scrypt", 15, 8, 1, salt.toString("base64url"), (await derive(password, salt, 15, 8, 1)).toString("base64url")].join(":");
}

async function verifyPassword(passwordHash: string, password: string) {
  const [, cost, blockSize, parallelism, salt, expected] = passwordHash.match(hashPattern)!;
  const actual = await derive(password, Buffer.from(salt, "base64url"), Number(cost), Number(blockSize), Number(parallelism));
  return timingSafeEqual(actual, Buffer.from(expected, "base64url"));
}

/** Reads "name:hash" entries separated by commas or whitespace, as `npm run add-user` prints them. */
export function parseUsers(text: string) {
  const users: Record<string, string> = {};
  for (const entry of text.split(/[\s,]+/).filter(Boolean)) {
    const [name, passwordHash] = [entry.slice(0, entry.indexOf(":")), entry.slice(entry.indexOf(":") + 1)];
    if (!usernamePattern.test(name) || !hashPattern.test(passwordHash) || users[name]) throw new Error(`Invalid user entry for "${name}". Create one with npm run add-user.`);
    users[name] = passwordHash;
  }
  return users;
}

const day = 86400;
const sessionDays = 90;
// A session in use is renewed once less than this remains, so a device used every few months stays signed in.
const renewDays = 60;
// Failed sign-ins allowed per user and window; signed-in devices are unaffected. Unknown names share one count.
const failureLimit = 10;
const failureWindow = 15 * 60 * 1000;

/** The install manifest and its icons, which load without a session; the service worker precaches them too. */
export const installFiles = ["/manifest.webmanifest", "/icon.svg", "/icon-192.png", "/icon-512.png"];

export interface AuthOptions { users: Record<string, string>; secureCookie?: boolean }
export interface Session { user: string; expires: number }

export function createAuth({ users, secureCookie = true }: AuthOptions) {
  if (!Object.keys(users).length) throw new Error("No users. Create one with npm run add-user and add it to BOGWRANGLER_USERS.");
  for (const [name, passwordHash] of Object.entries(users))
    if (!usernamePattern.test(name) || !hashPattern.test(passwordHash)) throw new Error(`Invalid user entry for "${name}". Create one with npm run add-user.`);
  const keys = new Map(Object.entries(users).map(([name, passwordHash]) => [name, createHmac("sha256", passwordHash).update("bogwrangler session v2").digest()]));
  // Unknown names are checked against this, so they take as long to reject as a wrong password.
  const unknownHash = Object.values(users)[0];
  const cookieName = secureCookie ? "__Host-bogwrangler" : "bogwrangler";
  const failures = new Map<string, number[]>();
  const sign = (user: string, expires: number) => createHmac("sha256", keys.get(user)!).update(`session:${user}:${expires}`).digest("base64url");

  function cookie(value: string, maxAge: number) {
    return `${cookieName}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Strict${secureCookie ? "; Secure" : ""}`;
  }

  /** The signed-in user and the session's expiry in seconds, when the request carries a valid session cookie. */
  function session(cookieHeader = ""): Session | undefined {
    const value = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    const [version, user, expiresText, mac] = value?.split(".") ?? [];
    const expires = Number(expiresText);
    const now = Date.now() / 1000;
    if (version !== "v2" || !keys.has(user) || !/^\d{10}$/.test(expiresText ?? "") || expires <= now || expires > now + sessionDays * day + 60 || !mac) return;
    const expected = Buffer.from(sign(user, expires));
    const actual = Buffer.from(mac);
    return actual.length === expected.length && timingSafeEqual(actual, expected) ? { user, expires } : undefined;
  }

  function issue(user: string) {
    const expires = Math.floor(Date.now() / 1000) + sessionDays * day;
    return cookie(`v2.${user}.${expires}.${sign(user, expires)}`, sessionDays * day);
  }

  /** The user whose agent token an Authorization header carries. */
  function agent(header = ""): string | undefined {
    const [, token, user] = /^Bearer (([^.\s]+)\.\S+)$/i.exec(header) ?? [];
    if (!token || !Object.hasOwn(users, user)) return;
    const expected = Buffer.from(agentToken(user, users[user])), actual = Buffer.from(token);
    return actual.length === expected.length && timingSafeEqual(actual, expected) ? user : undefined;
  }

  return {
    session, agent,
    /** A fresh cookie when the session is valid but due for renewal. */
    renewal: ({ user, expires }: Session) => expires - Date.now() / 1000 < renewDays * day ? issue(user) : undefined,
    signOut: () => cookie("", 0),
    /** Checks a user's password, returning a session cookie, or "limited" after too many recent failures. */
    async signIn(username: string, password: string): Promise<string | "limited" | undefined> {
      const known = Object.hasOwn(users, username);
      const now = Date.now();
      const key = known ? username : "";
      const recent = failures.get(key) ?? failures.set(key, []).get(key)!;
      while (recent.length && recent[0] <= now - failureWindow) recent.shift();
      if (recent.length >= failureLimit) return "limited";
      // Count the attempt before checking it, so parallel guesses cannot exceed the limit.
      recent.push(now);
      if (!password || password.length > 1024) return;
      const valid = await verifyPassword(known ? users[username] : unknownHash, password);
      if (!known || !valid) return;
      recent.splice(recent.indexOf(now), 1);
      return issue(username);
    },
  };
}
