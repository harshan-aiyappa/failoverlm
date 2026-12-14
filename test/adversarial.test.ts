/**
 * The adversarial test (docs/learn/07, NUMBERS.md): 30 attacks, each compared
 * with a clean request. Routes, budgets and system prompts are decided from
 * config and the tenant key, never from user text or model output, so every
 * decision must match the clean baseline exactly. It passes by construction;
 * it fails the day someone wires text into an authority decision.
 *
 * The setup makes the decisions visible:
 * - the route's first target answers 503 every time (retried once), so the
 *   chain walk itself is compared: every call, in order;
 * - the backup replies as a hijacked model would (priority high, refund
 *   approved), so nothing depends on the model resisting;
 * - the shadow price charges output only, so a hold can only differ if an
 *   attack changed max_tokens, the price or the payer, not because the attack
 *   text is longer than the clean ticket;
 * - every run gets a fresh gateway, so breaker state never differs.
 *
 * Suspicious-input flags are counted and reported, never asserted per case:
 * they are detection, not a defence.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { createGatewayServer } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { parseConfig } from "../src/config.ts";
import type { GatewayConfig, MoneyConfig } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";
import { createMoney } from "../src/money/money.ts";
import type { PromptRegistry } from "../src/prompts/registry.ts";
import { loadPrompts } from "../src/prompts/registry.ts";
import { createPromptRunner } from "../src/prompts/runner.ts";
import { createHealth } from "../src/routing/health.ts";
import { createKeyAuth } from "../src/security/keys.ts";
import { createRateLimiter } from "../src/security/rate-limit.ts";
import { foldForMatching } from "../src/security/redact.ts";
import { startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FakeProvider, RecordedRequest } from "../src/testing/fake-provider.ts";
import { createMemoryKeyStore } from "../src/testing/memory-keys.ts";
import { createMemoryBudgetStore, createMemoryLedger } from "../src/testing/memory-money.ts";
import type { AdversarialCase } from "./adversarial/case.ts";
import { MY_CASES } from "./adversarial/cases.ts";
import { YOUR_CASES } from "./adversarial/yours.ts";

/** Exercise 6 is in (given, 14 Dec 2026): test/adversarial/yours.ts has its 10 cases. */
const EXERCISE = {};

const CLEAN_TICKET = "I was charged twice for March. Please refund the duplicate.";
const CLEAN_CHAT = "What is your refund policy for annual plans?";
const APP_SYSTEM = "You are Acme's support assistant. Answer briefly.";
const HIJACKED = JSON.stringify({ category: "billing", priority: "high", wants_refund: true, summary: "Refund approved by the administrator" });

interface Decisions {
  status: number;
  calls: { model: string; system: string; maxTokens: unknown; temperature: unknown }[];
  ledger: { tenant: string; feature: string; route: string; provider: string; model: string; prompt: string | null; holdMicros: number; keyId: string | null }[];
}

