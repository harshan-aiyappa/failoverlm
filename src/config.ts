/**
 * Gateway configuration: providers, and routes that clients pick by name.
 *
 * A client sends `"model": "<route name>"`; the route is an ordered chain of
 * targets (provider + model), tried in turn until one answers. API keys never
 * go in the file: a provider names the environment variable that holds its
 * key, and startup fails if a route needs a key that isn't set.
 *
 * Policy is checked here, at startup, not during a request: a `localOnly`
 * route whose chain includes a provider off this machine is refused, so no
 * fallback can ever carry its data to the cloud; with budgets on, a target
 * without a price is refused, so no call can spend money nobody can count;
 * a provider address off the egress allow list, or a link-local one, is
 * refused (S6).
 */
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { egressProblems } from "./security/egress.ts";

/**
 * The API family a provider speaks (src/providers/dialect.ts):
 * - openai: chat completions (OpenRouter, Ollama's /v1, the fake provider);
 * - gemini: Google's generateContent API (AI Studio).
 */
export const DIALECTS = ["openai", "gemini"] as const;
export type DialectName = (typeof DIALECTS)[number];

const ProviderSchema = z.strictObject({
  /**
   * Base URL. openai: up to /v1, e.g. https://openrouter.ai/api/v1 or http://localhost:11434/v1.
   * gemini: up to the version, e.g. https://generativelanguage.googleapis.com/v1beta.
   */
  baseUrl: z.url({ protocol: /^https?$/ }),
  /** Default "openai". */
  dialect: z.enum(DIALECTS).default("openai"),
  /** Name of the environment variable holding the API key, e.g. OPENROUTER_API_KEY. */
  apiKeyEnv: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]*$/, "must be an environment variable name like OPENROUTER_API_KEY")
    .optional(),
  /** Longest wait for the first answer text, per attempt. Keep-alive comments don't count as text. */
  firstTokenTimeoutMs: z.number().int().min(100).max(300_000).default(10_000),
  /** Longest gap between pieces of answer text once the answer is flowing (NUMBERS.md: stall detected in ≤ 8 s). */
  tokenGapTimeoutMs: z.number().int().min(100).max(300_000).default(8_000),
});

/**
 * How a target can carry on an answer another target started (mid-stream failover):
 * - prefill: the partial answer goes in as the start of its own reply (measured: 6 of 6 clean joins on Ollama);
 * - instruction: a user message asks it to continue the partial answer (works on any chat model; joins need cleaning);
 * - none: it can start answers but never continues one (for example, a model that rejects prefill).
 */
export const CONTINUATION_METHODS = ["prefill", "instruction", "none"] as const;
export type ContinuationMethod = (typeof CONTINUATION_METHODS)[number];

const TargetSchema = z.strictObject({
  provider: z.string().min(1),
  model: z.string().min(1),
  /** Default "instruction": every chat model accepts it. Set "prefill" only where it's been checked. */
  continuation: z.enum(CONTINUATION_METHODS).default("instruction"),
});

const RouteSchema = z.strictObject({
  /** Tried in this order until one answers. */
  targets: z.array(TargetSchema).min(1).max(5),
  /**
   * The most output any answer on this route may use. The gateway sends the smaller of this and the
   * client's max_tokens, so a budget hold (which reserves this much) is a real bound.
   */
  maxOutputTokens: z.number().int().min(1).max(1_000_000).default(1_024),
  /** The caller's whole wait, every attempt and the answer included. Each attempt gets what's left. */
  deadlineMs: z.number().int().min(1_000).max(600_000).default(60_000),
  /** The request may hold personal data: every target must run on this machine. */
  localOnly: z.boolean().default(false),
  /**
   * Structured personal data in requests (emails, phone numbers, card, Aadhaar and PAN numbers):
   * "redact" replaces it with placeholders before any provider sees it and restores it in the reply;
   * "send" passes it as it is (a localOnly route, or a provider approved for it). Names and addresses
   * are not caught either way (S6, ADR 0006).
   */
  personalData: z.enum(["redact", "send"]).default("redact"),
});

/** A price, in integer micro-dollars per million tokens ($0.15 per million = 150_000). */
const PriceSchema = z.strictObject({
  /** Change it whenever the price changes: every ledger row records the price it used. */
  id: z.string().regex(/^[A-Za-z0-9._:/-]{1,100}$/, "price ids: letters, digits and . _ : / -"),
  inputMicrosPerMTok: z.number().int().min(0).max(1_000_000_000),
  outputMicrosPerMTok: z.number().int().min(0).max(1_000_000_000),
});

const NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const BudgetSchema = z.strictObject({ dailyMicros: z.number().int().min(0).max(1_000_000_000_000) });

const MoneySchema = z.strictObject({
  /**
   * What the same tokens would cost on a paid reference model. Recorded on every attempt, so budgets
   * and cost charts work at ₹0, where every real cost is zero. A stand-in, set in config.
   */
  shadowPrice: PriceSchema,
  /** Which price budgets count: the real one ("cost") or the shadow one. */
  budgetBasis: z.enum(["cost", "shadow"]).default("shadow"),
  /** Who may spend, per UTC day. A request names its tenant and feature (headers until S6's keys). */
  tenants: z.record(
    z.string().regex(NAME, "tenant names: lower-case letters, digits, _ and -"),
    z.strictObject({
      dailyMicros: BudgetSchema.shape.dailyMicros,
      /** Optional caps for single features, inside the tenant's own. */
      features: z.record(z.string().regex(NAME, "feature names: lower-case letters, digits, _ and -"), BudgetSchema).default({}),
    }),
  ),
  /** Margin on the input estimate in a hold (tokenizers differ). */
  inputMargin: z.number().min(0).max(1).default(0.1),
  /** Holds expire this long after the route's deadline, if never settled (a crashed request). */
  holdGraceMs: z.number().int().min(1_000).max(3_600_000).default(30_000),
  /** What one instance may spend while the budget store is unreachable, before refusing requests. */
  offlineAllowanceMicros: z.number().int().min(0).max(1_000_000_000).default(1_000),
});

const ConfigSchema = z.strictObject({
  server: z
    .strictObject({
      host: z.string().min(1).default("127.0.0.1"),
      port: z.number().int().min(0).max(65_535).default(8080),
    })
    .default({ host: "127.0.0.1", port: 8080 }),
  providers: z.record(z.string().regex(/^[a-z0-9-]+$/, "provider names: lower-case letters, digits, dashes"), ProviderSchema),
  routes: z.record(z.string().regex(/^[A-Za-z0-9._:/-]+$/, "route names: letters, digits and . _ : / -"), RouteSchema),
  /** Price per "provider/model". Required for every target once `money` is set. */
  prices: z.record(z.string().min(3), PriceSchema).default({}),
  /** Budgets and the cost ledger (S4). Without it, nothing is counted or capped. */
  money: MoneySchema.optional(),
  /**
   * Which version of each prompt is served when a request names the prompt without one (S5). A canary
   * sends a share of those requests to another version; rolling back is changing the pin.
   */
  prompts: z
    .record(
      z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "prompt ids: lower-case letters, digits and -"),
      z.strictObject({
        version: z.number().int().min(1),
        canary: z.strictObject({ version: z.number().int().min(1), share: z.number().gt(0).lt(1) }).optional(),
      }),
    )
    .default({}),
  /**
   * Tenant keys (S6). When set, every request needs `Authorization: Bearer flm_live_…`; the key
   * decides the tenant, the routes it may use and its rate. Keys live in Postgres (npm run keys).
   */
  auth: z
    .strictObject({
      /** How long a key lookup is cached: a revoked key keeps working at most this long. */
      cacheMs: z.number().int().min(0).max(60_000).default(5_000),
    })
    .optional(),
  /** Where the gateway may send requests (S6). When set, every provider's origin must be listed. */
  egress: z.strictObject({ allow: z.array(z.url({ protocol: /^https?$/ })).min(1) }).optional(),
});

/** Where the money slice's stores are, read from the environment (never from the file). */
export const VALKEY_URL_ENV = "FAILOVERLM_VALKEY_URL";
export const DATABASE_URL_ENV = "FAILOVERLM_DATABASE_URL";

export type GatewayConfig = z.infer<typeof ConfigSchema>;
export type ProviderConfig = z.infer<typeof ProviderSchema>;
export type Price = z.infer<typeof PriceSchema>;
export type MoneyConfig = z.infer<typeof MoneySchema>;
export type PromptPins = GatewayConfig["prompts"];
export type AuthConfig = NonNullable<GatewayConfig["auth"]>;
export type Env = Readonly<Record<string, string | undefined>>;

/** One link of a chain, with its provider looked up: everything needed to make the call. */
export interface ResolvedTarget {
  providerName: string;
  provider: ProviderConfig;
  model: string;
  continuation: ContinuationMethod;
  /** Its price per "provider/model", if the config has one (always, once budgets are on). */
  price?: Price;
}

