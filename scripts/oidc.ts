// Sign-in at an OpenID Connect provider: the authorization code flow with PKCE.
import { createHash } from "node:crypto";
import { randomToken, usernamePattern } from "./auth";

export type Oidc = ReturnType<typeof createOidc>;

async function request(url: string, init?: RequestInit) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${url} answered ${response.status} ${body.error ?? ""}`.trim());
  return body;
}

export function createOidc({ issuer, clientId, clientSecret }: { issuer: string; clientId: string; clientSecret: string }) {
  const { protocol, hostname } = new URL(issuer);
  // The ID token is trusted because it comes straight from the provider, which only HTTPS proves.
  if (protocol !== "https:" && hostname !== "localhost" && hostname !== "127.0.0.1") throw new Error("The sign-in provider needs an HTTPS address.");
  /** The provider's addresses, read at each sign-in, so the app starts and runs without the provider. */
  async function discover(): Promise<{ authorization_endpoint: string; token_endpoint: string }> {
    const provider = await request(`${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`);
    if (provider.issuer !== issuer) throw new Error(`The provider calls itself ${provider.issuer}, not ${issuer}.`);
    return provider;
  }

  return {
    /** The provider's address to send the browser to, and what `finish` needs from the same browser. */
    async start(redirectUri: string) {
      const state = randomToken(), verifier = randomToken(), url = new URL((await discover()).authorization_endpoint);
      for (const [name, value] of Object.entries({
        response_type: "code", client_id: clientId, redirect_uri: redirectUri, scope: "openid profile", state,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
      })) url.searchParams.set(name, value);
      return { url: url.href, pending: `${state}.${verifier}` };
    },
    /** Exchanges the code the browser came back with, and returns the username. */
    async finish(query: URLSearchParams, pending: string, redirectUri: string): Promise<string> {
      const [state, verifier] = pending.split("."), code = query.get("code");
      if (!state || !verifier || query.get("state") !== state) throw new Error("This browser started no such sign-in, or over 10 minutes ago.");
      if (!code) throw new Error(`The provider refused the sign-in: ${query.get("error")} ${query.get("error_description") ?? ""}`);
      const { id_token: idToken } = await request((await discover()).token_endpoint, {
        method: "POST",
        headers: { Authorization: `Basic ${Buffer.from([clientId, clientSecret].map(encodeURIComponent).join(":")).toString("base64")}` },
        body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier }),
      });
      const claims = JSON.parse(Buffer.from(String(idToken).split(".")[1] ?? "", "base64url").toString("utf8"));
      if (claims.iss !== issuer || ![claims.aud].flat().includes(clientId) || !(claims.exp > Date.now() / 1000)) throw new Error("The provider's ID token is not for this app.");
      // Not `sub`, which some providers make up: Dex encodes an ID in it.
      const name = claims.preferred_username;
      if (typeof name !== "string" || !usernamePattern.test(name)) throw new Error("The provider's username cannot name a ledger.");
      return name;
    },
  };
}
