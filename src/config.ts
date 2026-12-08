/**
 * Gateway configuration: providers, and routes that clients pick by name.
 *
 * A client sends `"model": "<route name>"`; the route says which provider and
 * model actually answer. API keys never go in the file: a provider names the
 * environment variable that holds its key, and startup fails if a route needs a
 * key that isn't set.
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
});

const TargetSchema = z.strictObject({
  provider: z.string().min(1),
  model: z.string().min(1),
});

const RouteSchema = z.strictObject({
  targets: z.array(TargetSchema).min(1).max(1, "a route has one target until chains arrive in S2"),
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

/** A route with its provider looked up: everything needed to make the call. */
export interface ResolvedRoute {
  name: string;
  providerName: string;
  provider: ProviderConfig;
  model: string;
}

export class ConfigError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`invalid gateway config:\n- ${problems.join("\n- ")}`);
    this.name = "ConfigError";
    this.problems = problems;
  }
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
    for (const target of route.targets) {
      if (!Object.hasOwn(config.providers, target.provider)) {
        problems.push(`routes.${routeName}: provider "${target.provider}" is not in providers`);
        continue;
      }
      const keyEnv = config.providers[target.provider]?.apiKeyEnv;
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
  const target = config.routes[name]?.targets[0];
  if (target === undefined || !Object.hasOwn(config.providers, target.provider)) return undefined;
  const provider = config.providers[target.provider];
  if (provider === undefined) return undefined;
  return { name, providerName: target.provider, provider, model: target.model };
}

export function routeNames(config: GatewayConfig): string[] {
  return Object.keys(config.routes);
}
