// Lets agents sign in with OAuth 2.1, as the MCP specification asks. The user allows one from their own session, and the
// agent gets a token like one made in Settings. Any agent can register any name and address, so nothing about it is kept.
import { createHash } from "node:crypto";
import { z } from "zod";
import { agentNamed } from "../src/core/agents";
import { randomToken, type Auth } from "./auth";

export const oauthPaths = { authorize: "/api/oauth/authorize", token: "/api/oauth/token", register: "/api/oauth/register" };
export const serverMetadata = (issuer: string) => ({
  issuer, authorization_endpoint: issuer + oauthPaths.authorize, token_endpoint: issuer + oauthPaths.token, registration_endpoint: issuer + oauthPaths.register,
  response_types_supported: ["code"], grant_types_supported: ["authorization_code"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"],
});

/** What an agent asks for. Its client ID is its name, and only HTTPS or this computer gets an answer. */
export const agentRequest = z.object({
  client_id: z.string().min(1).max(100), state: z.string().optional(), response_type: z.literal("code"),
  redirect_uri: z.url({ protocol: /^https?$/ }).transform((address) => new URL(address)).refine(({ protocol, hostname }) => protocol === "https:" || ["localhost", "127.0.0.1"].includes(hostname)),
  code_challenge: z.string().regex(/^[\w-]{43}$/), code_challenge_method: z.literal("S256"),
});
export type AgentRequest = z.infer<typeof agentRequest>;

export function createOAuth(auth: Auth) {
  const codes = new Map<string, { user: string; name: string; challenge: string }>();
  return {
    /** The agent's address, with the user's answer. */
    answer(user: string, { client_id: name, redirect_uri, state, code_challenge: challenge }: AgentRequest, allowed: boolean) {
      const url = new URL(redirect_uri), code = randomToken();
      if (allowed) {
        codes.set(code, { user, name, challenge });
        setTimeout(() => codes.delete(code), 60_000).unref();
        url.searchParams.set("code", code);
      } else url.searchParams.set("error", "access_denied");
      if (state) url.searchParams.set("state", state);
      return url.href;
    },
    /** Exchanges a code for the agent's token, once. */
    token(form: URLSearchParams) {
      const code = form.get("code") ?? "", asked = codes.get(code);
      codes.delete(code);
      if (asked && createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") === asked.challenge) return auth.newAgentToken(asked.user, agentNamed(asked.name));
    },
  };
}
