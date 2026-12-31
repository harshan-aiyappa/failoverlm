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
 * refused (S6); and so is listening beyond this machine with tenant keys off,
 * where anyone who can reach the port could spend the budget (checkpoint 2).
 *
 * A route can instead name two tier routes, fast and strong, and let a scorer
 * pick one per request by how hard the request looks (v1.1, ADR 0010). The
 * tiers are ordinary routes; failover, money and checks run on the chosen one.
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

/**
 * How much a thinking model may think before it answers, sent upstream as `reasoning_effort`
 * (ADR 0010, decision 10). Thinking counts inside max_tokens, so a thinking model behind a small
 * output cap needs "none" or it spends the cap thinking and never answers. Set per target, never per request.
 */
export const REASONING_EFFORTS = ["none", "low", "medium", "high"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

const TargetSchema = z.strictObject({
  provider: z.string().min(1),
  model: z.string().min(1),
  /** Default "instruction": every chat model accepts it. Set "prefill" only where it's been checked. */
  continuation: z.enum(CONTINUATION_METHODS).default("instruction"),
  /** Leave it out for a model that doesn't think, or to keep the provider's default. */
  reasoning: z.enum(REASONING_EFFORTS).optional(),
});

/** The two tiers of a route that routes by difficulty (ADR 0010, decision 2). */
export const TIERS = ["fast", "strong"] as const;
export type Tier = (typeof TIERS)[number];
/** How a request's difficulty is scored. "heuristic" reads the text (src/routing/difficulty/heuristic.ts); kNN arrives in D2. */
export const SCORERS = ["heuristic"] as const;
export type ScorerName = (typeof SCORERS)[number];

const ROUTE_NAME = /^[A-Za-z0-9._:/-]+$/;
const ROUTE_NAME_MESSAGE = "route names: letters, digits and . _ : / -";

const DifficultySchema = z.strictObject({
  /** The routes each tier sends to: ordinary routes, each with its own chain, cap and deadline. */
  tiers: z.strictObject({
    fast: z.string().regex(ROUTE_NAME, ROUTE_NAME_MESSAGE),
    strong: z.string().regex(ROUTE_NAME, ROUTE_NAME_MESSAGE),
  }),
  scorer: z.enum(SCORERS).default("heuristic"),
  /** A score at or above this goes to the strong tier. Scores run from 0 (easy) to 1 (hard). */
  threshold: z.number().min(0).max(1).default(0.5),
  /**
   * Whether a caller may pick the tier with the x-failoverlm-tier header. Only keys made with
   * --choose-tier may, even then (decision 6). Default false: the scorer decides.
   */
  override: z.boolean().default(false),
});

/** The settings a tiered route takes from its tiers: setting them on it too would be ignored, so it's refused. */
const TIER_OWNED = ["maxOutputTokens", "deadlineMs", "personalData", "onRefusal"] as const;

const RouteSchema = z.strictObject({
  /** Tried in this order until one answers. A route has targets or difficulty, never both. */
  targets: z.array(TargetSchema).min(1).max(5).optional(),
  /** Pick one of two tier routes per request, by how hard the request looks (ADR 0010). */
  difficulty: DifficultySchema.optional(),
  /**
   * The most output any answer on this route may use. The gateway sends the smaller of this and the
   * client's max_tokens, so a budget hold (which reserves this much) is a real bound.
   */
  maxOutputTokens: z.number().int().min(1).max(1_000_000).default(1_024),
  /** The caller's whole wait, every attempt and the answer included. Each attempt gets what's left. */
  deadlineMs: z.number().int().min(1_000).max(600_000).default(60_000),
  /** The request may hold personal data: every target must run on this machine. On a tiered route: both tiers must be localOnly. */
  localOnly: z.boolean().default(false),
  /**
   * Structured personal data in requests (emails, phone numbers, card, Aadhaar and PAN numbers):
   * "redact" replaces it with placeholders before any provider sees it and restores it in the reply;
   * "send" passes it as it is (a localOnly route, or a provider approved for it). Names and addresses
   * are not caught either way (S6, ADR 0006).
   */
  personalData: z.enum(["redact", "send"]).default("redact"),
  /**
   * A target that refuses with no text (finish reason content_filter): "stop" returns the refusal
   * as the answer; "next" tries the next target. Default "stop" (checkpoint 2): walking a refusal
   * down the chain is a search for a model that will say yes, so it's an opt-in per route.
   */
  onRefusal: z.enum(["stop", "next"]).default("stop"),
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
  /** Margin on the input estimate in a hold (tokenizers differ; the estimate runs 17% low on code). */
  inputMargin: z.number().min(0).max(1).default(0.2),
  /** Holds expire this long after the route's deadline, if never settled (a crashed request). */
  holdGraceMs: z.number().int().min(1_000).max(3_600_000).default(30_000),
  /** What one instance may spend per offlineWindowMs while the budget store is unreachable, before refusing requests. */
  offlineAllowanceMicros: z.number().int().min(0).max(1_000_000_000).default(1_000),
  /** The window the offline allowance is counted in. It resets when the window ends, never when the store answers once. */
  offlineWindowMs: z.number().int().min(60_000).max(86_400_000).default(3_600_000),
});

/**
 * The built-in MCP tools, in the order every tools/list shows them (ADR 0011, decision 4). After them
 * comes one `prompt.<id>` per registered prompt that can be a tool (src/mcp/prompt-tools.ts), by id.
 */
export const MCP_TOOLS = ["list_routes", "budget_status", "ask"] as const;
export type McpToolName = (typeof MCP_TOOLS)[number];
/** A registered prompt as an MCP tool: `prompt.` and the prompt's id. */
export const PROMPT_TOOL = /^prompt\.([a-z0-9][a-z0-9-]{0,62})$/;

const McpSchema = z.strictObject({
  /** Default true; false keeps the settings and answers /mcp with a 404. */
  enabled: z.boolean().default(true),
  /**
   * The tools served: built-in names and `prompt.<id>`. Default: every built-in that can work with this
   * config (budget_status needs money), and a `prompt.<id>` for each pinned prompt that can be a tool.
   */
  tools: z.array(z.union([z.enum(MCP_TOOLS), z.string().regex(PROMPT_TOOL, 'MCP tools: a built-in name or "prompt.<id>"')])).min(1).optional(),
  /**
   * Browser origins allowed to call /mcp, e.g. "http://localhost:5173". A request with any other Origin
   * header is refused (DNS rebinding); one without the header (not from a browser) is let through.
   */
  allowedOrigins: z.array(z.url({ protocol: /^https?$/ })).default([]),
  /** Requests a minute one key (or, with keys off, one address) may send to /mcp, on top of the key's own rate. */
  callsPerMinute: z.number().int().min(1).max(100_000).default(60),
});

const ConfigSchema = z.strictObject({
  server: z
    .strictObject({
      host: z.string().min(1).default("127.0.0.1"),
      port: z.number().int().min(0).max(65_535).default(8080),
    })
    .default({ host: "127.0.0.1", port: 8080 }),
  providers: z.record(z.string().regex(/^[a-z0-9-]+$/, "provider names: lower-case letters, digits, dashes"), ProviderSchema),
  routes: z.record(z.string().regex(ROUTE_NAME, ROUTE_NAME_MESSAGE), RouteSchema),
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
   * Prompt versions never to be served again, as "id@version" (checkpoint 2): a request that names
   * one gets a 410, and "the latest version" skips them. A pin or canary on one stops the start.
   */
  retiredPrompts: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}@[1-9][0-9]*$/, 'retired prompts are named "id@version"')).default([]),
  /**
   * Tenant keys (S6). When set, every request needs `Authorization: Bearer flm_live_…`; the key
   * decides the tenant, the routes it may use and its rate. Keys live in Postgres (npm run keys).
   */
  auth: z
    .strictObject({
      /** How long a key lookup is cached: a revoked key keeps working at most this long. */
      cacheMs: z.number().int().min(0).max(60_000).default(5_000),
      /**
       * Refused keys one client address may send a minute; past that, keys that aren't cached as good
       * get a 429 without a lookup. 0 turns it off: do that behind a load balancer, where every caller
       * shares its address, and limit there instead.
       */
      failedKeysPerMinute: z.number().int().min(0).max(100_000).default(30),
    })
    .optional(),
  /** Where the gateway may send requests (S6). When set, every provider's origin must be listed. */
  egress: z.strictObject({ allow: z.array(z.url({ protocol: /^https?$/ })).min(1) }).optional(),
  /** Tools over MCP at POST /mcp (v1.1, ADR 0011). Without it, /mcp is a 404. */
  mcp: McpSchema.optional(),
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
export type McpConfig = NonNullable<GatewayConfig["mcp"]>;
type RouteConfig = z.infer<typeof RouteSchema>;
type Difficulty = z.infer<typeof DifficultySchema>;
export type Env = Readonly<Record<string, string | undefined>>;

