import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agentIds, agentNamed, connectorPages, signInCommand, tokenCommand } from "../src/core/agents";

test("each agent's command carries the address and token, and Codex's writes them to its config file", async (t) => {
  const url = "https://ledger.example/mcp", token = "SECRET-token_1";
  for (const agent of ["claude-code", "codex", "opencode"] as const) {
    assert.ok(signInCommand(agent, url)!.includes(url), agent);
    const command = tokenCommand(agent, url, token)!;
    assert.ok(command.includes(url) && command.includes(`Bearer ${token}"`), agent);
  }
  // Every agent has a way to connect.
  for (const agent of agentIds) assert.ok(connectorPages[agent] ?? tokenCommand(agent, url, token), agent);
  const home = await mkdtemp(join(tmpdir(), "bogwrangler-agents-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, ".codex"));
  // Without Codex on the path, only the shell's own part runs.
  spawnSync("/bin/sh", ["-c", tokenCommand("codex", url, token)!], { env: { HOME: home, PATH: "" } });
  assert.equal(await readFile(join(home, ".codex", "config.toml"), "utf8"),
    `\n[mcp_servers.bogwrangler]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${token}" }\n`);
});

test("an agent is known by the name it gives itself", () => {
  for (const [name, agent] of [["Claude", "claude"], ["Claude Code (bogwrangler)", "claude-code"], ["ChatGPT", "chatgpt"], ["Codex", "codex"], ["OpenCode", "opencode"], ["MCP Inspector", "other"]])
    assert.equal(agentNamed(name), agent, name);
});
