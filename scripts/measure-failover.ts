/**
 * Measures S2's two reliability numbers against the fake provider:
 *
 * 1. Failed requests when the primary dies before the first token.
 * 2. Requests sent to a provider while its circuit is open.
 *
 * For each way a provider can die before the first token, the route's first
 * target fails every call it gets, and the second (another account on the
 * same fake server) is healthy. Requests go one at a time, 10 ms apart. The
 * breaker's cool-down is shortened from 30 s to 500 ms so that probes happen
 * during the run; everything else is the gateway's default.
 *
 * Every upstream call passes through a wrapped fetch that asks the target's
 * breaker for its state at that moment: a call made while it says "open" is a
 * violation. The fake's own request log is the cross-check on the call count.
 *
 * Each run is saved as a dated record in docs/measurements/ (<date>-failover.md).
 *
 *   npm run measure:failover
 *   npm run measure:failover -- --requests 300
 */
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { createGatewayServer } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { parseConfig } from "../src/config.ts";
import type { LogFields } from "../src/log.ts";
import { createHealth } from "../src/routing/health.ts";
import { startFakeProvider } from "../src/testing/fake-provider.ts";
import type { Scenario } from "../src/testing/fake-provider.ts";
import { createReport, writeRecord } from "./measure-record.ts";

const { values } = parseArgs({ options: { requests: { type: "string", default: "100" } } });
const REQUESTS = Number(values.requests);
if (!Number.isInteger(REQUESTS) || REQUESTS < 1) throw new Error("--requests must be a positive whole number");

const BREAKER = { coolDownMs: 500, maxCoolDownMs: 2_000 };
const MODES: { name: string; route: string; scenario?: Scenario }[] = [
  { name: "HTTP 503 (retried once, then the backup)", route: "main", scenario: { status: 503 } },
  { name: "HTTP 500", route: "main", scenario: { status: 500 } },
  { name: "Connection reset", route: "main", scenario: { failMode: "reset" } },
  { name: "Error event before any text", route: "main", scenario: { failMode: "error-event" } },
  { name: "Stream ends before any text", route: "main", scenario: { failMode: "end-early" } },
  { name: "Empty answer", route: "main", scenario: { text: "" } },
  { name: "No text within the first-token limit (300 ms)", route: "main", scenario: { firstTokenDelayMs: 60_000 } },
  { name: "Unreachable (nothing listening)", route: "gone" },
  { name: "HTTP 429 (rests the account; no breaker)", route: "main", scenario: { status: 429, retryAfterSeconds: 1 } },
];

const fake = await startFakeProvider();
const closed = createServer().listen(0, "127.0.0.1");
await once(closed, "listening");
const closedPort = (closed.address() as AddressInfo).port;
await new Promise((resolve) => closed.close(resolve));

const config = parseConfig(
  {
    providers: {
      "account-a": { baseUrl: fake.baseUrl, firstTokenTimeoutMs: 300 },
      "account-b": { baseUrl: fake.baseUrl },
      gone: { baseUrl: `http://127.0.0.1:${closedPort}/v1` },
    },
    routes: {
      main: { targets: [{ provider: "account-a", model: "primary" }, { provider: "account-b", model: "backup" }] },
      gone: { targets: [{ provider: "gone", model: "primary" }, { provider: "account-b", model: "backup" }] },
    },
  },
  {},
);

interface Row {
  mode: string;
  failedForClient: number;
  callsToPrimary: number;
  probes: number;
  callsWhileOpen: number;
  fakeCountMatches: boolean | "n/a";
  slowestMs: number;
}
const rows: Row[] = [];

for (const mode of MODES) {
  const primaryProvider = mode.route === "gone" ? "gone" : "account-a";
  const health = createHealth(BREAKER);
  let callsToPrimary = 0;
  let callsWhileOpen = 0;
  const watchedFetch: typeof fetch = (input, init) => {
    const model = (JSON.parse(String(init?.body)) as { model: string }).model;
    if (model === "primary") {
      callsToPrimary += 1;
      if (health.breaker({ providerName: primaryProvider, model }).state(performance.now()) === "open") callsWhileOpen += 1;
    }
    return fetch(input, init);
  };
  const entries: { event: string; fields: LogFields }[] = [];
  const gateway = createGatewayServer({
    config,
    log: (event, fields = {}) => entries.push({ event, fields }),
    chat: createChatHandler({ env: {}, fetch: watchedFetch, health }),
  });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1/chat/completions`;
  fake.reset();
  if (mode.scenario !== undefined) fake.script("primary", ...Array.from({ length: REQUESTS * 3 }, () => mode.scenario as Scenario));

  let failedForClient = 0;
  let slowestMs = 0;
  for (let i = 0; i < REQUESTS; i++) {
    const started = performance.now();
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: mode.route, stream: true, messages: [{ role: "user", content: "Tell me about foxes." }] }),
    });
    const body = await res.text();
    slowestMs = Math.max(slowestMs, performance.now() - started);
    const clean = res.status === 200 && body.trimEnd().endsWith("data: [DONE]") && !body.includes('"error"');
    if (!clean) failedForClient += 1;
    await sleep(10);
  }
  gateway.closeAllConnections();
  gateway.close();

  const probes = entries.filter((entry) => entry.event === "attempt" && entry.fields.model === "primary" && entry.fields.probe === true).length;
  const fakeCalls = fake.requests.filter((request) => request.model === "primary").length;
  rows.push({
    mode: mode.name,
    failedForClient,
    callsToPrimary,
    probes,
    callsWhileOpen,
    fakeCountMatches: mode.route === "gone" ? "n/a" : fakeCalls === callsToPrimary,
    slowestMs: Math.round(slowestMs),
  });
}
await fake.close();

const report = createReport();

report.say(`\n${REQUESTS} requests per mode, one at a time; breaker cool-down ${BREAKER.coolDownMs} ms (default 30 s), otherwise defaults.\n`);
report.say("| How the primary dies | Failed for the client | Calls to the primary | of which probes | Calls while its circuit was open | Fake's count agrees | Slowest request |");
report.say("|---|---|---|---|---|---|---|");
for (const row of rows) {
  report.say(
    `| ${row.mode} | ${row.failedForClient} of ${REQUESTS} | ${row.callsToPrimary} | ${row.probes} | ${row.callsWhileOpen} | ${row.fakeCountMatches === "n/a" ? "n/a" : row.fakeCountMatches ? "yes" : "NO"} | ${row.slowestMs} ms |`,
  );
}
const failed = rows.reduce((sum, row) => sum + row.failedForClient, 0);
const whileOpen = rows.reduce((sum, row) => sum + row.callsWhileOpen, 0);
const countsAgree = rows.every((row) => row.fakeCountMatches !== false);
report.say(`\nFailed requests (target 0): ${failed} of ${REQUESTS * rows.length}`);
report.say(`Calls to an open circuit (target 0): ${whileOpen}`);
report.say(`Fake's request log agrees with the gateway's count: ${countsAgree ? "yes" : "NO"}`);
await writeRecord("failover", "Failover before the first token, and calls to an open circuit", report.lines);
process.exitCode = failed === 0 && whileOpen === 0 && countsAgree ? 0 : 1;
