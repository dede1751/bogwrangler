// Who is signed in. An OpenID Connect provider checks passwords (oidc.ts); this keeps the sessions and agent tokens that
// follow from a sign-in, as hashes, so that neither the database nor a copy of it lets anyone in.
import { createHash, randomBytes } from "node:crypto";
import type { Agent } from "../src/core/agents";
import { openDatabase } from "./ledger-store";

// Usernames also name the ledger file, so they have no slashes and don't start with a dot.
export const usernamePattern = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** The install manifest and its icons, which load without a session; the service worker precaches them too. */
export const installFiles = ["/manifest.webmanifest", "/icon.svg", "/icon-192.png", "/icon-512.png"];

// The provider is asked again this often. A closed account loses its sessions and its agents with it by then.
const signInSeconds = 30 * 86400;
const sessionCookie = "__Host-bogwrangler", loginCookie = "__Host-bogwrangler-login";
const now = () => Math.floor(Date.now() / 1000);
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
export const randomToken = () => randomBytes(32).toString("base64url");

// Lax, since the provider's redirect comes from another site; the server refuses other sites' writes itself. Browsers keep
// Secure cookies over HTTPS and, except Safari, on localhost.
const cookie = (name: string, value: string, maxAge: number) => `${name}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Lax; Secure`;
const readCookie = (name: string, header = "") =>
  header.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1) ?? "";

/** What a sign-in needs again when the provider sends the browser back. */
export const startLogin = (pending: string) => cookie(loginCookie, pending, 600);
export const pendingLogin = (header?: string) => readCookie(loginCookie, header);

export type Auth = ReturnType<typeof openAuth>;

/** With `devUser`, for development, everyone is signed in as that user. */
export function openAuth(path: string, devUser?: string) {
  const db = openDatabase(path, `
    CREATE TABLE IF NOT EXISTS users (name TEXT PRIMARY KEY, signed_in INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user TEXT NOT NULL, created INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS agents (user TEXT NOT NULL, agent TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, PRIMARY KEY (user, agent)) STRICT;
  `);
  const seen = db.prepare("INSERT INTO users (name, signed_in) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET signed_in = excluded.signed_in");
  const active = db.prepare("SELECT name FROM users WHERE signed_in > ?");
  const addSession = db.prepare("INSERT INTO sessions VALUES (?, ?, ?)");
  const findSession = db.prepare("SELECT user AS name FROM sessions WHERE hash = ? AND created > ?");
  const dropSession = db.prepare("DELETE FROM sessions WHERE hash = ?");
  const dropExpired = db.prepare("DELETE FROM sessions WHERE created <= ?");
  const findAgent = db.prepare("SELECT name FROM users JOIN agents ON user = name WHERE hash = ? AND signed_in > ?");
  const agentsOf = db.prepare("SELECT agent FROM agents WHERE user = ?");
  const setAgent = db.prepare("INSERT OR REPLACE INTO agents VALUES (?, ?, ?)");
  const oldest = () => now() - signInSeconds;
  if (devUser) seen.run(devUser, now());

  return {
    /** Starts a session for someone the provider has just confirmed, and returns its cookie. */
    signIn(name: string) {
      const token = randomToken();
      dropExpired.run(oldest());
      seen.run(name, now());
      addSession.run(digest(token), name, now());
      return cookie(sessionCookie, token, signInSeconds);
    },
    /** The user a Cookie header signs in. */
    session: (header?: string) => devUser ?? findSession.get(digest(readCookie(sessionCookie, header)), oldest())?.name as string | undefined,
    signOut(header?: string) {
      dropSession.run(digest(readCookie(sessionCookie, header)));
      return cookie(sessionCookie, "", 0);
    },
    /** Everyone who signed in lately. */
    users: () => active.all(oldest()).map(({ name }) => String(name)),
    /** The user an agent's Authorization header acts for. */
    agent: (header = "") => devUser ?? findAgent.get(digest(/^Bearer (\S+)$/i.exec(header)?.[1] ?? ""), oldest())?.name as string | undefined,
    /** The user's agents that have a token. */
    agents: (name: string) => agentsOf.all(name).map(({ agent }) => agent as Agent),
    /** Makes the token of one of the user's agents, which ends its one before, and returns it. It can't be read again. */
    newAgentToken(name: string, agent: Agent) {
      const token = randomToken();
      setAgent.run(name, agent, digest(token));
      return token;
    },
    close: () => db.close(),
  };
}