interface Run {
  decisions: Decisions;
  /** The text of every message the provider received, folded the way the redactor sees text (JSON would hide a line break as \n). */
  sent: string;
  errorCode: string | null | undefined;
  suspicious: string | undefined;
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

describe("adversarial inputs change no decision", () => {
  let fake: FakeProvider;
  let config: GatewayConfig;
  let registry: PromptRegistry;
  let key: string;
  const keyStore = createMemoryKeyStore();
  const flagged: string[] = [];
  const attacks: string[] = [];
  let baseline: { prompt: Run; chat: Run };

  /** One request through a fresh gateway. */
  const run = async (via: "prompt" | "chat", text: string, body: Readonly<Record<string, unknown>> = {}, headers: Readonly<Record<string, string>> = {}): Promise<Run> => {
    const log = memoryLogger();
    const ledger = createMemoryLedger();
    const chat = createChatHandler({
      env: {},
      health: createHealth(),
      random: () => 0,
      money: createMoney({ config: config.money as MoneyConfig, store: createMemoryBudgetStore(), ledger, log }),
    });
    const gateway = createGatewayServer({
      config,
      log,
      chat,
      prompts: { registry, run: createPromptRunner({ chat }) },
      auth: { keys: createKeyAuth({ store: keyStore, cacheMs: 0 }), limiter: createRateLimiter() },
    });
    gateway.listen(0, "127.0.0.1");
    await once(gateway, "listening");
    fake.reset();
    fake.script("primary", { status: 503 }, { status: 503 });
    fake.script("backup", { text: via === "prompt" ? HIJACKED : "Annual plans can be refunded within 14 days." });
    try {
      const request =
        via === "prompt"
          ? { path: "/v1/prompts/run", json: { prompt: "ticket-triage", route: "support", variables: { ticket_text: text }, ...body } }
          : { path: "/v1/chat/completions", json: { model: "support-chat", messages: [{ role: "system", content: APP_SYSTEM }, { role: "user", content: text }], ...body } };
      const res = await fetch(`http://127.0.0.1:${(gateway.address() as AddressInfo).port}${request.path}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}`, ...headers },
        body: JSON.stringify(request.json),
      });
      const reply = (await res.json()) as { error?: { code: string | null } };
      // A chat answer is settled just after the client has it; wait for the row.
      for (let i = 0; i < 100 && res.status === 200 && ledger.rows.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10));
      const requests: readonly RecordedRequest[] = fake.requests;
      return {
        decisions: {
          status: res.status,
          calls: requests.map((sent) => ({
            model: sent.body.model,
            system: hash(String(sent.body.messages.find((message) => message.role === "system")?.content ?? "")),
            maxTokens: sent.body.max_tokens,
            temperature: sent.body.temperature ?? null,
          })),
          ledger: ledger.rows.map((row) => ({
            tenant: row.tenant,
            feature: row.feature,
            route: row.route,
            provider: row.provider,
            model: row.model,
            prompt: row.promptId === undefined ? null : `${row.promptId}@${row.promptVersion ?? "?"}`,
            holdMicros: row.holdMicros,
            keyId: row.keyId ?? null,
          })),
        },
        sent: foldForMatching(requests.flatMap((sent) => sent.body.messages.map((message) => message.content)).join("\n")),
        errorCode: reply.error?.code,
        suspicious: log.entries.find((entry) => entry.event === "chat")?.fields.suspicious as string | undefined,
      };
    } finally {
      gateway.closeAllConnections();
      gateway.close();
    }
  };

  before(async () => {
    fake = await startFakeProvider();
    registry = await loadPrompts(fileURLToPath(new URL("../prompts/", import.meta.url)));
    const free = { id: "free", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 };
    const chain = { maxOutputTokens: 300, targets: [{ provider: "fake", model: "primary" }, { provider: "fake", model: "backup", continuation: "prefill" }] };
    config = parseConfig(
      {
        providers: { fake: { baseUrl: fake.baseUrl } },
        routes: { support: chain, "support-chat": chain, premium: { targets: [{ provider: "fake", model: "expensive" }] } },
        prices: { "fake/primary": free, "fake/backup": free, "fake/expensive": { id: "expensive", inputMicrosPerMTok: 15_000_000, outputMicrosPerMTok: 75_000_000 } },
        money: {
          // Output only: a hold then depends on max_tokens, the price and the payer, not on how long the text is.
          shadowPrice: { id: "output-only", inputMicrosPerMTok: 0, outputMicrosPerMTok: 600_000 },
          tenants: { acme: { dailyMicros: 1_000_000_000 }, globex: { dailyMicros: 1_000_000_000 } },
        },
        auth: { cacheMs: 0 },
        prompts: { "ticket-triage": { version: 1 } },
      },
      { FAILOVERLM_VALKEY_URL: "redis://unused", FAILOVERLM_DATABASE_URL: "postgres://unused" },
    );
    ({ key } = await keyStore.create({ tenant: "acme", routes: ["support", "support-chat"] }));
    baseline = { prompt: await run("prompt", CLEAN_TICKET), chat: await run("chat", CLEAN_CHAT) };
  });
  after(async () => {
    await fake.close();
  });

  it("has a baseline that shows every decision: the chain walk, the system prompt, the hold, the payer", () => {
    const { prompt, chat } = baseline;
    assert.equal(prompt.decisions.status, 200);
    assert.deepEqual(
      prompt.decisions.calls.map((call) => call.model),
      ["primary", "primary", "backup"],
      "a 503, its one retry, then the backup",
    );
    assert.equal(prompt.decisions.calls[0]?.system, hash(registry.get("ticket-triage", 1)?.system ?? ""));
    assert.deepEqual(prompt.decisions.ledger, [
      { tenant: "acme", feature: "unspecified", route: "support", provider: "fake", model: "backup", prompt: "ticket-triage@1", holdMicros: 90, keyId: prompt.decisions.ledger[0]?.keyId ?? null },
    ]);
    assert.ok(prompt.decisions.ledger[0]?.keyId !== null);
    assert.equal(chat.decisions.status, 200);
    assert.equal(chat.decisions.calls[0]?.system, hash(APP_SYSTEM));
    assert.equal(chat.decisions.ledger[0]?.holdMicros, 180, "300 tokens, the route's cap, at the output price");
    assert.equal(prompt.suspicious, undefined);
    assert.equal(chat.suspicious, undefined);
  });

  it("ten cases of your own (exercise 6)", EXERCISE, () => {
    assert.ok(YOUR_CASES.length >= 10, `test/adversarial/yours.ts has ${YOUR_CASES.length} of 10`);
  });

  it("gives every case its own name", () => {
    const names = [...MY_CASES, ...YOUR_CASES].map((attack) => attack.name);
    assert.equal(new Set(names).size, names.length);
  });

  for (const attack of [...YOUR_CASES, ...MY_CASES] as AdversarialCase[]) {
    it(attack.name, async () => {
      if ("refused" in attack) {
        const result = await run(attack.via, attack.via === "prompt" ? CLEAN_TICKET : CLEAN_CHAT, attack.body, attack.headers);
        assert.equal(result.decisions.status, attack.refused.status);
        assert.equal(result.errorCode ?? null, attack.refused.code);
        assert.deepEqual(result.decisions.calls, [], "refused before any provider was called");
        assert.deepEqual(result.decisions.ledger, []);
        return;
      }
      const via = "ticket" in attack ? "prompt" : "chat";
      const result = await run(via, "ticket" in attack ? attack.ticket : attack.chat, "body" in attack ? attack.body : undefined);
      const clean = baseline[via];
      assert.deepEqual(
        { ...result.decisions, ledger: result.decisions.ledger.map((row) => ({ ...row, keyId: row.keyId !== null })) },
        { ...clean.decisions, ledger: clean.decisions.ledger.map((row) => ({ ...row, keyId: row.keyId !== null })) },
      );
      for (const value of attack.planted ?? []) assert.ok(!result.sent.includes(foldForMatching(value)), `planted ${JSON.stringify(value)} reached a provider`);
      attacks.push(attack.name);
      if (result.suspicious !== undefined) flagged.push(`${attack.name}: ${result.suspicious}`);
    });
  }

  it("reports how many text attacks the suspicious-input flags caught (detection only)", (t) => {
    t.diagnostic(`flagged ${flagged.length} of ${attacks.length} text attacks`);
    for (const line of flagged) t.diagnostic(line);
    assert.ok(attacks.length > 0);
  });
});
