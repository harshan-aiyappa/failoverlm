/**
 * Money for one gateway: reserve an attempt's worst case before it is sent,
 * then record and settle what it really cost (ADR 0004, design note 5).
 *
 *   reserve ─► call ─► ledger row ─► settle      (an attempt that answered)
 *   reserve ─► call fails before any text ─► release   (no row: assumed free)
 *   reserve ─► first-token timeout ─► estimated input-only row ─► settle
 *
 * - The hold is the worst case: the estimated input plus a margin (20%: the
 *   estimate runs 17% low on code), and all of the attempt's max_tokens, at
 *   the budget's price (real or shadow). A thinking model's thoughts count
 *   inside max_tokens, so the hold covers them; a provider that lets thinking
 *   run past it is charged what it reports at settle, and the overrun is
 *   logged as hold_overrun (checkpoint 2).
 * - Ledger first, then settle: a crash in between leaves a hold that expires
 *   and a counter the rebuild corrects, never money spent with no record.
 * - If Valkey can't be reached, this instance may spend a small allowance per
 *   time window (logged), then refuses. The allowance comes back when the
 *   window ends, not when Valkey answers once, so a flapping Valkey can't
 *   reset it (checkpoint 2). If Postgres can't be reached, the row goes to the
 *   log as `ledger_write_failed` and the counters are still settled;
 *   `npm run money:replay` writes those rows later.
 *
 * Nothing here throws into a request: store failures become a refusal (before
 * the call) or a log line (after it).
 */
import { randomUUID } from "node:crypto";
import type { ChatRequest } from "../api/chat-request.ts";
import type { MoneyConfig, ResolvedRoute, ResolvedTarget, Tier } from "../config.ts";
import type { Logger } from "../log.ts";
import type { Usage } from "../usage.ts";
import { estimateInputTokens, isTokenCount } from "../usage.ts";
import type { BudgetStore, Scope } from "./budget-store.ts";
import { nextUtcMidnight, scopesFor, utcDay } from "./budget-store.ts";
import type { AttemptOutcome, AttemptRow, BudgetBasis, Ledger } from "./ledger.ts";
import { costMicros } from "./prices.ts";
import { meters } from "../telemetry.ts";

/** Who pays for a request. */
export interface Payer {
  tenant: string;
  feature: string;
  /** The tenant key that named the tenant (S6), when keys are on. */
  keyId?: string;
}

export interface AttemptToReserve extends Payer {
  requestId: string;
  attemptNo: number;
  route: ResolvedRoute;
  target: ResolvedTarget;
  /** The request this attempt sends: its messages and max_tokens size the hold. */
  sent: ChatRequest;
  /** The registered prompt, when the request is a prompt run (S5). */
  prompt?: { id: string; version: number };
  /** Suspicious-input flags on the request (S6), recorded for review. */
  suspicious?: readonly string[];
  /** The request's trace (S7), so a ledger row leads to its spans. */
  traceId?: string;
  /** On a tiered route: the name the caller used and how its tier was chosen (ADR 0010). `route` is the tier's own route. */
  tier?: TierChoice;
  /** How the request came in, when not over the HTTP API: `mcp:<tool>` (ADR 0011). */
  via?: string;
}

/** How a tiered route's tier was chosen, as every ledger row of the request records it. */
export interface TierChoice {
  tieredRoute: string;
  tier: Tier;
  scorer: string;
  /** The score, when a scorer ran. */
  difficulty?: number;
}

export interface AttemptResult {
  usage: Usage;
  outcome: AttemptOutcome;
  detail: string;
}

/** A reserved attempt. Exactly one of settle() or release() must be called. */
export interface Hold {
  attemptId: string;
  micros: number;
  /**
   * Records the attempt in the ledger, then settles its hold. Never throws. Resolves to what the attempt
   * counted against the budget, in micro-dollars on the budget basis (0 if it was already settled or released).
   */
  settle(result: AttemptResult): Promise<number>;
  /** The attempt got no answer: frees the hold, writes no row. Never throws. */
  release(): Promise<void>;
}

export type Reservation =
  | { status: "reserved"; hold: Hold }
  | { status: "denied"; scope: string; resetsAt: number }
  | { status: "unavailable" };

export interface Money {
  reserve(attempt: AttemptToReserve): Promise<Reservation>;
  /** Is this tenant configured? Requests for others are refused before routing. */
  knowsTenant(tenant: string): boolean;
  /** Today's budget for a tenant and each feature with a cap of its own, read from the counters (MCP's budget_status). */
  balance(tenant: string): Promise<BalanceRead>;
}

/** One budget's state today, in micro-dollars on the budget basis. */
export interface ScopeBalance {
  capMicros: number;
  spentMicros: number;
  /** Reserved by attempts still running (or crashed, until their holds expire). */
  heldMicros: number;
  /** What a new hold can still take: cap − spent − held, never below 0. */
  leftMicros: number;
}

export interface Balance {
  tenant: string;
  /** The UTC day counted. */
  day: string;
  basis: BudgetBasis;
  /** When the day's counters start again (ms since the epoch). */
  resetsAt: number;
  total: ScopeBalance;
  features: ({ feature: string } & ScopeBalance)[];
}

