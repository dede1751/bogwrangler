/** The agents that Settings helps to connect, with their own names. `other` is every agent it doesn't know. */
export const agents = { "claude-ai": "Claude", claude: "Claude Code", chatgpt: "ChatGPT", codex: "Codex", opencode: "OpenCode", other: "Other agents" } as const;
export type Agent = keyof typeof agents;
export const agentIds = Object.keys(agents) as Agent[];
export const isAgent = (name: string): name is Agent => Object.hasOwn(agents, name);

/** The agent that calls itself a name such as "Claude Code (bogwrangler)". The last match is the longest. */
export const agentNamed = (name: string): Agent =>
  agentIds.filter((agent) => name.toLowerCase().startsWith(agents[agent].toLowerCase())).at(-1) ?? "other";

/** Where an agent without a terminal adds the server. */
export const connectorPages: Partial<Record<Agent, string>> = { "claude-ai": "https://claude.ai/customize/connectors", chatgpt: "https://chatgpt.com/plugins" };

// Claude Code refuses a name it knows, and Codex stops at one that is in its file twice, so their old entry goes first.
/** The command that adds the server to an agent for all its projects, and signs in. */
export const connectCommand = (agent: Agent, url: string) => ({
  claude: `claude mcp remove --scope user bogwrangler; claude mcp add --transport http --scope user bogwrangler ${url} && claude mcp login bogwrangler`,
  codex: `codex mcp remove bogwrangler; codex mcp add bogwrangler --url ${url}`,
  opencode: `opencode mcp add bogwrangler --global --url ${url} && opencode mcp auth bogwrangler`,
} as Partial<Record<Agent, string>>)[agent];