/** One link of a chain, with its provider looked up: everything needed to make the call. */
export interface ResolvedTarget {
  providerName: string;
  provider: ProviderConfig;
  model: string;
  continuation: ContinuationMethod;
  /** How much a thinking model may think (sent as reasoning_effort), when the target sets it. */
  reasoning?: ReasoningEffort;
  /** Its price per "provider/model", if the config has one (always, once budgets are on). */
  price?: Price;
}

/**
 * A route as the chat handler sees it. A tiered route has `difficulty` and no targets of its own:
 * the handler picks one of its two tier routes and walks that one's chain. Its deadline and output
 * cap are the strong tier's (the larger worst case), for anything that needs them before the choice.
 */
export interface ResolvedRoute {
  name: string;
  deadlineMs: number;
  maxOutputTokens: number;
  personalData: "redact" | "send";
  onRefusal: "stop" | "next";
  targets: ResolvedTarget[];
  difficulty?: ResolvedDifficulty;
}

export interface ResolvedDifficulty {
  fast: ResolvedRoute;
  strong: ResolvedRoute;
  scorer: ScorerName;
  threshold: number;
  override: boolean;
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
/** Addresses the server may listen on without tenant keys: this machine only. */
const LOOPBACK_LISTEN = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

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
    if (route.difficulty !== undefined) {
      problems.push(...tierProblems(config, routeName, route.difficulty, rawRoute(value, routeName)));
      continue;
    }
    if (route.targets === undefined) {
      problems.push(`routes.${routeName}: give it targets (a chain of models) or difficulty (two tier routes)`);
      continue;
    }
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
      if (provider.dialect === "gemini" && target.reasoning !== undefined) {
        // Gemini's thinking settings have another shape (a thinking budget); not wired until a route needs them.
        problems.push(`routes.${routeName}: ${label} speaks the gemini dialect, where reasoning isn't supported yet; leave it out`);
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
  // One id, one price: two entries that share an id must agree, or a ledger row's price id would be ambiguous.
  const byId = new Map<string, Price>();
  for (const [label, price] of [...Object.entries(config.prices), ...(config.money !== undefined ? [["money.shadowPrice", config.money.shadowPrice] as const] : [])]) {
    const seen = byId.get(price.id);
    if (seen !== undefined && (seen.inputMicrosPerMTok !== price.inputMicrosPerMTok || seen.outputMicrosPerMTok !== price.outputMicrosPerMTok)) {
      problems.push(`prices: ${label} reuses the id "${price.id}" with other numbers; give each price its own id`);
    }
    byId.set(price.id, price);
  }
  if (config.money !== undefined) {
    for (const name of [VALKEY_URL_ENV, DATABASE_URL_ENV]) {
      if (!env[name]) problems.push(`money: ${name} is not set (docker compose up -d, then see .env.example)`);
    }
  }
  if (config.auth === undefined && !LOOPBACK_LISTEN.has(config.server.host)) {
    problems.push(`server.host: ${config.server.host} can be reached from other machines, but tenant keys are off; turn on auth, or listen on 127.0.0.1`);
  }
  if (config.mcp?.tools !== undefined) {
    const tools = config.mcp.tools;
    const twice = tools.filter((tool, index) => tools.indexOf(tool) !== index);
    if (twice.length > 0) problems.push(`mcp.tools: ${[...new Set(twice)].join(", ")} listed twice`);
    if (tools.includes("budget_status") && config.money === undefined) problems.push("mcp.tools: budget_status needs money (budgets are off, so there is nothing to report)");
  }
  for (const origin of config.mcp?.allowedOrigins ?? []) {
    if (new URL(origin).origin !== origin.replace(/\/$/, "")) problems.push(`mcp.allowedOrigins: "${origin}" is not an origin; give scheme, host and port only, like "http://localhost:5173"`);
  }
  if (config.auth !== undefined && !env[DATABASE_URL_ENV]) {
    problems.push(`auth: ${DATABASE_URL_ENV} is not set (tenant keys live in Postgres; docker compose up -d, then see .env.example)`);
  }
  problems.push(...egressProblems(config.providers, config.egress?.allow));
  if (problems.length > 0) throw new ConfigError(problems);
  return config;
}

/** The route as written in the file, before defaults: to tell a setting given from one filled in. */
function rawRoute(value: unknown, name: string): Record<string, unknown> {
  const routes = (value as { routes?: Record<string, unknown> }).routes;
  const route = routes !== undefined && Object.hasOwn(routes, name) ? routes[name] : undefined;
  return typeof route === "object" && route !== null ? (route as Record<string, unknown>) : {};
}

/** What's wrong with a tiered route: its tiers must be two different, plain routes that agree on personal data. */
function tierProblems(config: GatewayConfig, routeName: string, difficulty: Difficulty, raw: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const at = `routes.${routeName}`;
  if (Object.hasOwn(raw, "targets")) problems.push(`${at}: give it targets or difficulty, not both`);
  const owned = TIER_OWNED.filter((setting) => Object.hasOwn(raw, setting));
  if (owned.length > 0) problems.push(`${at}: a tiered route takes ${owned.join(", ")} from its tier routes; set ${owned.length === 1 ? "it" : "them"} there`);
  const { fast, strong } = difficulty.tiers;
  if (fast === strong) problems.push(`${at}: fast and strong are both "${fast}"; a tiered route needs two different routes`);
  const tiers: { tier: Tier; name: string; route: RouteConfig }[] = [];
  for (const tier of TIERS) {
    const name = difficulty.tiers[tier];
    const route = Object.hasOwn(config.routes, name) ? config.routes[name] : undefined;
    if (route === undefined) {
      problems.push(`${at}: its ${tier} tier is "${name}", which is not in routes`);
    } else if (route.difficulty !== undefined || route.targets === undefined) {
      problems.push(`${at}: its ${tier} tier "${name}" is itself tiered; a tier must be a route with targets (one level of tiers)`);
    } else {
      tiers.push({ tier, name, route });
    }
  }
  const [first, second] = tiers;
  if (first !== undefined && second !== undefined && first.route.personalData !== second.route.personalData) {
    // The request is redacted (or not) before the tier is chosen, so both tiers must want the same.
    problems.push(`${at}: its tiers handle personal data differently (${first.name}: ${first.route.personalData}, ${second.name}: ${second.route.personalData}); make them agree`);
  }
  if (config.routes[routeName]?.localOnly === true) {
    for (const { name, route } of tiers) {
      if (!route.localOnly) problems.push(`${at}: localOnly, but its tier "${name}" is not localOnly`);
    }
  }
  return problems;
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
  if (route.difficulty !== undefined) {
    const { tiers, scorer, threshold, override } = route.difficulty;
    // parseConfig refuses a tier that is missing or tiered itself, so these are plain routes.
    const fast = tiers.fast !== name ? resolveRoute(config, tiers.fast) : undefined;
    const strong = tiers.strong !== name ? resolveRoute(config, tiers.strong) : undefined;
    if (fast === undefined || strong === undefined || fast.difficulty !== undefined || strong.difficulty !== undefined) return undefined;
    return {
      name,
      deadlineMs: strong.deadlineMs,
      maxOutputTokens: strong.maxOutputTokens,
      personalData: strong.personalData,
      onRefusal: strong.onRefusal,
      targets: [],
      difficulty: { fast, strong, scorer, threshold, override },
    };
  }
  if (route.targets === undefined) return undefined;
  const targets: ResolvedTarget[] = [];
  for (const target of route.targets) {
    const provider = Object.hasOwn(config.providers, target.provider) ? config.providers[target.provider] : undefined;
    if (provider === undefined) return undefined;
    const label = `${target.provider}/${target.model}`;
    const price = Object.hasOwn(config.prices, label) ? config.prices[label] : undefined;
    targets.push({
      providerName: target.provider,
      provider,
      model: target.model,
      continuation: target.continuation,
      ...(target.reasoning !== undefined ? { reasoning: target.reasoning } : {}),
      ...(price ? { price } : {}),
    });
  }
  return { name, deadlineMs: route.deadlineMs, maxOutputTokens: route.maxOutputTokens, personalData: route.personalData, onRefusal: route.onRefusal, targets };
}

export function routeNames(config: GatewayConfig): string[] {
  return Object.keys(config.routes);
}
