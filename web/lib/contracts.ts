/**
 * What the console's own server routes (app/api/*) return to the browser.
 *
 * Every answer says where its data came from, so a panel can never show a fixture or a config file
 * as if it were live traffic. Four states:
 * - ok: data, with its source and when it was read;
 * - not_connected: the source exists but isn't configured or reachable here (how to connect it);
 * - missing_endpoint: the gateway has no API for this yet (a v1.1 backend gap, see lib/gaps.ts);
 * - error: the source answered, but not usefully.
 */
import { z } from "zod";

// No compiled parsers: zod would otherwise probe for them with Function(""), which the console's
// Content Security Policy refuses (no 'unsafe-eval'), and the browser reports a violation on every
// page. The plain parser is all these small payloads need.
z.config({ jitless: true });

export const SOURCES = ["gateway", "prometheus", "config", "fixture", "local-stack"] as const;
export const sourceSchema = z.enum(SOURCES);
export type Source = z.infer<typeof sourceSchema>;

export const GAP_IDS = [
  "request-log",
  "key-admin",
  "budget-balance",
  "breaker-state",
  "models-endpoint",
  "console-login",
  "settings-write",
] as const;
export const gapIdSchema = z.enum(GAP_IDS);
export type GapId = z.infer<typeof gapIdSchema>;

const okBase = z.object({
  state: z.literal("ok"),
  source: sourceSchema,
  fetchedAt: z.string(),
  /** Anything a reader must know to read the numbers right (e.g. "metrics, not the ledger"). */
  note: z.string().optional(),
});
const notConnected = z.object({
  state: z.literal("not_connected"),
  source: sourceSchema,
  reason: z.string(),
  howToConnect: z.string().optional(),
});
const missingEndpoint = z.object({
  state: z.literal("missing_endpoint"),
  gap: gapIdSchema,
});
const sourceError = z.object({
  state: z.literal("error"),
  source: sourceSchema,
  message: z.string(),
});

/** The envelope around any payload. */
export function envelope<T extends z.ZodType>(data: T) {
  return z.discriminatedUnion("state", [okBase.extend({ data }), notConnected, missingEndpoint, sourceError]);
}
export type Envelope<T> =
  | { state: "ok"; source: Source; fetchedAt: string; note?: string; data: T }
  | z.infer<typeof notConnected>
  | z.infer<typeof missingEndpoint>
  | z.infer<typeof sourceError>;

// ---------- status ----------

export const sourceStatusSchema = z.object({
  configured: z.boolean(),
  reachable: z.boolean(),
  /** Host and port only: never a path with a key in it. */
  target: z.string().nullable(),
  latencyMs: z.number().nullable(),
  detail: z.string().optional(),
});
export type SourceStatus = z.infer<typeof sourceStatusSchema>;

export const statusSchema = z.object({
  gateway: sourceStatusSchema,
  prometheus: sourceStatusSchema,
  config: sourceStatusSchema,
  localStack: sourceStatusSchema,
  fixtures: z.boolean(),
  checkedAt: z.string(),
});
export type Status = z.infer<typeof statusSchema>;

// ---------- config (read-only, sanitised) ----------

export const targetSchema = z.object({
  provider: z.string(),
  model: z.string(),
  continuation: z.string(),
});
/** A route that picks one of two tier routes per request, by how hard the request looks (ADR 0010). */
export const tiersSchema = z.object({
  fast: z.string(),
  strong: z.string(),
  scorer: z.string(),
  /** A score at or above this goes to strong. */
  threshold: z.number(),
  /** Whether a key made with --choose-tier may pick the tier with a header. */
  override: z.boolean(),
});
export const routeSchema = z.object({
  name: z.string(),
  localOnly: z.boolean(),
  maxOutputTokens: z.number(),
  deadlineMs: z.number(),
  personalData: z.string(),
  onRefusal: z.string(),
  /** Empty on a tiered route: its tiers are routes with their own targets. */
  targets: z.array(targetSchema),
  tiers: tiersSchema.nullable(),
});
export const providerSchema = z.object({
  name: z.string(),
  /** Origin and path only (no credentials, no query string). */
  endpoint: z.string(),
  dialect: z.string(),
  local: z.boolean(),
  keyFromEnvironment: z.boolean(),
  firstTokenTimeoutMs: z.number(),
  tokenGapTimeoutMs: z.number(),
  /** Allowed by the egress list; null when the config has no egress list. */
  egressAllowed: z.boolean().nullable(),
  routes: z.array(z.string()),
});
export const priceSchema = z.object({
  target: z.string(),
  priceId: z.string(),
  inputMicrosPerMTok: z.number(),
  outputMicrosPerMTok: z.number(),
});
export const budgetSchema = z.object({
  tenant: z.string(),
  dailyMicros: z.number(),
  features: z.array(z.object({ feature: z.string(), dailyMicros: z.number() })),
});
export const promptSchema = z.object({
  id: z.string(),
  version: z.number(),
  canary: z.object({ version: z.number(), share: z.number() }).nullable(),
});
export const configViewSchema = z.object({
  file: z.string(),
  modifiedAt: z.string(),
  gatewayListen: z.string().nullable(),
  providers: z.array(providerSchema),
  routes: z.array(routeSchema),
  prices: z.array(priceSchema),
  money: z
    .object({
      budgetBasis: z.string(),
      shadowPrice: z.object({ id: z.string(), inputMicrosPerMTok: z.number(), outputMicrosPerMTok: z.number() }).nullable(),
      budgets: z.array(budgetSchema),
    })
    .nullable(),
  auth: z.object({ cacheMs: z.number().nullable() }).nullable(),
  prompts: z.array(promptSchema),
});
export type ConfigView = z.infer<typeof configViewSchema>;
export type RouteView = z.infer<typeof routeSchema>;
export type ProviderView = z.infer<typeof providerSchema>;

