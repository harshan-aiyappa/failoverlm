import "server-only";
import type { AttemptRow, ConfigView, KeyRow, RequestPage } from "@/lib/contracts";
import { readConfig } from "./config-file";

/**
 * Development fixtures for the two pages the v1.0.0 gateway has no endpoint for (gaps request-log
 * and key-admin). Only served when FAILOVERLM_CONSOLE_FIXTURES=1, and every answer carries
 * source "fixture", so the page says so on every panel. Synthetic by construction: request ids
 * start fx_, key prefixes flm_live_fx, and the numbers come from a seeded generator, not traffic.
 *
 * The names in them (routes, providers, models, tenants, the shadow price) come from the gateway
 * config the console is connected to, so the filters and links match the rest of the console. With
 * no config connected, a small built-in sample stands in.
 */

/** mulberry32: a small seeded generator, so the same fixture comes back on every load and in tests. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** route → its targets in order, as [provider, model]. */
export type FixtureRoutes = Record<string, [string, string][]>;

export interface FixtureShape {
  routes: FixtureRoutes;
  tenants: string[];
  /** Micro-USD per million tokens, in and out: the price the fixture's costs are counted at. */
  shadow: { input: number; output: number };
}

/** Used only when no config is connected. */
export const SAMPLE_SHAPE: FixtureShape = {
  routes: {
    default: [
      ["ollama", "mistral"],
      ["ollama", "llama3"],
    ],
    "hosted-free": [
      ["openrouter", "google/gemma-4-26b-a4b-it:free"],
      ["ollama", "mistral"],
    ],
  },
  tenants: ["default", "demo"],
  shadow: { input: 150_000, output: 600_000 },
};

/** The fixture's names, from a config view. */
export function shapeFrom(config: ConfigView): FixtureShape {
  // A tiered route spends nothing itself: the attempts are on its tiers' routes, which are listed too.
  const routes = Object.fromEntries(
    config.routes.filter((route) => route.targets.length > 0).map((route) => [route.name, route.targets.map((t) => [t.provider, t.model] as [string, string])]),
  );
  const tenants = config.money?.budgets.map((budget) => budget.tenant) ?? [];
  const shadow = config.money?.shadowPrice;
  return {
    routes: Object.keys(routes).length > 0 ? routes : SAMPLE_SHAPE.routes,
    tenants: tenants.length > 0 ? tenants : ["default"],
    shadow: shadow ? { input: shadow.inputMicrosPerMTok, output: shadow.outputMicrosPerMTok } : SAMPLE_SHAPE.shadow,
  };
}

/** The connected config's names, or the sample when there's none (or it can't be read). */
export async function currentShape(configPath: string | undefined): Promise<FixtureShape> {
  if (configPath === undefined) return SAMPLE_SHAPE;
  try {
    return shapeFrom(await readConfig(configPath));
  } catch {
    return SAMPLE_SHAPE;
  }
}
const DETAILS_BROKEN = ["upstream_stalled", "upstream_error_event", "first_token_timeout", "upstream_status", "upstream_connection_lost"];
const FEATURES = ["summarise", "triage", "unspecified"];

let cache: { key: string; rows: AttemptRow[] } | undefined;

