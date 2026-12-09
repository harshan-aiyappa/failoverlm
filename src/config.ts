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
 * fallback can ever carry its data to the cloud.
 */
import { readFile } from "node:fs/promises";
import { z } from "zod";

const ProviderSchema = z.strictObject({
  /** OpenAI-compatible base URL, e.g. https://openrouter.ai/api/v1 or http://localhost:11434/v1 */
  baseUrl: z.url({ protocol: /^https?$/ }),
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
  /** The caller's whole wait, every attempt and the answer included. Each attempt gets what's left. */
  deadlineMs: z.number().int().min(1_000).max(600_000).default(60_000),
  /** The request may hold personal data: every target must run on this machine. */
  localOnly: z.boolean().default(false),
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
});

export type GatewayConfig = z.infer<typeof ConfigSchema>;
export type ProviderConfig = z.infer<typeof ProviderSchema>;
export type Env = Readonly<Record<string, string | undefined>>;

/** One link of a chain, with its provider looked up: everything needed to make the call. */
export interface ResolvedTarget {
  providerName: string;
  provider: ProviderConfig;
  model: string;
  continuation: ContinuationMethod;
}

/** A route as the chat handler sees it. */
export interface ResolvedRoute {
  name: string;
  deadlineMs: number;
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
      const keyEnv = provider.apiKeyEnv;
      if (keyEnv !== undefined && !env[keyEnv]) {
        problems.push(`routes.${routeName}: provider "${target.provider}" needs ${keyEnv}, which is not set`);
      }
    }
  }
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
    targets.push({ providerName: target.provider, provider, model: target.model, continuation: target.continuation });
  }
  return { name, deadlineMs: route.deadlineMs, targets };
}

export function routeNames(config: GatewayConfig): string[] {
  return Object.keys(config.routes);
}
