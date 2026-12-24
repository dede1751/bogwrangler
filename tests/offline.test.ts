import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

test("offline assets prefer the current build and retain preceding hashed modules", async () => {
  const handlers = new Map<string, (event: unknown) => void>();
  const current = new Map([["/icon.svg", "current icon"], ["/index.html", "offline shell"]]);
  const previous = new Map([["/icon.svg", "old icon"], ["/assets/previous-hash.js", "previous module"]]);
  let online = true, stalled = false;
  runInNewContext(readFileSync("src/service-worker.js", "utf8"), {
    __CACHE_VERSION__: "bogwrangler-test",
    __PRECACHE_ASSETS__: [],
    URL,
    setTimeout: (done: () => void) => setTimeout(done, 5),
    self: {
      location: { origin: "https://bogwrangler.test" },
      addEventListener: (event: string, handler: (event: unknown) => void) => handlers.set(event, handler),
    },
    caches: {
      open: async () => ({
        match: async (request: { url: string } | string) => current.get(typeof request === "string" ? request : new URL(request.url).pathname),
      }),
      match: async (request: { url: string }) => previous.get(new URL(request.url).pathname),
    },
    fetch: async () => {
      if (stalled) await new Promise((resolve) => setTimeout(resolve, 50));
      if (!online) throw Error("offline");
      return "network response";
    },
  });
  async function request(path: string, navigate = false) {
    let response: Promise<string> | undefined;
    handlers.get("fetch")!({
      request: { url: "https://bogwrangler.test" + path, method: "GET", mode: navigate ? "navigate" : "cors" },
      respondWith: (value: Promise<string>) => { response = value; },
    });
    return response;
  }
  assert.equal(await request("/icon.svg"), "current icon");
  assert.equal(await request("/assets/previous-hash.js"), "previous module");
  assert.equal(await request("/uncached"), "network response");
  assert.equal(await request("/api/ledger"), undefined);
  assert.equal(await request("/", true), "network response");
  stalled = true;
  assert.equal(await request("/", true), "offline shell");
  assert.equal(await request("/login", true), "network response", "the app must not replace a slow sign-in page");
  online = false;
  assert.equal(await request("/", true), "offline shell");
});
