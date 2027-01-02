import assert from "node:assert/strict";
import { test } from "node:test";
import { agentNamed, connectCommand } from "../src/core/agents";

test("each terminal agent's command carries the address", () => {
  for (const agent of ["claude", "codex", "opencode"] as const) assert.match(connectCommand(agent, "https://ledger.example/mcp")!, / https:\/\/ledger\.example\/mcp/, agent);
});

test("an agent is known by the name it gives itself", () => {
  for (const [name, agent] of [["Claude", "claude-ai"], ["Claude Code (bogwrangler)", "claude"], ["codex", "codex"], ["MCP Inspector", "other"]])
    assert.equal(agentNamed(name), agent, name);
});
