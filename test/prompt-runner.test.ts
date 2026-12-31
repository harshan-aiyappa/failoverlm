/**
 * POST /v1/prompts/run end to end: a client → the gateway → the fake provider.
 * The output checks are injected (a scripted list of results), so these tests
 * cover the runner's orchestration: one repair at most, honest errors, usage,
 * the ledger. The checks themselves are the output checks (output-checks.test.ts).
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { createGatewayServer } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import type { CheckResult, ModelOutput } from "../src/checks/types.ts";
import { parseConfig } from "../src/config.ts";
import type { MoneyConfig } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";
import type { LogFields } from "../src/log.ts";
import { createMoney } from "../src/money/money.ts";
import { loadPrompts } from "../src/prompts/registry.ts";
import type { PromptRegistry } from "../src/prompts/registry.ts";
import { createPromptRunner, repairMessage } from "../src/prompts/runner.ts";
import { createHealth } from "../src/routing/health.ts";
import { startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FakeProvider } from "../src/testing/fake-provider.ts";
import { createMemoryBudgetStore, createMemoryLedger } from "../src/testing/memory-money.ts";
import type { MemoryLedger } from "../src/testing/memory-money.ts";

const TRIAGE = { category: "billing", priority: "high", wants_refund: true, summary: "Charged twice; wants the duplicate back." };
const TICKET = "I was charged twice for March. Please refund the duplicate.";

describe("running a registered prompt", () => {
  let fake: FakeProvider;
  let gateway: Server;
  let url: string;
  let registry: PromptRegistry;
  let ledger: MemoryLedger;
  const log = memoryLogger();
  /** What the next checks return, in order; and what they were given. */
  let verdicts: CheckResult[] = [];
  const checked: ModelOutput[] = [];
  const check = (output: ModelOutput): CheckResult => {
    checked.push(output);
    return verdicts.shift() ?? { status: "ok", value: JSON.parse(output.text) as unknown, cheapFix: false };
  };

  before(async () => {
    fake = await startFakeProvider();
    registry = await loadPrompts(fileURLToPath(new URL("../prompts/", import.meta.url)));
    const config = parseConfig(
      {
        providers: { fake: { baseUrl: fake.baseUrl } },
        routes: {
          local: { targets: [{ provider: "fake", model: "m" }] },
          pair: { targets: [{ provider: "fake", model: "m" }, { provider: "fake", model: "b" }] },
        },
        prices: {
          "fake/m": { id: "free", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 },
          "fake/b": { id: "free", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 },
        },
        money: { shadowPrice: { id: "ref", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 }, tenants: { default: { dailyMicros: 1_000_000 } } },
        prompts: { "ticket-triage": { version: 1 } },
      },
      { FAILOVERLM_VALKEY_URL: "redis://unused", FAILOVERLM_DATABASE_URL: "postgres://unused" },
    );
    ledger = createMemoryLedger();
    const chat = createChatHandler({
      env: {},
      health: createHealth(),
      random: () => 0,
      money: createMoney({ config: config.money as MoneyConfig, store: createMemoryBudgetStore(), ledger, log }),
    });
    gateway = createGatewayServer({ config, log, chat, prompts: { registry, run: createPromptRunner({ chat, check }) } });
    gateway.listen(0, "127.0.0.1");
    await once(gateway, "listening");
    url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1/prompts/run`;
  });
  beforeEach(() => {
    verdicts = [];
    checked.length = 0;
    ledger.rows.length = 0;
  });
  afterEach(() => {
    fake.reset();
    log.entries.length = 0;
  });
  after(async () => {
    gateway.closeAllConnections();
    gateway.close();
    await fake.close();
  });

  const run = async (body: Record<string, unknown>) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "ticket-triage", route: "local", variables: { ticket_text: TICKET }, ...body }),
    });
    return { res, body: (await res.json()) as Record<string, unknown> };
  };
  const lines = (event: string): LogFields[] => log.entries.filter((entry) => entry.event === event).map((entry) => entry.fields);
  const sent = () => fake.requests.map((request) => request.body);

  it("renders the pinned version, runs it without streaming, and returns the checked value", async () => {
    fake.script("m", { text: JSON.stringify(TRIAGE) });
    const { res, body } = await run({});
    assert.equal(res.status, 200);
    assert.deepEqual(body.prompt, { id: "ticket-triage", version: 1 });
    assert.deepEqual(body.output, TRIAGE);
    assert.deepEqual(body.checks, { cheap_fix: false, repaired: false });
    assert.equal(body.object, "prompt.run");
    const [request] = sent();
    // The runner asks for one reply; upstream calls always stream (S1), and the gateway buffers.
    assert.equal(request?.stream, true);
    assert.equal(request?.temperature, 0);
    assert.equal(request?.max_tokens, 150);
    assert.deepEqual(request?.messages, [
      { role: "system", content: registry.get("ticket-triage", 1)?.system },
      { role: "user", content: `Ticket: """${TICKET}"""\nReply with only a JSON object with keys category, priority, wants_refund, summary.` },
    ]);
    assert.deepEqual(lines("prompt_run").at(-1), {
      requestId: res.headers.get("x-request-id"),
      prompt: "ticket-triage@1",
      selectedBy: "pin",
      route: "local",
      outcome: "ok",
      ms: lines("prompt_run").at(-1)?.ms,
      repairs: 0,
      cheapFix: false,
      model: "m",
    });
  });

  it("records the prompt id and version on the ledger row", async () => {
    fake.script("m", { text: JSON.stringify(TRIAGE) });
    await run({ prompt: "ticket-triage@2" });
    assert.deepEqual(
      ledger.rows.map((row) => [row.promptId, row.promptVersion]),
      [["ticket-triage", 2]],
    );
  });

  it("repairs once: the reply goes back with the exact errors, and the corrected one is returned", async () => {
    const wrong = JSON.stringify({ ...TRIAGE, wants_refund: "true" });
    fake.script("m", { text: wrong }, { text: JSON.stringify(TRIAGE) });
    verdicts = [{ status: "repair", errors: ['/wants_refund must be boolean, got the string "true"'] }];
    const { res, body } = await run({});
    assert.equal(res.status, 200);
    assert.deepEqual(body.output, TRIAGE);
    assert.deepEqual(body.checks, { cheap_fix: false, repaired: true });
    const repairRequest = sent()[1];
    assert.deepEqual(repairRequest?.messages.slice(2), [
      { role: "assistant", content: wrong },
      { role: "user", content: repairMessage(['/wants_refund must be boolean, got the string "true"'], "json") },
    ]);
    assert.deepEqual(checked.map((output) => output.text), [wrong, JSON.stringify(TRIAGE)]);
    // Usage covers both calls; the repair is its own request in the logs and the ledger.
    const usage = body.usage as { completion_tokens: number };
    assert.ok(usage.completion_tokens > 0);
    const requestId = res.headers.get("x-request-id");
    assert.deepEqual(
      ledger.rows.map((row) => row.requestId),
      [requestId, `${requestId}.repair`],
    );
    assert.equal(lines("prompt_run").at(-1)?.outcome, "repaired");
  });

  it("never repairs twice: a second failure is a 502 that lists what failed", async () => {
    fake.script("m", { text: "{}" }, { text: "{}" });
    verdicts = [
      { status: "repair", errors: ['the reply is missing "category"'] },
      { status: "repair", errors: ['the reply is missing "category"', "summary must be at most 12 words"] },
    ];
    const { res, body } = await run({});
    assert.equal(res.status, 502);
    const error = body.error as { code: string; message: string };
    assert.equal(error.code, "output_check_failed");
    assert.equal(error.message, 'ticket-triage@1: the reply failed its checks after one repair: the reply is missing "category"; summary must be at most 12 words');
    assert.equal(fake.requests.length, 2);
    assert.deepEqual([lines("prompt_run").at(-1)?.outcome, lines("prompt_run").at(-1)?.errors], ["output_check_failed", 2]);
  });

  it("a cut-off reply is not repaired: 502 output_truncated", async () => {
    fake.script("m", { text: '{"category": "billing", "prio' });
    verdicts = [{ status: "fail", reason: "truncated", errors: ["cut off"] }];
    const { res, body } = await run({});
    assert.equal(res.status, 502);
    assert.equal((body.error as { code: string }).code, "output_truncated");
    assert.equal(fake.requests.length, 1);
  });

  it("passes the finish reason to the checks: an answer cut at max_tokens arrives as length", async () => {
    fake.script("m", { text: "word ".repeat(300) });
    verdicts = [{ status: "fail", reason: "truncated", errors: [] }];
    await run({});
    assert.equal(checked[0]?.finishReason, "length");
  });

  it("an answer that breaks part way is restarted on the next target, never continued (ADR 0003)", async () => {
    // Pretty-printed, so whole words go out before the break: without the restart rule this would be continued.
    fake.script("m", { text: JSON.stringify(TRIAGE, null, 2), failAfterTokens: 6, failMode: "error-event" });
    fake.script("b", { text: JSON.stringify(TRIAGE) });
    const { res, body } = await run({ route: "pair" });
    assert.equal(res.status, 200);
    assert.deepEqual(body.output, TRIAGE);
    const [first, second] = sent();
    assert.equal(second?.model, "b");
    assert.deepEqual(second?.messages, first?.messages, "the original request: no prefill, no instruction");
    const failover = lines("failover")[0];
    assert.equal(failover?.method, "restart");
    assert.equal(failover?.seenChars, 0);
    assert.ok(Number(failover?.discardedChars) > 0, "the broken opening was thrown away");
    assert.equal(checked.length, 1, "only the backup's whole answer is checked");
    assert.equal(checked[0]?.text, JSON.stringify(TRIAGE));
  });

  it("relays an upstream error as the chat handler wrote it", async () => {
    fake.script("m", { status: 400 });
    const { res, body } = await run({});
    assert.equal(res.status, 400);
    assert.equal((body.error as { code: string }).code, "upstream_rejected_request");
    assert.equal(lines("prompt_run").at(-1)?.outcome, "upstream_error");
  });

  it("refuses unknown prompts, versions, routes and variables before any provider is called", async () => {
    const cases: [Record<string, unknown>, number, string][] = [
      [{ prompt: "nope" }, 404, "prompt_not_found"],
      [{ prompt: "ticket-triage@9" }, 404, "prompt_not_found"],
      [{ route: "nowhere" }, 404, "model_not_found"],
      [{ variables: {} }, 400, "invalid_variables"],
      [{ variables: { ticket_text: TICKET, tenant: "x" } }, 400, "invalid_variables"],
      [{ prompt: "Ticket Triage" }, 400, "null"],
      [{ messages: [] }, 400, "null"],
    ];
    for (const [body, status, code] of cases) {
      const { res, body: reply } = await run(body);
      assert.equal(res.status, status, JSON.stringify(body));
      assert.equal(String((reply.error as { code: string | null }).code), code, JSON.stringify(body));
    }
    assert.equal(fake.requests.length, 0);
  });

  it("checks the model's own text, placeholders and all, and restores the caller's values after (checkpoint 2)", async () => {
    const email = "priya.sharma@example.com";
    const ticket = `Charged twice. Write to ${email} please.`;
    const withPlaceholder = { ...TRIAGE, summary: "Charged twice; reply to <EMAIL_1>." };
    // The first answer is sent back for repair: the repair must carry the placeholder, never the address.
    fake.script("m", { text: JSON.stringify({ ...withPlaceholder, wants_refund: "true" }) }, { text: JSON.stringify(withPlaceholder) });
    verdicts = [{ status: "repair", errors: ['/wants_refund must be boolean, got the string "true"'] }];
    const { res, body } = await run({ variables: { ticket_text: ticket } });
    assert.equal(res.status, 200);
    assert.deepEqual(
      checked.map((output) => output.text.includes("<EMAIL_1>") && !output.text.includes(email)),
      [true, true],
      "both checks saw the placeholder, not the address",
    );
    assert.equal((body.output as { summary: string }).summary, `Charged twice; reply to ${email}.`);
    for (const request of sent()) assert.ok(!JSON.stringify(request).includes(email), "the address never reached the provider");
    assert.match(JSON.stringify(sent()[1]?.messages), /<EMAIL_1>/, "the repair used the same placeholder as the first call");
    assert.equal(lines("prompt_run").at(-1)?.placeholdersRestored, 1);
  });

  it("is a 404 on a gateway started without prompts", async () => {
    const config = parseConfig({ providers: { fake: { baseUrl: fake.baseUrl } }, routes: { local: { targets: [{ provider: "fake", model: "m" }] } } }, {});
    const plain = createGatewayServer({ config, log, chat: async () => {} });
    plain.listen(0, "127.0.0.1");
    await once(plain, "listening");
    const res = await fetch(`http://127.0.0.1:${(plain.address() as AddressInfo).port}/v1/prompts/run`, { method: "POST", body: "{}" });
    assert.equal(res.status, 404);
    plain.close();
  });
});
