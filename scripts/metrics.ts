import { Counter, Histogram } from "@prometheus-io/client";

export const requests = new Histogram({ name: "httpsrv_request_duration_seconds", help: "HTTP request latency in seconds", labelNames: ["method", "status"] });
export const bankFetches = new Counter({ name: "bogwrangler_bank_fetches_total", help: "Total number of fetches from banks", labelNames: ["status"] });
export const agentCalls = new Counter({ name: "bogwrangler_agent_calls_total", help: "Total number of tool calls by agents", labelNames: ["status"] });