/** About 600 attempts over the 24 hours before `now`; some requests fail over to a second attempt. */
export function fixtureAttempts(shape: FixtureShape = SAMPLE_SHAPE, now = Date.now()): AttemptRow[] {
  const hour = Math.floor(now / 3_600_000);
  const key = `${hour}:${JSON.stringify(shape)}`;
  if (cache !== undefined && cache.key === key) return cache.rows;
  const random = seeded(20261222);
  const rows: AttemptRow[] = [];
  const routeNames = Object.keys(shape.routes);
  for (let i = 0; i < 520; i += 1) {
    // The first route takes most traffic; the rest share what's left.
    const route = (random() < 0.7 || routeNames.length === 1 ? routeNames[0] : routeNames[1 + Math.floor(random() * (routeNames.length - 1))]) as string;
    const targets = shape.routes[route] as [string, string][];
    const tenant = shape.tenants[random() < 0.75 ? 0 : Math.floor(random() * shape.tenants.length)] as string;
    const feature = FEATURES[Math.floor(random() * FEATURES.length)] as string;
    const requestId = `fx_${(i + 1).toString(36).padStart(5, "0")}`;
    let started = hour * 3_600_000 - Math.floor(random() * 86_400_000);
    const breaks = random() < 0.12;
    for (let attemptNo = 1; attemptNo <= (breaks ? 2 : 1); attemptNo += 1) {
      const [provider, model] = targets[Math.min(attemptNo - 1, targets.length - 1)] as [string, string];
      const broken = breaks && attemptNo === 1;
      const output = broken ? Math.floor(random() * 40) : 60 + Math.floor(random() * 500);
      const input = 40 + Math.floor(random() * 900);
      const duration = broken ? 400 + Math.floor(random() * 9_000) : 600 + Math.floor(random() * 6_000);
      const cost = Math.round((input * shape.shadow.input + output * shape.shadow.output) / 1_000_000);
      rows.push({
        attemptId: `fx_att_${requestId}_${attemptNo}`,
        requestId,
        attemptNo,
        tenant,
        feature,
        route,
        provider,
        model,
        inputTokens: input,
        outputTokens: output,
        costMicros: cost,
        outcome: broken ? "broken" : random() < 0.03 ? "client_closed" : "ok",
        detail: broken ? (DETAILS_BROKEN[Math.floor(random() * DETAILS_BROKEN.length)] as string) : "finished",
        startedAt: new Date(started).toISOString(),
        endedAt: new Date(started + duration).toISOString(),
      });
      started += duration;
    }
  }
  rows.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.attemptNo - a.attemptNo);
  cache = { key, rows };
  return rows;
}

export interface RequestQuery {
  q: string;
  route: string | null;
  outcome: string | null;
  page: number;
  pageSize: number;
}

/** What GET /v1/admin/attempts would do (gap request-log): filter, then page, on the server. */
export function queryAttempts(rows: AttemptRow[], query: RequestQuery): RequestPage {
  const needle = query.q.trim().toLowerCase();
  const filtered = rows.filter(
    (row) =>
      (query.route === null || row.route === query.route) &&
      (query.outcome === null || row.outcome === query.outcome) &&
      (needle === "" ||
        [row.requestId, row.tenant, row.feature, row.model, row.provider, row.detail].some((value) => value.toLowerCase().includes(needle))),
  );
  const start = query.page * query.pageSize;
  return {
    rows: filtered.slice(start, start + query.pageSize),
    total: filtered.length,
    page: query.page,
    pageSize: query.pageSize,
    routes: [...new Set(rows.map((row) => row.route))].sort(),
  };
}

export function fixtureKeys(shape: FixtureShape = SAMPLE_SHAPE, now = Date.now()): KeyRow[] {
  const day = 86_400_000;
  const [first = "default", second = first] = shape.tenants;
  const [routeA = "default", routeB = routeA] = Object.keys(shape.routes);
  const at = (days: number) => new Date(now - days * day).toISOString();
  return [
    { id: "fx-key-0001", prefix: "flm_live_fx7Qa2Lm", tenant: first, routes: null, ratePerMinute: 120, label: "support app", createdAt: at(30), expiresAt: null, revokedAt: null },
    { id: "fx-key-0002", prefix: "flm_live_fxK9m4Rt", tenant: second, routes: [routeB], ratePerMinute: 30, label: "demo site", createdAt: at(12), expiresAt: new Date(now + 60 * day).toISOString(), revokedAt: null },
    { id: "fx-key-0003", prefix: "flm_live_fxB21zQe", tenant: first, routes: [routeA], ratePerMinute: null, label: "batch summaries", createdAt: at(45), expiresAt: null, revokedAt: at(3) },
    { id: "fx-key-0004", prefix: "flm_live_fxPp08Wd", tenant: second, routes: null, ratePerMinute: 60, label: "rotation (new)", createdAt: at(3), expiresAt: null, revokedAt: null },
  ];
}
