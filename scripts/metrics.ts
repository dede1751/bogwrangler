import type { IncomingMessage, ServerResponse } from "node:http";
import { Counter, Histogram } from "@prometheus-io/client";

const requests = new Counter({ name: "httpsrv_requests_total", help: "Total number of HTTP requests", labelNames: ["method", "status"] });
const durations = new Histogram({ name: "httpsrv_request_duration_seconds", help: "HTTP request latency in seconds", labelNames: ["method"] });
// Labels never hold a user, a bank or an amount: whoever reads the metrics may not be the ledger's owner.
export const bankFetches = new Counter({ name: "bogwrangler_bank_fetches_total", help: "Total number of fetches from banks", labelNames: ["status"] });
export const agentCalls = new Counter({ name: "bogwrangler_agent_calls_total", help: "Total number of tool calls by agents", labelNames: ["status"] });
// Prometheus sees the first error as an increase only if the count was zero before.
for (const counter of [bankFetches, agentCalls]) for (const status of ["success", "error"]) counter.inc({ status }, 0);

/** Counts and times a request once its whole answer is sent. */
export function observeRequest({ method }: IncomingMessage, response: ServerResponse) {
  const stop = durations.startTimer({ method });
  response.once("finish", () => {
    stop();
    requests.inc({ method, status: response.statusCode });
  });
}
