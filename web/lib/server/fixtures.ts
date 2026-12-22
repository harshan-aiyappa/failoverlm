import "server-only";
import type { AttemptRow, KeyRow, RequestPage } from "@/lib/contracts";

/**
 * Development fixtures for the two pages the v1.0.0 gateway has no endpoint for (gaps request-log
 * and key-admin). Only served when FAILOVERLM_CONSOLE_FIXTURES=1, and every answer carries
 * source "fixture", so the page says so on every panel. Synthetic by construction: request ids
 * start fx_, key prefixes flm_live_fx, and the numbers come from a seeded generator, not traffic.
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

const ROUTES: Record<string, [string, string][]> = {
  default: [
    ["ollama", "mistral"],
    ["ollama", "llama3"],
  ],
  "hosted-free": [
    ["openrouter", "google/gemma-4-26b-a4b-it:free"],
    ["ollama", "mistral"],
  ],
};
const DETAILS_BROKEN = ["upstream_stalled", "upstream_error_event", "first_token_timeout", "upstream_status", "upstream_connection_lost"];
const FEATURES = ["summarise", "triage", "unspecified"];

let cache: { at: number; rows: AttemptRow[] } | undefined;

/** About 600 attempts over the 24 hours before `now`; some requests fail over to a second attempt. */
export function fixtureAttempts(now = Date.now()): AttemptRow[] {
  const hour = Math.floor(now / 3_600_000);
  if (cache !== undefined && cache.at === hour) return cache.rows;
  const random = seeded(20261222);
  const rows: AttemptRow[] = [];
  const routeNames = Object.keys(ROUTES);
  for (let i = 0; i < 520; i += 1) {
    const route = routeNames[random() < 0.7 ? 0 : 1] as string;
    const targets = ROUTES[route] as [string, string][];
    const tenant = random() < 0.75 ? "default" : "demo";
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
      // Shadow price of the budgets example: $0.15 in, $0.60 out per million tokens.
      const cost = Math.round((input * 150_000 + output * 600_000) / 1_000_000);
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
  cache = { at: hour, rows };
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

export function fixtureKeys(now = Date.now()): KeyRow[] {
  const day = 86_400_000;
  const at = (days: number) => new Date(now - days * day).toISOString();
  return [
    { id: "fx-key-0001", prefix: "flm_live_fx7Qa2Lm", tenant: "default", routes: null, ratePerMinute: 120, label: "support app", createdAt: at(30), expiresAt: null, revokedAt: null },
    { id: "fx-key-0002", prefix: "flm_live_fxK9m4Rt", tenant: "demo", routes: ["hosted-free"], ratePerMinute: 30, label: "demo site", createdAt: at(12), expiresAt: new Date(now + 60 * day).toISOString(), revokedAt: null },
    { id: "fx-key-0003", prefix: "flm_live_fxB21zQe", tenant: "default", routes: ["default"], ratePerMinute: null, label: "batch summaries", createdAt: at(45), expiresAt: null, revokedAt: at(3) },
    { id: "fx-key-0004", prefix: "flm_live_fxPp08Wd", tenant: "demo", routes: null, ratePerMinute: 60, label: "rotation (new)", createdAt: at(3), expiresAt: null, revokedAt: null },
  ];
}
