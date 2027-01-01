// The OAuth 2.1 server that agents sign in with, as the MCP authorization spec asks. The user allows an agent in the browser,
// where the app's own session says who they are, so the sign-in provider needs to know nothing about agents.
import { createHash } from "node:crypto";
import { isRecord } from "../src/core/model";
import { accessSeconds, randomToken, type Auth } from "./auth";

/** What the user is asked to allow. */
export interface Request { client: string; name: string; redirect: string; state?: string; challenge: string }

/** An error in the form OAuth clients read. */
export class OAuthError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

const codeSeconds = 60;
const loopback = new Set(["localhost", "127.0.0.1"]);

function redirectUrl(address: unknown) {
  const url = typeof address === "string" && URL.canParse(address) ? new URL(address) : undefined;
  return url && !url.hash && !url.username && (url.protocol === "https:" || url.protocol === "http:" && loopback.has(url.hostname)) ? url : undefined;
}
/** An agent on this computer listens on another port each time. */
function sameRedirect(registered: string, asked: string) {
  const [a, b] = [registered, asked].map((address) => {
    const url = redirectUrl(address);
    if (url?.protocol === "http:") url.port = "";
    return url?.href;
  });
  return Boolean(a) && a === b;
}

/** Anyone may register, so nothing is kept: the client ID carries the agent's name and addresses. */
function readClient(id: string) {
  try {
    const [name, redirects] = JSON.parse(Buffer.from(id, "base64url").toString("utf8"));
    if (typeof name === "string" && Array.isArray(redirects) && redirects.every(redirectUrl)) return { name, redirects: redirects as string[] };
  } catch { /* Not an ID made here. */ }
}

export function createOAuth(auth: Auth) {
  const codes = new Map<string, Request & { user: string; expires: number }>();
  const answer = ({ access, refresh }: { access: string; refresh: string }) =>
    ({ access_token: access, token_type: "Bearer", expires_in: accessSeconds, refresh_token: refresh });
  /** The agent's address, with the answer and, as RFC 9207 asks, with who gives it. */
  function back({ redirect, state }: Pick<Request, "redirect" | "state">, issuer: string, values: Record<string, string>) {
    const url = new URL(redirect);
    for (const [name, value] of Object.entries({ ...values, ...(state !== undefined && { state }), iss: issuer })) url.searchParams.set(name, value);
    return url.href;
  }

  return {
    register(metadata: unknown) {
      const { client_name: name = "Unnamed agent", redirect_uris: redirects } = isRecord(metadata) ? metadata : {};
      if (typeof name !== "string" || !name.trim() || name.length > 100) throw new OAuthError("invalid_client_metadata", "client_name needs 1 to 100 characters.");
      if (!Array.isArray(redirects) || !redirects.length || !redirects.every(redirectUrl))
        throw new OAuthError("invalid_redirect_uri", "redirect_uris needs addresses with HTTPS or on localhost.");
      return {
        client_id: Buffer.from(JSON.stringify([name, redirects])).toString("base64url"), client_name: name, redirect_uris: redirects,
        grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none",
      };
    },
    /** Checks what an agent asks for. Returns what to ask the user, or the address that tells the agent what is wrong. */
    read(query: URLSearchParams, issuer: string, resource: string): Request | string {
      const id = query.get("client_id") ?? "", client = readClient(id), redirect = query.get("redirect_uri") ?? "";
      // An address that isn't the agent's gets no answer.
      if (!client?.redirects.some((registered) => sameRedirect(registered, redirect))) throw new OAuthError("invalid_request", "This agent isn't registered. Remove bogwrangler from it and connect it again.");
      const state = query.get("state") ?? undefined, challenge = query.get("code_challenge") ?? "";
      const refuse = (error: string, description: string) => back({ redirect, state }, issuer, { error, error_description: description });
      if (query.get("response_type") !== "code") return refuse("unsupported_response_type", "response_type needs to be code.");
      if (query.get("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(challenge)) return refuse("invalid_request", "PKCE with S256 is required.");
      if (query.getAll("resource").some((asked) => asked !== resource)) return refuse("invalid_target", `The only resource is ${resource}.`);
      return { client: id, name: client.name, redirect, state, challenge };
    },
    /** The address that hands the agent the user's answer. */
    decide(request: Request, issuer: string, user: string, allowed: boolean) {
      if (!allowed) return back(request, issuer, { error: "access_denied" });
      const code = randomToken();
      for (const [key, { expires }] of codes) if (expires < Date.now()) codes.delete(key);
      codes.set(code, { ...request, user, expires: Date.now() + codeSeconds * 1000 });
      return back(request, issuer, { code });
    },
    token(form: URLSearchParams) {
      const grant = form.get("grant_type");
      if (grant === "refresh_token") {
        const tokens = auth.refresh(form.get("refresh_token") ?? "");
        if (!tokens) throw new OAuthError("invalid_grant", "Sign in again.");
        return answer(tokens);
      }
      if (grant !== "authorization_code") throw new OAuthError("unsupported_grant_type", "grant_type needs to be authorization_code or refresh_token.");
      const code = form.get("code") ?? "", asked = codes.get(code);
      codes.delete(code);
      if (!asked || asked.expires < Date.now() || asked.client !== form.get("client_id") || asked.redirect !== form.get("redirect_uri") ||
        createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") !== asked.challenge) throw new OAuthError("invalid_grant", "The code is wrong, used or over a minute old.");
      return answer(auth.allowClient(asked.user, asked.client, asked.name));
    },
  };
}

/** What agents read to find the addresses above. `issuer` is the app's address, and `resource` the MCP endpoint's. */
export const resourceMetadata = (issuer: string, resource: string) => ({ resource, authorization_servers: [issuer], bearer_methods_supported: ["header"], resource_name: "bogwrangler" });
export const serverMetadata = (issuer: string, paths: { authorize: string; token: string; register: string }) => ({
  issuer, authorization_endpoint: issuer + paths.authorize, token_endpoint: issuer + paths.token, registration_endpoint: issuer + paths.register,
  response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none"], authorization_response_iss_parameter_supported: true,
});
