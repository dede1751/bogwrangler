/** The coding agents that Settings connects. Each has its own token, so replacing one leaves the others connected. */
export const agents = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode" } as const;
export type Agent = keyof typeof agents;
export const agentIds = Object.keys(agents) as Agent[];
export const isAgent = (name: string): name is Agent => Object.hasOwn(agents, name);

/**
 * The shell command that connects an agent for all its projects. Running it again with a new token replaces the old
 * entry: Claude Code refuses a name it knows, and Codex, whose own command can't store a token, stops at a repeated one.
 */
export const connectCommand = (agent: Agent, url: string, token: string) => ({
  claude: `claude mcp remove --scope user bogwrangler; claude mcp add --transport http --scope user bogwrangler ${url} --header "Authorization: Bearer ${token}"`,
  codex: `codex mcp remove bogwrangler; printf '\\n[mcp_servers.bogwrangler]\\nurl = "${url}"\\nhttp_headers = { Authorization = "Bearer ${token}" }\\n' >> ~/.codex/config.toml`,
  opencode: `opencode mcp add bogwrangler --global --url ${url} --header "Authorization=Bearer ${token}"`,
})[agent];
