// @vitest-environment node
/**
 * The console reads the gateway's config with its own small schema (it can't import the gateway's
 * runtime). This checks the two agree: for every example config in the repo, what the console shows
 * (defaults filled in) is what the gateway's own parser resolves.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig, resolveRoute } from "../../src/config.ts";
import { readConfig, safeEndpoint } from "@/lib/server/config-file";

const dir = join(import.meta.dirname, "../../config");
const examples = readdirSync(dir).filter((name) => name.endsWith(".json"));
// Every env var a config may name, set to a dummy, so the gateway's parser checks shape only.
const env = new Proxy({} as Record<string, string>, { get: () => "set-for-test" });

describe("config parity with the gateway's parser", () => {
  it("has example configs to check", () => {
    expect(examples.length).toBeGreaterThanOrEqual(3);
  });

  for (const name of examples) {
    it(name, async () => {
      const gateway = parseConfig(JSON.parse(readFileSync(join(dir, name), "utf8")), env);
      const view = await readConfig(join(dir, name));

      expect(view.gatewayListen).toBe(`${gateway.server.host}:${gateway.server.port}`);
      expect(view.routes.map((r) => r.name)).toEqual(Object.keys(gateway.routes));
      for (const route of view.routes) {
        const g = gateway.routes[route.name];
        expect(g).toBeDefined();
        // What the chat handler enforces: a tiered route's limits are its strong tier's.
        const resolved = resolveRoute(gateway, route.name);
        expect(resolved).toBeDefined();
        expect(route).toMatchObject({
          maxOutputTokens: resolved?.maxOutputTokens,
          deadlineMs: resolved?.deadlineMs,
          localOnly: g?.localOnly,
          personalData: resolved?.personalData,
          onRefusal: resolved?.onRefusal,
        });
        expect(route.targets).toEqual((g?.targets ?? []).map((t) => ({ provider: t.provider, model: t.model, continuation: t.continuation })));
        const d = g?.difficulty;
        expect(route.tiers).toEqual(d === undefined ? null : { fast: d.tiers.fast, strong: d.tiers.strong, scorer: d.scorer, threshold: d.threshold, override: d.override });
      }
      for (const provider of view.providers) {
        const g = gateway.providers[provider.name];
        expect(provider).toMatchObject({ dialect: g?.dialect, firstTokenTimeoutMs: g?.firstTokenTimeoutMs, tokenGapTimeoutMs: g?.tokenGapTimeoutMs });
        expect(provider.keyFromEnvironment).toBe(g?.apiKeyEnv !== undefined);
      }
      expect(view.money?.budgetBasis ?? null).toBe(gateway.money?.budgetBasis ?? null);
      expect(view.auth?.cacheMs ?? null).toBe(gateway.auth?.cacheMs ?? null);
    });
  }
});

describe("safeEndpoint", () => {
  it("keeps origin and path, never credentials, a query or a fragment", () => {
    expect(safeEndpoint("https://user:secret@api.example.com/v1?key=abc#x")).toBe("https://api.example.com/v1");
    expect(safeEndpoint("http://127.0.0.1:11434/v1")).toBe("http://127.0.0.1:11434/v1");
  });
});