// ---------- metrics (Prometheus) ----------

export const RANGES = ["15m", "1h", "6h", "24h", "7d"] as const;
export const rangeSchema = z.enum(RANGES);
export type Range = z.infer<typeof rangeSchema>;

/** Seconds between chart points for each range. The server rounds a window's end down to a whole step. */
export const RANGE_STEP_SECONDS: Record<Range, number> = { "15m": 15, "1h": 30, "6h": 180, "24h": 600, "7d": 3_600 };

export const METRIC_VIEWS = ["overview", "providers", "routing", "usage", "budgets"] as const;
export const metricViewSchema = z.enum(METRIC_VIEWS);
export type MetricView = z.infer<typeof metricViewSchema>;

/** One instant value per label set: a breakdown such as attempts by provider and result. */
export const breakdownSchema = z.array(z.object({ labels: z.record(z.string(), z.string()), value: z.number() }));
export type Breakdown = z.infer<typeof breakdownSchema>;

/** Series over time: [unix seconds, value]; null where Prometheus had no sample. */
export const seriesSchema = z.array(
  z.object({ labels: z.record(z.string(), z.string()), points: z.array(z.tuple([z.number(), z.number().nullable()])) }),
);
export type Series = z.infer<typeof seriesSchema>;

export const metricsSchema = z.object({
  range: rangeSchema,
  stepSeconds: z.number(),
  start: z.number(),
  end: z.number(),
  /** Single numbers (null: no data in the window). */
  stats: z.record(z.string(), z.number().nullable()),
  breakdowns: z.record(z.string(), breakdownSchema),
  series: z.record(z.string(), seriesSchema),
  /** Queries that failed, by name, with Prometheus's message: shown, never hidden. */
  failed: z.record(z.string(), z.string()),
});
export type Metrics = z.infer<typeof metricsSchema>;

// ---------- request log (gap: no endpoint in v1) ----------

export const OUTCOMES = ["ok", "broken", "client_closed"] as const;
export const attemptRowSchema = z.object({
  attemptId: z.string(),
  requestId: z.string(),
  attemptNo: z.number(),
  tenant: z.string(),
  feature: z.string(),
  route: z.string(),
  provider: z.string(),
  model: z.string(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  costMicros: z.number(),
  outcome: z.enum(OUTCOMES),
  detail: z.string(),
  startedAt: z.string(),
  endedAt: z.string(),
});
export type AttemptRow = z.infer<typeof attemptRowSchema>;
export const requestPageSchema = z.object({
  rows: z.array(attemptRowSchema),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
  routes: z.array(z.string()),
});
export type RequestPage = z.infer<typeof requestPageSchema>;

// ---------- keys (gap: CLI only in v1) ----------

export const keyRowSchema = z.object({
  id: z.string(),
  prefix: z.string(),
  tenant: z.string(),
  routes: z.array(z.string()).nullable(),
  ratePerMinute: z.number().nullable(),
  label: z.string().nullable(),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
});
export type KeyRow = z.infer<typeof keyRowSchema>;

// ---------- playground ----------

/** Lower-case names, as the gateway's tenant and feature headers require (src/api/server.ts). */
export const PAYER_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;
/** The gateway's key shape (src/security/keys.ts). */
export const KEY_PATTERN = /^flm_live_[A-Za-z0-9_-]{43}$/;

export const BREAK_MODES = ["none", "error-event", "end-early", "reset", "stall"] as const;

export const playgroundRequestSchema = z.object({
  route: z.string().min(1).max(64),
  prompt: z.string().trim().min(1, "Write a message to send").max(8_000, "Keep it under 8,000 characters"),
  system: z.string().max(4_000).optional(),
  maxTokens: z.number().int().min(1).max(4_096),
  tenant: z.string().regex(PAYER_NAME, "Lower-case letters, digits, _ and -").optional(),
  feature: z.string().regex(PAYER_NAME, "Lower-case letters, digits, _ and -").optional(),
});
export type PlaygroundRequest = z.infer<typeof playgroundRequestSchema>;

export const scenarioRequestSchema = z.object({
  model: z.string().min(1).max(64),
  failMode: z.enum(BREAK_MODES),
  failAfterTokens: z.number().int().min(0).max(200),
});
export type ScenarioRequest = z.infer<typeof scenarioRequestSchema>;
