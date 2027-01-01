// Who is signed in. An OpenID Connect provider checks passwords (oidc.ts); this keeps the sessions and agents that follow from
// a sign-in, as hashes. A token made in Settings is also kept readable: it opens no more than the ledger beside this database.
import { createHash, randomBytes } from "node:crypto";
import { agentNamed, agents, type Agent, type Connection } from "../src/core/agents";
import { openDatabase } from "./ledger-store";

// Usernames also name the ledger file, so they have no slashes and don't start with a dot.
export const usernamePattern = /^[a-z0-9][a-z0-9._-]{0,63}$/;

// The provider is asked again this often. A closed account loses its sessions and its agents with it by then.
const signInSeconds = 30 * 86400;
// A refresh token works once, and then a minute longer for the agent's other processes.
export const accessSeconds = 3600;
const reuseSeconds = 60;
const sessionCookie = "__Host-bogwrangler", loginCookie = "__Host-bogwrangler-login";
const now = () => Math.floor(Date.now() / 1000);
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
export const randomToken = () => randomBytes(32).toString("base64url");

// Lax, since the provider's redirect comes from another site; the server refuses other sites' writes itself. Browsers keep
// Secure cookies over HTTPS and, except Safari, on localhost.
const cookie = (name: string, value: string, maxAge: number) => `${name}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Lax; Secure`;
const readCookie = (name: string, header = "") =>
  header.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1) ?? "";

/** What a sign-in needs again when the provider sends the browser back, and the page it then opens. */
export const startLogin = (pending: string, page: string) => cookie(loginCookie, `${pending}~${page}`, 600);
export const pendingLogin = (header?: string) => readCookie(loginCookie, header).split("~");

export type Auth = ReturnType<typeof openAuth>;

/** With `devUser`, for development, everyone is signed in as that user. */
export function openAuth(path: string, devUser?: string) {
  const db = openDatabase(path, `
    CREATE TABLE IF NOT EXISTS users (name TEXT PRIMARY KEY, signed_in INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user TEXT NOT NULL, created INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS connections (id TEXT PRIMARY KEY, user TEXT NOT NULL, client TEXT NOT NULL, agent TEXT NOT NULL, name TEXT NOT NULL,
      created INTEGER NOT NULL, used INTEGER, token TEXT, UNIQUE (user, client)) STRICT;
    CREATE TABLE IF NOT EXISTS connection_tokens (hash TEXT PRIMARY KEY, connection TEXT NOT NULL REFERENCES connections ON DELETE CASCADE,
      kind TEXT NOT NULL, expires INTEGER) STRICT;
  `);
  const seen = db.prepare("INSERT INTO users (name, signed_in) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET signed_in = excluded.signed_in");
  const addSession = db.prepare("INSERT INTO sessions VALUES (?, ?, ?)");
  const findSession = db.prepare("SELECT user AS name FROM sessions WHERE hash = ? AND created > ?");
  const dropSession = db.prepare("DELETE FROM sessions WHERE hash = ?");
  const dropExpired = db.prepare("DELETE FROM sessions WHERE created <= ?");
  const findToken = db.prepare(`SELECT connections.id, user FROM connection_tokens JOIN connections ON connections.id = connection JOIN users ON users.name = user
    WHERE hash = ? AND kind = ? AND (expires IS NULL OR expires > ?) AND signed_in > ?`);
  const addToken = db.prepare("INSERT INTO connection_tokens VALUES (?, ?, ?, ?)");
  const shortenToken = db.prepare("UPDATE connection_tokens SET expires = min(expires, ?) WHERE hash = ?");
  const dropOldTokens = db.prepare("DELETE FROM connection_tokens WHERE expires <= ?");
  const connectionsOf = db.prepare("SELECT id, agent, name, created, used, token FROM connections WHERE user = ? ORDER BY created DESC");
  const addConnection = db.prepare("INSERT OR REPLACE INTO connections VALUES (?, ?, ?, ?, ?, ?, NULL, ?)");
  const dropConnection = db.prepare("DELETE FROM connections WHERE user = ? AND id = ?");
  const dropOldConnections = db.prepare("DELETE FROM connections WHERE id NOT IN (SELECT connection FROM connection_tokens)");
  const use = db.prepare("UPDATE connections SET used = ? WHERE id = ?");
  const oldest = () => now() - signInSeconds;
  if (devUser) seen.run(devUser, now());

  const find = (token: string, kind: "access" | "refresh") => findToken.get(digest(token), kind, now(), oldest()) as { id: string; user: string } | undefined;
  /** Replaces the same client's connection, and its tokens with it. */
  function connect(user: string, client: string, agent: Agent, name: string, token: string | null = null) {
    const id = randomToken();
    addConnection.run(id, user, client, agent, name, now(), token);
    return id;
  }
  function tokensFor(connection: string) {
    const access = randomToken(), refresh = randomToken();
    addToken.run(digest(access), connection, "access", now() + accessSeconds);
    addToken.run(digest(refresh), connection, "refresh", now() + signInSeconds);
    return { access, refresh };
  }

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
    /** The user an agent's Authorization header acts for. */
    agent(header = "") {
      const found = find(/^Bearer (\S+)$/i.exec(header)?.[1] ?? "", "access");
      if (found) use.run(now(), found.id);
      return devUser ?? found?.user;
    },
    /** What may use the user's ledger, the latest first. */
    connections(user: string) {
      dropOldTokens.run(now());
      dropOldConnections.run();
      const time = (seconds: unknown) => new Date(Number(seconds) * 1000).toISOString();
      return connectionsOf.all(user).map(({ id, agent, name, created, used, token }): Connection =>
        ({ id: String(id), agent: agent as Agent, name: String(name), created: time(created), ...(used && { used: time(used) }), ...(token && { token: String(token) }) }));
    },
    disconnect: (user: string, id: string) => void dropConnection.run(user, id),
    /** Makes the token of one of the user's agents, which ends its one before. */
    newAgentToken(user: string, agent: Agent) {
      const token = randomToken();
      addToken.run(digest(token), connect(user, `token:${agent}`, agent, agents[agent], token), "access", null);
      return token;
    },
    /** Connects an agent the user has just allowed, and returns its first tokens. */
    allowClient: (user: string, client: string, name: string) => tokensFor(connect(user, client, agentNamed(name), name)),
    /** Exchanges a refresh token for new tokens. */
    refresh(token: string) {
      const found = find(token, "refresh");
      if (!found) return;
      shortenToken.run(now() + reuseSeconds, digest(token));
      return tokensFor(found.id);
    },
    close: () => db.close(),
  };
}