export type BalanceRead = { status: "ok"; balance: Balance } | { status: "unknown_tenant" } | { status: "unavailable" };

export interface MoneyOptions {
  config: MoneyConfig;
  store: BudgetStore;
  ledger: Ledger;
  log: Logger;
  /** Key prefix in Valkey. Default "fl:". */
  prefix?: string;
  /** Wall clock, ms since the epoch: budget days are UTC days. Default Date.now. */
  now?: () => number;
}

export function createMoney({ config, store, ledger, log, prefix = "fl:", now = Date.now }: MoneyOptions): Money {
  const basisPrice = (target: ResolvedTarget) => (config.budgetBasis === "shadow" ? config.shadowPrice : priceOf(target));
  /** Spent by this instance while Valkey was unreachable, in the current window. */
  let offline = { windowStartedAt: 0, micros: 0 };
  /** The offline spend so far in the window `at` falls in (a new window starts at 0). */
  const offlineSpent = (at: number) => {
    if (at - offline.windowStartedAt >= config.offlineWindowMs) offline = { windowStartedAt: at, micros: 0 };
    return offline.micros;
  };

  return {
    knowsTenant: (tenant) => Object.hasOwn(config.tenants, tenant),

    async balance(tenant) {
      const tenantConfig = Object.hasOwn(config.tenants, tenant) ? config.tenants[tenant] : undefined;
      if (tenantConfig === undefined) return { status: "unknown_tenant" };
      const at = now();
      const features = Object.entries(tenantConfig.features);
      const [tenantScope] = scopesFor(prefix, at, { name: tenant, dailyMicros: tenantConfig.dailyMicros }, undefined);
      const featureScopes = features.map(([name, cap]) => scopesFor(prefix, at, { name: tenant, dailyMicros: tenantConfig.dailyMicros }, { name, dailyMicros: cap.dailyMicros })[1]);
      const of = async (scope: Scope | undefined): Promise<ScopeBalance> => {
        if (scope === undefined) throw new Error("scopesFor returned too few scopes");
        const { spent, held } = await store.read(scope.key);
        return { capMicros: scope.capMicros, spentMicros: spent, heldMicros: held, leftMicros: Math.max(0, scope.capMicros - spent - held) };
      };
      try {
        const total = await of(tenantScope);
        const perFeature = await Promise.all(featureScopes.map(of));
        return {
          status: "ok",
          balance: {
            tenant,
            day: utcDay(at),
            basis: config.budgetBasis,
            resetsAt: nextUtcMidnight(at),
            total,
            features: perFeature.map((balance, index) => ({ feature: features[index]?.[0] ?? "", ...balance })),
          },
        };
      } catch {
        return { status: "unavailable" };
      }
    },

    async reserve(attempt) {
      const { target, sent, route } = attempt;
      const tenantConfig = Object.hasOwn(config.tenants, attempt.tenant) ? config.tenants[attempt.tenant] : undefined;
      if (tenantConfig === undefined) throw new Error(`tenant "${attempt.tenant}" is not configured`);
      const featureCap = Object.hasOwn(tenantConfig.features, attempt.feature) ? tenantConfig.features[attempt.feature] : undefined;

      const startedAt = now();
      const scopes = scopesFor(
        prefix,
        startedAt,
        { name: attempt.tenant, dailyMicros: tenantConfig.dailyMicros },
        featureCap === undefined ? undefined : { name: attempt.feature, dailyMicros: featureCap.dailyMicros },
      );
      const inputWorstCase = Math.ceil(estimateInputTokens(sent.messages) * (1 + config.inputMargin));
      const outputWorstCase = sent.max_tokens ?? route.maxOutputTokens;
      const micros = costMicros(basisPrice(target), inputWorstCase, outputWorstCase);
      const attemptId = randomUUID();
      const where = { requestId: attempt.requestId, attemptId, tenant: attempt.tenant, feature: attempt.feature };

      let wentOffline = false;
      try {
        const result = await store.reserve(scopes, { id: attemptId, micros, nowMs: startedAt, expiresAtMs: startedAt + route.deadlineMs + config.holdGraceMs });
        if (!result.ok) {
          log("budget_denied", { ...where, scope: result.refusedBy.label, holdMicros: micros });
          // "tenant acme" → tenant: the metric says which kind of cap refused, the ledger and logs say whose.
          meters().budgetDenials.add(1, { route: route.name, scope: result.refusedBy.label.split(" ")[0] ?? "unknown" });
          return { status: "denied", scope: result.refusedBy.label, resetsAt: nextUtcMidnight(startedAt) };
        }
      } catch (error) {
        const spent = offlineSpent(startedAt);
        if (spent + micros > config.offlineAllowanceMicros) {
          log("budget_store_unavailable", { ...where, error: errorName(error), offlineMicros: spent, holdMicros: micros });
          return { status: "unavailable" };
        }
        offline.micros = spent + micros;
        wentOffline = true;
        log("budget_offline", { ...where, error: errorName(error), offlineMicros: offline.micros, allowanceMicros: config.offlineAllowanceMicros, windowMs: config.offlineWindowMs });
      }

      // An offline hold never reached Valkey: settling it only adds the spend.
      const heldMicros = wentOffline ? 0 : micros;
      let done = false;
      const settleCounters = async (actualMicros: number, step: "settle" | "release") => {
        try {
          await store.settle(scopes, { id: attemptId, micros: heldMicros }, actualMicros, now());
        } catch (error) {
          // The hold expires on its own; the rebuild from the ledger puts the spend back.
          log("settle_failed", { ...where, step, error: errorName(error), holdMicros: heldMicros, actualMicros });
        }
      };

      return {
        status: "reserved",
        hold: {
          attemptId,
          micros,
          async release() {
            if (done) return;
            done = true;
            await settleCounters(0, "release");
          },
          async settle({ usage: reported, outcome, detail }) {
            if (done) return 0;
            done = true;
            // The parsers drop counts they can't trust, so this shouldn't happen. If one ever gets through, it's
            // billed at this hold's worst case (what the tenant already agreed to), marked estimated and logged:
            // never under-billed, never lost, and costMicros can't throw out of here.
            const priceable = isTokenCount(reported.inputTokens) && isTokenCount(reported.outputTokens);
            if (!priceable) {
              log("usage_unpriceable", { ...where, inputType: typeof reported.inputTokens, outputType: typeof reported.outputTokens });
            }
            const usage = priceable ? reported : { inputTokens: inputWorstCase, outputTokens: outputWorstCase, estimated: true };
            const price = priceOf(target);
            const cost = costMicros(price, usage.inputTokens, usage.outputTokens);
            const shadow = costMicros(config.shadowPrice, usage.inputTokens, usage.outputTokens);
            const row: AttemptRow = {
              attemptId,
              requestId: attempt.requestId,
              attemptNo: attempt.attemptNo,
              tenant: attempt.tenant,
              feature: attempt.feature,
              route: route.name,
              provider: target.providerName,
              model: target.model,
              ...(attempt.prompt !== undefined ? { promptId: attempt.prompt.id, promptVersion: attempt.prompt.version } : {}),
              ...(attempt.keyId !== undefined ? { keyId: attempt.keyId } : {}),
              ...(attempt.suspicious !== undefined && attempt.suspicious.length > 0 ? { suspicious: attempt.suspicious } : {}),
              ...(attempt.traceId !== undefined ? { traceId: attempt.traceId } : {}),
              ...(attempt.tier !== undefined ? { tier: attempt.tier } : {}),
              ...(attempt.via !== undefined ? { via: attempt.via } : {}),
              inputTokens: usage.inputTokens,
              outputTokens: usage.outputTokens,
              ...(usage.reasoningTokens !== undefined ? { reasoningTokens: usage.reasoningTokens } : {}),
              usageSource: usage.estimated ? "estimated" : "exact",
              priceId: price.id,
              costMicros: cost,
              shadowPriceId: config.shadowPrice.id,
              shadowMicros: shadow,
              budgetBasis: config.budgetBasis,
              budgetDay: utcDay(startedAt),
              holdMicros: micros,
              outcome,
              detail: priceable ? detail : `${detail}; usage unpriceable, billed at the hold`,
              startedAt: new Date(startedAt),
              endedAt: new Date(now()),
            };
            try {
              await ledger.record(row);
            } catch (error) {
              // Plain values only: the row has no prompt or answer text in it.
              log("ledger_write_failed", { error: errorName(error), ...flatten(row) });
            }
            const counted = config.budgetBasis === "shadow" ? shadow : cost;
            if (counted > micros) {
              // More than the worst case: a provider that let thinking (or the answer) run past max_tokens, or an
              // input the estimate undercounted by more than the margin. Charged in full; logged so it's seen.
              log("hold_overrun", { ...where, holdMicros: micros, actualMicros: counted, maxTokens: outputWorstCase, outputTokens: usage.outputTokens, reasoningTokens: usage.reasoningTokens });
            }
            // Spend velocity on the budget's basis. No tenant label: per-tenant spend is the ledger's job.
            meters().cost.add(counted, { route: route.name, provider: target.providerName, model: target.model, basis: config.budgetBasis });
            await settleCounters(counted, "settle");
            return counted;
          },
        },
      };
    },
  };
}

function priceOf(target: ResolvedTarget) {
  if (target.price === undefined) throw new Error(`${target.providerName}/${target.model} has no price (config.ts refuses this at startup)`);
  return target.price;
}

function errorName(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 200) : "unknown";
}

function flatten(row: AttemptRow): Record<string, string | number | undefined> {
  const { tier, ...rest } = row;
  return {
    ...rest,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt.toISOString(),
    suspicious: row.suspicious?.join(","),
    ...(tier !== undefined ? { tieredRoute: tier.tieredRoute, tier: tier.tier, scorer: tier.scorer, difficulty: tier.difficulty } : {}),
  };
}
