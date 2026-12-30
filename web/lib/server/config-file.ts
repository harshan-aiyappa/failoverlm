import "server-only";
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { z } from "zod";
import type { ConfigView, SourceStatus } from "@/lib/contracts";
import { plural } from "@/lib/format";

/**
 * Reads the gateway's JSON config, read-only, and turns it into what the console may show.
 *
 * The config is the gateway's documented input (README, ADR 0006: authority comes from config and
 * keys), not one of its internal stores, so reading it is fair. It's still sanitised: a provider's
 * address is shown as origin and path only (no credentials, no query string, where a key could
 * sit), and an API key's environment variable is reported as "set from the environment", not named.
 *
 * The defaults below are v1.0.0's (src/config.ts); test/config-parity.test.ts checks them against
 * the gateway's own loader on every example config.
 */

const DEFAULTS = {
  dialect: "openai",
  firstTokenTimeoutMs: 10_000,
  tokenGapTimeoutMs: 8_000,
  continuation: "instruction",
  maxOutputTokens: 1_024,
  deadlineMs: 60_000,
  localOnly: false,
  personalData: "redact",
  onRefusal: "stop",
  budgetBasis: "shadow",
  serverHost: "127.0.0.1",
  serverPort: 8_080,
  authCacheMs: 5_000,
  scorer: "heuristic",
  threshold: 0.5,
  override: false,
} as const;

const price = z.object({ id: z.string(), inputMicrosPerMTok: z.number(), outputMicrosPerMTok: z.number() });
const fileSchema = z.object({
  server: z.object({ host: z.string().optional(), port: z.number().optional() }).optional(),
  providers: z.record(
    z.string(),
    z.object({
      baseUrl: z.string(),
      dialect: z.string().optional(),
      apiKeyEnv: z.string().optional(),
      firstTokenTimeoutMs: z.number().optional(),
      tokenGapTimeoutMs: z.number().optional(),
    }),
  ),
  routes: z.record(
    z.string(),
    z.object({
      targets: z.array(z.object({ provider: z.string(), model: z.string(), continuation: z.string().optional() })).optional(),
      difficulty: z
        .object({
          tiers: z.object({ fast: z.string(), strong: z.string() }),
          scorer: z.string().optional(),
          threshold: z.number().optional(),
          override: z.boolean().optional(),
        })
        .optional(),
      maxOutputTokens: z.number().optional(),
      deadlineMs: z.number().optional(),
      localOnly: z.boolean().optional(),
      personalData: z.string().optional(),
      onRefusal: z.string().optional(),
    }),
  ),
  prices: z.record(z.string(), price).optional(),
  money: z
    .object({
      shadowPrice: price.optional(),
      budgetBasis: z.string().optional(),
      tenants: z.record(
        z.string(),
        z.object({ dailyMicros: z.number(), features: z.record(z.string(), z.object({ dailyMicros: z.number() })).optional() }),
      ),
    })
    .optional(),
  auth: z.object({ cacheMs: z.number().optional() }).optional(),
  egress: z.object({ allow: z.array(z.string()) }).optional(),
  prompts: z
    .record(z.string(), z.object({ version: z.number(), canary: z.object({ version: z.number(), share: z.number() }).optional() }))
    .optional(),
});

const MAX_BYTES = 1_000_000;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export class ConfigFileError extends Error {}

/** Origin and path of a provider URL: no username, password, query or fragment. */
export function safeEndpoint(raw: string): string {
  const url = URL.parse(raw);
  if (url === null) return "(not a URL)";
  return `${url.protocol}//${url.host}${url.pathname === "/" ? "" : url.pathname}`;
}

