/**
 * Measures two of S3's numbers against the fake provider:
 *
 * 1. Failed requests when a provider dies mid-stream.
 *    For each way a stream can break part way (error event, early end,
 *    connection reset, stall) and each continuation method (prefill,
 *    instruction), the primary streams the default answer and breaks after
 *    1 to 9 tokens, cycling, so some breaks come before a whole word reached
 *    the client and become unseen restarts. The backup is a "continuing" fake:
 *    given the answer so far, it sends the rest. A request counts as failed
 *    unless the client gets HTTP 200, exactly the full answer, a clean end
 *    ([DONE], no error chunk) and one failover chunk. Breakers are set never to
 *    trip so that every request goes through a failover (with default breakers
 *    the dead primary is routed around after 10 calls; S2 measured that).
 *    Stalls here use a 300 ms token-gap limit.
 *
 * 2. Time to detect a stalled stream, with the default 8 s token-gap limit:
 *    from the last text the gateway received to the moment it gave up on the
 *    stream (the failover line's silentMs).
 *
 * With --cross-dialect, the rows are a break on one dialect continued on the
 * other instead (S8, ADR 0008): an OpenAI-dialect primary continued by a
 * Gemini-dialect backup (by instruction), and the other way round (by prefill).
 *
 * Each run is saved as a dated record in docs/measurements/ (<date>-midstream.md,
 * or <date>-midstream-cross-dialect.md).
 *
 *   npm run measure:midstream
 *   npm run measure:midstream -- --requests 300 --stalls 10
 *   npm run measure:midstream -- --requests 300 --stalls 0 --cross-dialect
 */
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { parseArgs } from "node:util";
import { createGatewayServer } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { parseConfig } from "../src/config.ts";
import type { LogFields } from "../src/log.ts";
import { createHealth } from "../src/routing/health.ts";
import { DEFAULT_TEXT, startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FailMode } from "../src/testing/fake-provider.ts";
import { createReport, writeRecord } from "./measure-record.ts";

const { values } = parseArgs({
  options: {
    requests: { type: "string", default: "100" },
    stalls: { type: "string", default: "5" },
    "cross-dialect": { type: "boolean", default: false },
  },
});
const REQUESTS = Number(values.requests);
const STALLS = Number(values.stalls);
if (!Number.isInteger(REQUESTS) || REQUESTS < 1) throw new Error("--requests must be a positive whole number");
if (!Number.isInteger(STALLS) || STALLS < 0) throw new Error("--stalls must be a whole number");

const fake = await startFakeProvider();
const continuing = (provider: string, model: string, continuation: "prefill" | "instruction") => ({ provider, model, continuation });
const config = parseConfig(
  {
    providers: {
      "account-a": { baseUrl: fake.baseUrl, tokenGapTimeoutMs: 300 },
      "account-b": { baseUrl: fake.baseUrl },
      "default-gap": { baseUrl: fake.baseUrl },
      "gemini-a": { baseUrl: fake.geminiBaseUrl, dialect: "gemini", tokenGapTimeoutMs: 300 },
      "gemini-b": { baseUrl: fake.geminiBaseUrl, dialect: "gemini" },
    },
    routes: {
      prefill: { targets: [continuing("account-a", "primary", "prefill"), continuing("account-b", "backup", "prefill")] },
      instruction: { targets: [continuing("account-a", "primary", "instruction"), continuing("account-b", "backup", "instruction")] },
      "default-gap": { targets: [continuing("default-gap", "primary", "prefill"), continuing("account-b", "backup", "prefill")] },
      "openai-to-gemini": { targets: [continuing("account-a", "primary", "prefill"), continuing("gemini-b", "backup", "instruction")] },
      "gemini-to-openai": { targets: [continuing("gemini-a", "primary", "instruction"), continuing("account-b", "backup", "prefill")] },
    },
  },
  {},
);

