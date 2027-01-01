/** The agents that Settings helps to connect, with their own names. `other` is every agent it doesn't know. */
export const agents = { claude: "Claude", "claude-code": "Claude Code", chatgpt: "ChatGPT", codex: "Codex", opencode: "OpenCode", other: "Other agents" } as const;
export type Agent = keyof typeof agents;
export const agentIds = Object.keys(agents) as Agent[];
export const isAgent = (name: string): name is Agent => Object.hasOwn(agents, name);

/** The agent that gives itself a name such as "Claude Code (bogwrangler)". The last match is the longest. */
export const agentNamed = (name: string): Agent =>
  agentIds.filter((agent) => name.toLowerCase().startsWith(agents[agent].toLowerCase())).at(-1) ?? "other";

/** What may use the ledger: an agent the user signed in, or one with a token, which Settings can show again. */
export interface Connection { id: string; agent: Agent; name: string; created: string; used?: string; token?: string }

/** Where an agent without a terminal adds the server by its address. */
export const connectorPages: Partial<Record<Agent, string>> = { claude: "https://claude.ai/customize/connectors", chatgpt: "https://chatgpt.com/plugins" };

// Claude Code refuses a name it knows, and Codex stops at one that is in its file twice, so their old entry goes first.
/** The command that adds the server to an agent for all its projects and signs in. */
export const signInCommand = (agent: Agent, url: string) => ({
  "claude-code": `claude mcp remove --scope user bogwrangler; claude mcp add --transport http --scope user bogwrangler ${url} && claude mcp login bogwrangler`,
  codex: `codex mcp remove bogwrangler; codex mcp add bogwrangler --url ${url}`,
  opencode: `opencode mcp add bogwrangler --global --url ${url} && opencode mcp auth bogwrangler`,
} as Partial<Record<Agent, string>>)[agent];

/** The same with a token. Codex's own command can't store one, and an agent that has no command here takes the header. */
export const tokenCommand = (agent: Agent, url: string, token: string) => ({
  "claude-code": `claude mcp remove --scope user bogwrangler; claude mcp add --transport http --scope user bogwrangler ${url} --header "Authorization: Bearer ${token}"`,
  codex: `codex mcp remove bogwrangler; printf '\\n[mcp_servers.bogwrangler]\\nurl = "${url}"\\nhttp_headers = { Authorization = "Bearer ${token}" }\\n' >> ~/.codex/config.toml`,
  opencode: `opencode mcp add bogwrangler --global --url ${url} --header "Authorization=Bearer ${token}"`,
  other: `Authorization: Bearer ${token}`,
} as Partial<Record<Agent, string>>)[agent];