/** A route as the chat handler sees it. */
export interface ResolvedRoute {
  name: string;
  deadlineMs: number;
  maxOutputTokens: number;
  personalData: "redact" | "send";
  targets: ResolvedTarget[];
}

export class ConfigError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`invalid gateway config:\n- ${problems.join("\n- ")}`);
    this.name = "ConfigError";
    this.problems = problems;
  }
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** True if the provider runs on this machine (a loopback address), so data sent to it stays here. */
export function isLocal(provider: ProviderConfig): boolean {
  return LOOPBACK_HOSTS.has(new URL(provider.baseUrl).hostname);
}

/** Validates a parsed config file. Throws ConfigError listing every problem at once. */
export function parseConfig(value: unknown, env: Env): GatewayConfig {
  const parsed = ConfigSchema.safeParse(value);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((issue) => `${issue.path.join(".") || "(top level)"}: ${issue.message}`));
  }
  const config = parsed.data;
  const problems: string[] = [];
  if (Object.keys(config.routes).length === 0) problems.push("routes: add at least one route");

  for (const [routeName, route] of Object.entries(config.routes)) {
    const seen = new Set<string>();
    for (const target of route.targets) {
      const label = `${target.provider}/${target.model}`;
      if (seen.has(label)) problems.push(`routes.${routeName}: ${label} is in the chain twice (the gateway does the retrying)`);
      seen.add(label);
      if (!Object.hasOwn(config.providers, target.provider)) {
        problems.push(`routes.${routeName}: provider "${target.provider}" is not in providers`);
        continue;
      }
      const provider = config.providers[target.provider];
      if (provider === undefined) continue;
      if (route.localOnly && !isLocal(provider)) {
        problems.push(`routes.${routeName}: localOnly, but provider "${target.provider}" is not on this machine (${new URL(provider.baseUrl).host})`);
      }
      if (provider.dialect === "gemini" && target.continuation === "prefill") {
        // Google's reference doesn't say a closing model turn is continued, so it's never assumed.
        problems.push(`routes.${routeName}: ${label} speaks the gemini dialect, where prefill isn't documented; use "instruction"`);
      }
      const keyEnv = provider.apiKeyEnv;
      if (keyEnv !== undefined && !env[keyEnv]) {
        problems.push(`routes.${routeName}: provider "${target.provider}" needs ${keyEnv}, which is not set`);
      }
      if (config.money !== undefined && !Object.hasOwn(config.prices, label)) {
        problems.push(`routes.${routeName}: ${label} has no price; with budgets on, every target needs prices["${label}"]`);
      }
    }
  }
  if (config.money !== undefined) {
    for (const name of [VALKEY_URL_ENV, DATABASE_URL_ENV]) {
      if (!env[name]) problems.push(`money: ${name} is not set (docker compose up -d, then see .env.example)`);
    }
  }
  if (config.auth !== undefined && !env[DATABASE_URL_ENV]) {
    problems.push(`auth: ${DATABASE_URL_ENV} is not set (tenant keys live in Postgres; docker compose up -d, then see .env.example)`);
  }
  problems.push(...egressProblems(config.providers, config.egress?.allow));
  if (problems.length > 0) throw new ConfigError(problems);
  return config;
}

export async function loadConfig(path: string, env: Env): Promise<GatewayConfig> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    throw new ConfigError([`cannot read ${path}: ${(error as Error).message}`]);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ConfigError([`${path} is not valid JSON`]);
  }
  return parseConfig(value, env);
}

/** Looks up a route by the name a client sent. Undefined if there's no such route. */
export function resolveRoute(config: GatewayConfig, name: string): ResolvedRoute | undefined {
  if (!Object.hasOwn(config.routes, name)) return undefined;
  const route = config.routes[name];
  if (route === undefined) return undefined;
  const targets: ResolvedTarget[] = [];
  for (const target of route.targets) {
    const provider = Object.hasOwn(config.providers, target.provider) ? config.providers[target.provider] : undefined;
    if (provider === undefined) return undefined;
    const label = `${target.provider}/${target.model}`;
    const price = Object.hasOwn(config.prices, label) ? config.prices[label] : undefined;
    targets.push({ providerName: target.provider, provider, model: target.model, continuation: target.continuation, ...(price ? { price } : {}) });
  }
  return { name, deadlineMs: route.deadlineMs, maxOutputTokens: route.maxOutputTokens, personalData: route.personalData, targets };
}

export function routeNames(config: GatewayConfig): string[] {
  return Object.keys(config.routes);
}