const entries: { event: string; fields: LogFields }[] = [];
const gateway = createGatewayServer({
  config,
  log: (event, fields = {}) => entries.push({ event, fields }),
  // Never trips: every request must go through the failover path.
  chat: createChatHandler({ env: {}, health: createHealth({ minCalls: Number.MAX_SAFE_INTEGER }) }),
});
gateway.listen(0, "127.0.0.1");
await once(gateway, "listening");
const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1/chat/completions`;

/** One request whose primary breaks after `afterTokens`; returns what went wrong for the client, or undefined. */
async function oneRequest(route: string, failMode: FailMode, afterTokens: number): Promise<{ problem?: string; method?: string }> {
  fake.script("primary", { failAfterTokens: afterTokens, failMode, tokenDelayMs: 5 });
  fake.script("backup", { continues: true });
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: route, stream: true, messages: [{ role: "user", content: "Tell me about foxes." }] }),
  });
  const body = await res.text();
  if (res.status !== 200) return { problem: `HTTP ${res.status}` };
  const datas = body
    .split("\n\n")
    .flatMap((block) => block.split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6)));
  if (datas.at(-1) !== "[DONE]") return { problem: "no [DONE]" };
  let text = "";
  const failovers: Record<string, unknown>[] = [];
  for (const data of datas.slice(0, -1)) {
    const chunk = JSON.parse(data) as { choices?: { delta?: { content?: string } }[]; error?: unknown; failover?: Record<string, unknown> };
    if (chunk.error !== undefined) return { problem: "error chunk" };
    if (chunk.failover !== undefined) failovers.push(chunk.failover);
    text += chunk.choices?.[0]?.delta?.content ?? "";
  }
  if (failovers.length !== 1) return { problem: `${failovers.length} failover chunks` };
  if (text !== DEFAULT_TEXT) return { problem: `text "${text}"` };
  return { method: String(failovers[0]?.method) };
}

interface Row {
  mode: string;
  method: string;
  failed: number;
  restarts: number;
  firstProblem?: string;
}
const rows: Row[] = [];
const MODES: FailMode[] = ["error-event", "end-early", "reset", "stall"];
const ROUTES = values["cross-dialect"] ? ["openai-to-gemini", "gemini-to-openai"] : ["prefill", "instruction"];
for (const route of ROUTES) {
  for (const failMode of MODES) {
    const row: Row = { mode: failMode, method: route, failed: 0, restarts: 0 };
    for (let i = 0; i < REQUESTS; i++) {
      const result = await oneRequest(route, failMode, 1 + (i % 9));
      if (result.problem !== undefined) {
        row.failed += 1;
        row.firstProblem ??= result.problem;
      }
      if (result.method === "restart") row.restarts += 1;
    }
    rows.push(row);
  }
}

// Stall detection with the default token-gap limit.
const silences: number[] = [];
let stallFailures = 0;
for (let i = 0; i < STALLS; i++) {
  const before = entries.length;
  const result = await oneRequest("default-gap", "stall", 3 + (i % 5));
  if (result.problem !== undefined) stallFailures += 1;
  const failover = entries.slice(before).find((entry) => entry.event === "failover");
  if (failover !== undefined) silences.push(Number(failover.fields.silentMs));
}

gateway.closeAllConnections();
gateway.close();
await fake.close();

const report = createReport();

report.say(`\n${REQUESTS} requests per row, one at a time; the primary breaks after 1–9 tokens (cycling).\n`);
report.say(`| How the primary breaks | ${values["cross-dialect"] ? "Dialects (continued by)" : "Continued by"} | Failed for the client | Of which unseen restarts | First problem |`);
report.say("|---|---|---|---|---|");
for (const row of rows) {
  const label = row.method === "openai-to-gemini" ? "OpenAI → Gemini (instruction)" : row.method === "gemini-to-openai" ? "Gemini → OpenAI (prefill)" : row.method;
  report.say(`| ${row.mode} | ${label} | ${row.failed} of ${REQUESTS} | ${row.restarts} | ${row.firstProblem ?? "—"} |`);
}
const failed = rows.reduce((sum, row) => sum + row.failed, 0);
report.say(`\nFailed requests mid-stream (target 0): ${failed} of ${REQUESTS * rows.length}`);
if (STALLS > 0) {
  const sorted = [...silences].sort((a, b) => a - b);
  report.say(
    `Stall detection with the default 8 s token-gap limit, ${STALLS} stalls: ` +
      `min ${sorted[0]} ms, median ${sorted[Math.floor(sorted.length / 2)]} ms, max ${sorted.at(-1)} ms; ` +
      `at most ${(sorted.at(-1) ?? 0) - 8_000} ms past the limit (target ≤ 50 ms); ${stallFailures} failed for the client`,
  );
}
const crossDialect = values["cross-dialect"] === true;
await writeRecord(
  crossDialect ? "midstream-cross-dialect" : "midstream",
  crossDialect ? "Mid-stream failover across dialects" : "Mid-stream failover, and time to detect a stall",
  report.lines,
);
process.exitCode = failed === 0 && stallFailures === 0 ? 0 : 1;
