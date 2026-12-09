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
    const timers = { firstTokenTimeoutMs: 1, tokenGapTimeoutMs: 1 };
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

  it("resolves a route to its chain, with the timer and deadline defaults filled in", () => {
    const config = base();
    config.routes["chain"] = {
      deadlineMs: 20_000,
      targets: [{ provider: "openrouter", model: "a" }, { provider: "ollama", model: "mistral", continuation: "prefill" }],
    };
    (config.providers.ollama as Record<string, unknown>).firstTokenTimeoutMs = 30_000;
    const parsed = parseConfig(config, ENV);
    const defaults = { firstTokenTimeoutMs: 10_000, tokenGapTimeoutMs: 8_000 };
    assert.deepEqual(resolveRoute(parsed, "default"), {
      name: "default",
      deadlineMs: 60_000,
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
});
