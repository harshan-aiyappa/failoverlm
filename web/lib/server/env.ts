import "server-only";
import { z } from "zod";

/**
 * Where the console's data comes from. Read on the server only; the browser never sees these
 * values, only the status of each source (host and port, never a path or a key).
 */
const httpUrl = z
  .string()
  .trim()
  .url()
  .refine((value) => /^https?:\/\//.test(value), "must be an http(s) URL")
  .transform((value) => value.replace(/\/+$/, ""));

const schema = z.object({
  /** The FailoverLM gateway. Default: the example config's address. */
  FAILOVERLM_GATEWAY_URL: httpUrl.default("http://127.0.0.1:8080"),
  /** Prometheus's HTTP API (docker-compose.yml's observability profile maps it to http://127.0.0.1:9095). Unset: no live metrics. */
  FAILOVERLM_PROMETHEUS_URL: httpUrl.optional(),
  /** The gateway's JSON config file, read-only. Unset: no routes, providers or budgets. */
  FAILOVERLM_CONFIG_PATH: z.string().trim().min(1).optional(),
  /** "1" turns on development fixtures for the pages with no backend yet. Every fixture is labelled. */
  FAILOVERLM_CONSOLE_FIXTURES: z.enum(["0", "1"]).default("0"),
  /** The local test stack's control port (scripts/local-stack.ts). Unset: no failure scripting. */
  FAILOVERLM_LOCAL_STACK_URL: httpUrl.optional(),
});

export type ConsoleEnv = z.infer<typeof schema>;

export function readEnv(source: NodeJS.ProcessEnv = process.env): ConsoleEnv {
  const parsed = schema.safeParse({
    FAILOVERLM_GATEWAY_URL: source.FAILOVERLM_GATEWAY_URL || undefined,
    FAILOVERLM_PROMETHEUS_URL: source.FAILOVERLM_PROMETHEUS_URL || undefined,
    FAILOVERLM_CONFIG_PATH: source.FAILOVERLM_CONFIG_PATH || undefined,
    FAILOVERLM_CONSOLE_FIXTURES: source.FAILOVERLM_CONSOLE_FIXTURES || undefined,
    FAILOVERLM_LOCAL_STACK_URL: source.FAILOVERLM_LOCAL_STACK_URL || undefined,
  });
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
    throw new Error(`Console environment is not usable: ${problems}`);
  }
  return parsed.data;
}

/** Host and port of a URL: safe to show (no path, query or credentials). */
export function hostOf(url: string | undefined): string | null {
  if (url === undefined) return null;
  const parsed = URL.parse(url);
  return parsed === null ? null : parsed.host;
}