export function toView(file: z.infer<typeof fileSchema>, path: string, modifiedAt: Date): ConfigView {
  const allowed = file.egress === undefined ? undefined : new Set(file.egress.allow.map((origin) => URL.parse(origin)?.origin));
  const routes = Object.entries(file.routes).map(([name, route]) => {
    const difficulty = route.difficulty;
    // A tiered route takes its cap, deadline and data rules from its strong tier, as the gateway does
    // (src/config.ts, resolveRoute); its own localOnly is a promise both tiers keep.
    const limits = (difficulty === undefined ? undefined : Object.hasOwn(file.routes, difficulty.tiers.strong) ? file.routes[difficulty.tiers.strong] : undefined) ?? route;
    return {
      name,
      localOnly: route.localOnly ?? DEFAULTS.localOnly,
      maxOutputTokens: limits.maxOutputTokens ?? DEFAULTS.maxOutputTokens,
      deadlineMs: limits.deadlineMs ?? DEFAULTS.deadlineMs,
      personalData: limits.personalData ?? DEFAULTS.personalData,
      onRefusal: limits.onRefusal ?? DEFAULTS.onRefusal,
      targets: (route.targets ?? []).map((target) => ({
        provider: target.provider,
        model: target.model,
        continuation: target.continuation ?? DEFAULTS.continuation,
      })),
      tiers:
        difficulty === undefined
          ? null
          : {
              fast: difficulty.tiers.fast,
              strong: difficulty.tiers.strong,
              scorer: difficulty.scorer ?? DEFAULTS.scorer,
              threshold: difficulty.threshold ?? DEFAULTS.threshold,
              override: difficulty.override ?? DEFAULTS.override,
            },
    };
  });
  const providers = Object.entries(file.providers).map(([name, provider]) => {
    const url = URL.parse(provider.baseUrl);
    return {
      name,
      endpoint: safeEndpoint(provider.baseUrl),
      dialect: provider.dialect ?? DEFAULTS.dialect,
      local: url !== null && LOOPBACK.has(url.hostname),
      keyFromEnvironment: provider.apiKeyEnv !== undefined,
      firstTokenTimeoutMs: provider.firstTokenTimeoutMs ?? DEFAULTS.firstTokenTimeoutMs,
      tokenGapTimeoutMs: provider.tokenGapTimeoutMs ?? DEFAULTS.tokenGapTimeoutMs,
      egressAllowed: allowed === undefined ? null : url !== null && allowed.has(url.origin),
      routes: routes.filter((route) => route.targets.some((target) => target.provider === name)).map((route) => route.name),
    };
  });
  return {
    file: basename(path),
    modifiedAt: modifiedAt.toISOString(),
    gatewayListen: `${file.server?.host ?? DEFAULTS.serverHost}:${file.server?.port ?? DEFAULTS.serverPort}`,
    providers,
    routes,
    prices: Object.entries(file.prices ?? {}).map(([target, p]) => ({
      target,
      priceId: p.id,
      inputMicrosPerMTok: p.inputMicrosPerMTok,
      outputMicrosPerMTok: p.outputMicrosPerMTok,
    })),
    money:
      file.money === undefined
        ? null
        : {
            budgetBasis: file.money.budgetBasis ?? DEFAULTS.budgetBasis,
            shadowPrice: file.money.shadowPrice ?? null,
            budgets: Object.entries(file.money.tenants).map(([tenant, budget]) => ({
              tenant,
              dailyMicros: budget.dailyMicros,
              features: Object.entries(budget.features ?? {}).map(([feature, f]) => ({ feature, dailyMicros: f.dailyMicros })),
            })),
          },
    auth: file.auth === undefined ? null : { cacheMs: file.auth.cacheMs ?? DEFAULTS.authCacheMs },
    prompts: Object.entries(file.prompts ?? {}).map(([id, prompt]) => ({ id, version: prompt.version, canary: prompt.canary ?? null })),
  };
}

export async function readConfig(path: string): Promise<ConfigView> {
  let info;
  try {
    info = await stat(path);
  } catch {
    throw new ConfigFileError(`can't read ${basename(path)} (FAILOVERLM_CONFIG_PATH)`);
  }
  if (!info.isFile()) throw new ConfigFileError(`${basename(path)} is not a file`);
  if (info.size > MAX_BYTES) throw new ConfigFileError(`${basename(path)} is larger than 1 MB`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new ConfigFileError(`${basename(path)} is not valid JSON`);
  }
  const file = fileSchema.safeParse(parsed);
  if (!file.success) throw new ConfigFileError(`${basename(path)} doesn't look like a FailoverLM config: ${file.error.issues[0]?.message ?? "unknown"}`);
  return toView(file.data, path, info.mtime);
}

export async function configStatus(path: string | undefined): Promise<SourceStatus> {
  if (path === undefined) {
    return { configured: false, reachable: false, target: null, latencyMs: null, detail: "FAILOVERLM_CONFIG_PATH is not set" };
  }
  try {
    const view = await readConfig(path);
    return { configured: true, reachable: true, target: view.file, latencyMs: null, detail: `${plural(view.routes.length, "route")}, ${plural(view.providers.length, "provider")}` };
  } catch (error) {
    return { configured: true, reachable: false, target: basename(path), latencyMs: null, detail: error instanceof Error ? error.message : "unreadable" };
  }
}
