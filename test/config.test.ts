import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { ConfigError, isLocal, loadConfig, parseConfig, resolveRoute } from "../src/config.ts";

const EXAMPLE = new URL("../config/failoverlm.example.json", import.meta.url);
const ENV = { OPENROUTER_API_KEY: "test-key" };

const base = () => ({
  providers: {
    ollama: { baseUrl: "http://localhost:11434/v1" },
    openrouter: { baseUrl: "https://openrouter.ai/api/v1", apiKeyEnv: "OPENROUTER_API_KEY" },
  },
  routes: { default: { targets: [{ provider: "ollama", model: "mistral" }] } } as Record<string, unknown>,
});

function problemsOf(value: unknown, env: Record<string, string> = ENV): string[] {
  try {
    parseConfig(value, env);
    return [];
  } catch (error) {
    assert.ok(error instanceof ConfigError, String(error));
    return error.problems;
  }
}

describe("config", () => {
  it("accepts the example config, with server defaults filled in", async () => {
    const config = await loadConfig(fileURLToPath(EXAMPLE), ENV);
    assert.deepEqual(Object.keys(config.routes), ["default", "hosted-free", "test"]);
    assert.deepEqual(parseConfig(base(), {}).server, { host: "127.0.0.1", port: 8080 });
  });

  it("accepts the budgets example config, given the store URLs", async () => {
    const BUDGETS = new URL("../config/failoverlm.budgets.example.json", import.meta.url);
    const env = { ...ENV, FAILOVERLM_VALKEY_URL: "redis://127.0.0.1:6390", FAILOVERLM_DATABASE_URL: "postgres://failoverlm@127.0.0.1:5442/failoverlm" };
    const config = await loadConfig(fileURLToPath(BUDGETS), env);
    assert.deepEqual(Object.keys(config.money?.tenants ?? {}), ["default", "demo"]);
    await assert.rejects(loadConfig(fileURLToPath(BUDGETS), ENV), /FAILOVERLM_VALKEY_URL is not set/);
  });

  it("accepts the secure example config: budgets, tenant keys, an egress allow list", async () => {
    const SECURE = new URL("../config/failoverlm.secure.example.json", import.meta.url);
    const env = { ...ENV, FAILOVERLM_VALKEY_URL: "redis://127.0.0.1:6390", FAILOVERLM_DATABASE_URL: "postgres://failoverlm@127.0.0.1:5442/failoverlm" };
    const config = await loadConfig(fileURLToPath(SECURE), env);
    assert.equal(config.auth?.cacheMs, 5_000);
    assert.equal(config.egress?.allow.length, 3);
    assert.equal(resolveRoute(config, "default")?.personalData, "send");
    assert.equal(resolveRoute(config, "hosted-free")?.personalData, "redact");
  });

  it("accepts the tiers example config: one route name, two local tiers", async () => {
    const TIERS = fileURLToPath(new URL("../config/failoverlm.tiers.example.json", import.meta.url));
    const config = await loadConfig(TIERS, {});
    const route = resolveRoute(config, "helpdesk");
    assert.deepEqual(route?.targets, []);
    assert.equal(route?.difficulty?.fast.name, "helpdesk-fast");
    assert.equal(route?.difficulty?.strong.name, "helpdesk-strong");
    assert.equal(route?.difficulty?.threshold, 0.5);
    // The tiered route enforces its strong tier's cap and deadline.
    assert.equal(route?.maxOutputTokens, 4_096);
    assert.equal(route?.deadlineMs, 300_000);
  });

  it("accepts the Gemini example config, given its key", async () => {
    const GEMINI = fileURLToPath(new URL("../config/failoverlm.gemini.example.json", import.meta.url));
    const config = await loadConfig(GEMINI, { GEMINI_API_KEY: "test-key" });
    assert.equal(config.providers.gemini?.dialect, "gemini");
    assert.deepEqual(
      resolveRoute(config, "gemini-free")?.targets.map((target) => target.provider.dialect),
      ["gemini", "openai"],
    );
    // The example names the model that answered on the fresh-clone check: gemini-flash-latest answered 0 of 14
    // calls there and gemini-flash-lite-latest answered (21 Dec, docs/measurements/2026-12-21-fresh-clone.md;
    // switched on Harshan's call, 22 Dec).
    assert.equal(resolveRoute(config, "gemini-free")?.targets[0]?.model, "gemini-flash-lite-latest");
    // Free-tier Gemini sent its first bytes after 31 to 42 s (14 Dec, docs/measurements/2026-12-14-gemini.md),
    // so the example gives that provider 60 s and the route 120 s (Harshan, 14 Dec). Its own settings only:
    assert.equal(config.providers.gemini?.firstTokenTimeoutMs, 60_000);
    assert.equal(config.providers.ollama?.firstTokenTimeoutMs, 30_000);
    assert.equal(resolveRoute(config, "gemini-free")?.deadlineMs, 120_000);
    // and the defaults stay where they were: a provider that sets no timer gets 10 s, a route 60 s.
    const plain = await loadConfig(fileURLToPath(EXAMPLE), { OPENROUTER_API_KEY: "test-key" });
    assert.equal(plain.providers.openrouter?.firstTokenTimeoutMs, 10_000);
    assert.equal(resolveRoute(plain, "hosted-free")?.deadlineMs, 60_000);
    await assert.rejects(loadConfig(GEMINI, {}), /needs GEMINI_API_KEY, which is not set/);
  });

  it("fails at startup when a route needs a key that isn't set", () => {
    const config = base();
    config.routes["hosted"] = { targets: [{ provider: "openrouter", model: "some/model:free" }] };
    assert.deepEqual(problemsOf(config, {}), ['routes.hosted: provider "openrouter" needs OPENROUTER_API_KEY, which is not set']);
  });

  it("doesn't ask for keys of providers no route uses", () => {
    assert.deepEqual(problemsOf(base(), {}), []);
  });

  it("lists every problem at once", () => {
    const config = base();
    config.routes["a"] = { targets: [{ provider: "missing", model: "x" }] };
    config.routes["b"] = { targets: [{ provider: "openrouter", model: "x" }] };
    assert.deepEqual(problemsOf(config, {}), [
      'routes.a: provider "missing" is not in providers',
      'routes.b: provider "openrouter" needs OPENROUTER_API_KEY, which is not set',
    ]);
  });

  it("takes a chain of up to five targets, each tried once (the gateway does the retrying)", () => {
    const config = base();
    config.routes["chain"] = { targets: [{ provider: "openrouter", model: "a" }, { provider: "ollama", model: "mistral" }] };
    assert.deepEqual(problemsOf(config), []);

    const twice = base();
    twice.routes["twice"] = { targets: [{ provider: "ollama", model: "a" }, { provider: "ollama", model: "a" }] };
    assert.deepEqual(problemsOf(twice), ["routes.twice: ollama/a is in the chain twice (the gateway does the retrying)"]);

    const long = base();
    long.routes["long"] = { targets: Array.from({ length: 6 }, (_, i) => ({ provider: "ollama", model: `m${i}` })) };
    assert.match(problemsOf(long)[0] ?? "", /^routes\.long\.targets:/);
  });

  it("refuses a localOnly route with any target off this machine, at startup", () => {
    const config = base();
    config.routes["private"] = {
      localOnly: true,
      targets: [{ provider: "ollama", model: "mistral" }, { provider: "openrouter", model: "a" }],
    };
    assert.deepEqual(problemsOf(config), ['routes.private: localOnly, but provider "openrouter" is not on this machine (openrouter.ai)']);

    const local = base();
    local.routes["private"] = { localOnly: true, targets: [{ provider: "ollama", model: "mistral" }] };
    assert.deepEqual(problemsOf(local), []);
  });

  it("knows which providers are on this machine", () => {
    const timers = { dialect: "openai", firstTokenTimeoutMs: 1, tokenGapTimeoutMs: 1 } as const;
    for (const [baseUrl, local] of [
      ["http://localhost:11434/v1", true],
      ["http://127.0.0.1:8787/v1", true],
      ["http://[::1]:11434/v1", true],
      ["http://192.168.1.20:11434/v1", false],
      ["https://openrouter.ai/api/v1", false],
      ["http://localhost.example.com/v1", false],
    ] as const) {
      assert.equal(isLocal({ baseUrl, ...timers }), local, baseUrl);
    }
  });

  it("refuses unknown fields, bad URLs, a key written into the file, and no routes", () => {
    const withKey = base() as Record<string, unknown>;
    (withKey.providers as Record<string, Record<string, unknown>>).openrouter!.apiKey = "not-a-real-key";
    assert.match(problemsOf(withKey)[0] ?? "", /providers\.openrouter: Unrecognized key: "apiKey"/);

    const badUrl = base();
    badUrl.providers.ollama.baseUrl = "ftp://localhost/v1";
    assert.match(problemsOf(badUrl)[0] ?? "", /^providers\.ollama\.baseUrl:/);

    const badKeyName = base();
    badKeyName.providers.openrouter.apiKeyEnv = "not-a-variable-name";
    assert.match(problemsOf(badKeyName)[0] ?? "", /must be an environment variable name/);

    assert.deepEqual(problemsOf({ ...base(), routes: {} }), ["routes: add at least one route"]);

    const badMethod = base();
    badMethod.routes["default"] = { targets: [{ provider: "ollama", model: "mistral", continuation: "guess" }] };
    assert.match(problemsOf(badMethod)[0] ?? "", /^routes\.default\.targets\.0\.continuation:/);
  });

  it("reports an unreadable or invalid file as a ConfigError", async () => {
    await assert.rejects(loadConfig("/nonexistent/failoverlm.json", ENV), ConfigError);
    const dir = await mkdtemp(join(tmpdir(), "failoverlm-"));
    const path = join(dir, "bad.json");
    await writeFile(path, "{ not json");
    await assert.rejects(loadConfig(path, ENV), /is not valid JSON/);
  });

  it("redacts personal data by default; a route can send it as it is", () => {
    const config = base();
    config.routes["local"] = { targets: [{ provider: "ollama", model: "mistral" }], localOnly: true, personalData: "send" };
    const parsed = parseConfig(config, ENV);
    assert.equal(resolveRoute(parsed, "default")?.personalData, "redact");
    assert.equal(resolveRoute(parsed, "local")?.personalData, "send");
    config.routes["bad"] = { targets: [{ provider: "ollama", model: "mistral" }], personalData: "maybe" };
    assert.throws(() => parseConfig(config, ENV), /routes\.bad\.personalData/);
  });

  it("needs the database for tenant keys, and checks providers against the egress allow list", () => {
    const keys = { ...base(), auth: {} };
    assert.throws(() => parseConfig(keys, ENV), /auth: FAILOVERLM_DATABASE_URL is not set/);
    assert.equal(parseConfig(keys, { ...ENV, FAILOVERLM_DATABASE_URL: "postgres://x" }).auth?.cacheMs, 5_000);

    const egress = (allow: string[]) => ({ ...base(), egress: { allow } });
    assert.throws(() => parseConfig(egress(["https://openrouter.ai"]), ENV), /providers\.ollama: http:\/\/localhost:11434 is not in egress\.allow/);
    assert.doesNotThrow(() => parseConfig(egress(["https://openrouter.ai", "http://localhost:11434"]), ENV));

    const metadata = base();
    (metadata.providers as Record<string, unknown>).cloud = { baseUrl: "http://169.254.169.254/v1" };
    assert.throws(() => parseConfig(metadata, ENV), /providers\.cloud: 169\.254\.169\.254 is a link-local or metadata address/);
  });

  it("resolves a route to its chain, with the timer and deadline defaults filled in", () => {
    const config = base();
    config.routes["chain"] = {
      deadlineMs: 20_000,
      targets: [{ provider: "openrouter", model: "a" }, { provider: "ollama", model: "mistral", continuation: "prefill" }],
    };
    (config.providers.ollama as Record<string, unknown>).firstTokenTimeoutMs = 30_000;
    const parsed = parseConfig(config, ENV);
    const defaults = { dialect: "openai", firstTokenTimeoutMs: 10_000, tokenGapTimeoutMs: 8_000 };
    assert.deepEqual(resolveRoute(parsed, "default"), {
      name: "default",
      deadlineMs: 60_000,
      maxOutputTokens: 1_024,
      personalData: "redact",
      onRefusal: "stop",
      targets: [
        {
          providerName: "ollama",
          provider: { baseUrl: "http://localhost:11434/v1", ...defaults, firstTokenTimeoutMs: 30_000 },
          model: "mistral",
          continuation: "instruction",
        },
      ],
    });
    assert.deepEqual(resolveRoute(parsed, "chain"), {
      name: "chain",
      deadlineMs: 20_000,
      maxOutputTokens: 1_024,
      personalData: "redact",
      onRefusal: "stop",
      targets: [
        {
          providerName: "openrouter",
          provider: { baseUrl: "https://openrouter.ai/api/v1", apiKeyEnv: "OPENROUTER_API_KEY", ...defaults },
          model: "a",
          continuation: "instruction",
        },
        {
          providerName: "ollama",
          provider: { baseUrl: "http://localhost:11434/v1", ...defaults, firstTokenTimeoutMs: 30_000 },
          model: "mistral",
          continuation: "prefill",
        },
      ],
    });
    for (const name of ["nope", "toString", "__proto__", "constructor"]) {
      assert.equal(resolveRoute(parsed, name), undefined, name);
    }
  });

  it("with budgets on, needs a price for every target and both store URLs", () => {
    const config: Record<string, unknown> = {
      ...base(),
      money: { shadowPrice: { id: "ref-2026-12", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 }, tenants: {} },
    };
    assert.deepEqual(problemsOf(config), [
      'routes.default: ollama/mistral has no price; with budgets on, every target needs prices["ollama/mistral"]',
      "money: FAILOVERLM_VALKEY_URL is not set (docker compose up -d, then see .env.example)",
      "money: FAILOVERLM_DATABASE_URL is not set (docker compose up -d, then see .env.example)",
    ]);
    config.prices = { "ollama/mistral": { id: "local", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 } };
    const env = { ...ENV, FAILOVERLM_VALKEY_URL: "redis://127.0.0.1:6390", FAILOVERLM_DATABASE_URL: "postgres://x@127.0.0.1/x" };
    const parsed = parseConfig(config, env);
    assert.equal(parsed.money?.budgetBasis, "shadow");
    // Checkpoint 2: 20%, since the estimate runs 17% low on code; the offline allowance counts per hour.
    assert.equal(parsed.money?.inputMargin, 0.2);
    assert.equal(parsed.money?.offlineWindowMs, 3_600_000);
    assert.deepEqual(resolveRoute(parsed, "default")?.targets[0]?.price, { id: "local", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 });
  });

  it("refuses one price id with two sets of numbers: a ledger row's price id must mean one price", () => {
    const config: Record<string, unknown> = {
      ...base(),
      prices: { "ollama/mistral": { id: "ref-2026-12", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 } },
      money: { shadowPrice: { id: "ref-2026-12", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 }, tenants: {} },
    };
    const env = { ...ENV, FAILOVERLM_VALKEY_URL: "redis://127.0.0.1:6390", FAILOVERLM_DATABASE_URL: "postgres://x@127.0.0.1/x" };
    assert.deepEqual(problemsOf(config, env), ['prices: money.shadowPrice reuses the id "ref-2026-12" with other numbers; give each price its own id']);
    config.prices = { "ollama/mistral": { id: "local", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 } };
    assert.deepEqual(problemsOf(config, env), []);
  });

  it("refuses to listen beyond this machine with tenant keys off (checkpoint 2)", () => {
    for (const host of ["0.0.0.0", "::", "192.168.1.20", "gateway.internal"]) {
      assert.deepEqual(problemsOf({ ...base(), server: { host, port: 8080 } }), [
        `server.host: ${host} can be reached from other machines, but tenant keys are off; turn on auth, or listen on 127.0.0.1`,
      ]);
    }
    for (const host of ["127.0.0.1", "localhost", "::1"]) assert.deepEqual(problemsOf({ ...base(), server: { host, port: 8080 } }), [], host);
    const withKeys = { ...base(), server: { host: "0.0.0.0", port: 8080 }, auth: {} };
    assert.deepEqual(problemsOf(withKeys, { ...ENV, FAILOVERLM_DATABASE_URL: "postgres://x@127.0.0.1/x" }), []);
  });

  it("takes a route's refusal rule and the retired prompts list", () => {
    const config = { ...base(), retiredPrompts: ["ticket-triage@2"] };
    config.routes["strict"] = { onRefusal: "next", targets: [{ provider: "ollama", model: "llama3" }] };
    const parsed = parseConfig(config, ENV);
    assert.equal(resolveRoute(parsed, "strict")?.onRefusal, "next");
    assert.deepEqual(parsed.retiredPrompts, ["ticket-triage@2"]);
    assert.match(problemsOf({ ...base(), retiredPrompts: ["ticket-triage"] }).join(), /retired prompts are named "id@version"/);
  });

  it("refuses fractional micro-dollars and bad tenant names", () => {
    const config: Record<string, unknown> = {
      ...base(),
      money: {
        shadowPrice: { id: "ref", inputMicrosPerMTok: 1.5, outputMicrosPerMTok: 600_000 },
        tenants: { "Big Co": { dailyMicros: 100 } },
      },
    };
    const problems = problemsOf(config);
    assert.ok(problems.some((p) => p.startsWith("money.shadowPrice.inputMicrosPerMTok:")), problems.join("\n"));
    assert.ok(problems.some((p) => p.startsWith("money.tenants")), problems.join("\n"));
  });
});
