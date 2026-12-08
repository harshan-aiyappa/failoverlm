import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { ConfigError, loadConfig, parseConfig, resolveRoute } from "../src/config.ts";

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

  it("refuses chains until S2", () => {
    const config = base();
    config.routes["default"] = { targets: [{ provider: "ollama", model: "a" }, { provider: "ollama", model: "b" }] };
    assert.deepEqual(problemsOf(config), ["routes.default.targets: a route has one target until chains arrive in S2"]);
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
  });

  it("reports an unreadable or invalid file as a ConfigError", async () => {
    await assert.rejects(loadConfig("/nonexistent/failoverlm.json", ENV), ConfigError);
    const dir = await mkdtemp(join(tmpdir(), "failoverlm-"));
    const path = join(dir, "bad.json");
    await writeFile(path, "{ not json");
    await assert.rejects(loadConfig(path, ENV), /is not valid JSON/);
  });

  it("resolves a route to its provider and model, and nothing else", () => {
    const config = parseConfig(base(), ENV);
    assert.deepEqual(resolveRoute(config, "default"), {
      name: "default",
      providerName: "ollama",
      provider: { baseUrl: "http://localhost:11434/v1" },
      model: "mistral",
    });
    for (const name of ["nope", "toString", "__proto__", "constructor"]) {
      assert.equal(resolveRoute(config, name), undefined, name);
    }
  });
});
