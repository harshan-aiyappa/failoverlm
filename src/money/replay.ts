/**
 * Ledger rows that only reached the log (checkpoint 2).
 *
 * When Postgres can't be reached, money.ts writes the attempt's row to the log
 * as a `ledger_write_failed` line and still settles the counters. Those rows
 * are real spend, and the rebuild (npm run money:rebuild) only sees what's in
 * the ledger, so it would forget them. This reads such lines back into rows,
 * for `npm run money:replay` to write.
 *
 * Safe to run twice: a row is keyed by its attempt id, and the ledger ignores
 * an attempt it already has.
 */
import { z } from "zod";
import type { AttemptRow } from "./ledger.ts";

const count = z.number().int().min(0);
const name = z.string().min(1);

/** The fields money.ts logs for a row it couldn't write (flatten(row) in money.ts). */
const LoggedRow = z.object({
  event: z.literal("ledger_write_failed"),
  attemptId: z.uuid(),
  requestId: name,
  attemptNo: z.number().int().min(1),
  tenant: name,
  feature: name,
  route: name,
  provider: name,
  model: name,
  promptId: name.optional(),
  promptVersion: z.number().int().min(1).optional(),
  keyId: z.uuid().optional(),
  /** Comma-separated in the log. */
  suspicious: z.string().optional(),
  traceId: name.optional(),
  inputTokens: count,
  outputTokens: count,
  reasoningTokens: count.optional(),
  usageSource: z.enum(["exact", "estimated"]),
  priceId: name,
  costMicros: count,
  shadowPriceId: name,
  shadowMicros: count,
  budgetBasis: z.enum(["cost", "shadow"]),
  budgetDay: z.string().regex(/^\d{4}-\d\d-\d\d$/),
  holdMicros: count,
  outcome: z.enum(["ok", "broken", "client_closed"]),
  detail: z.string(),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime(),
});

export interface ReplayRead {
  rows: AttemptRow[];
  /** Lines that were ledger_write_failed but couldn't be read back: line number and why. */
  unreadable: { line: number; problem: string }[];
}

/** Every ledger_write_failed line in a JSON-lines log, as rows. Other lines are ignored. */
export function rowsFromLog(text: string): ReplayRead {
  const rows: AttemptRow[] = [];
  const unreadable: ReplayRead["unreadable"] = [];
  const seen = new Set<string>();
  text.split("\n").forEach((line, index) => {
    if (!line.includes('"ledger_write_failed"')) return;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      unreadable.push({ line: index + 1, problem: "not JSON" });
      return;
    }
    if ((value as { event?: unknown } | null)?.event !== "ledger_write_failed") return;
    const parsed = LoggedRow.safeParse(value);
    if (!parsed.success) {
      unreadable.push({ line: index + 1, problem: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") });
      return;
    }
    const logged = parsed.data;
    if (seen.has(logged.attemptId)) return; // logged twice: one row
    seen.add(logged.attemptId);
    rows.push({
      attemptId: logged.attemptId,
      requestId: logged.requestId,
      attemptNo: logged.attemptNo,
      tenant: logged.tenant,
      feature: logged.feature,
      route: logged.route,
      provider: logged.provider,
      model: logged.model,
      ...(logged.promptId !== undefined ? { promptId: logged.promptId } : {}),
      ...(logged.promptVersion !== undefined ? { promptVersion: logged.promptVersion } : {}),
      ...(logged.keyId !== undefined ? { keyId: logged.keyId } : {}),
      ...(logged.suspicious !== undefined && logged.suspicious !== "" ? { suspicious: logged.suspicious.split(",") } : {}),
      ...(logged.traceId !== undefined ? { traceId: logged.traceId } : {}),
      inputTokens: logged.inputTokens,
      outputTokens: logged.outputTokens,
      ...(logged.reasoningTokens !== undefined ? { reasoningTokens: logged.reasoningTokens } : {}),
      usageSource: logged.usageSource,
      priceId: logged.priceId,
      costMicros: logged.costMicros,
      shadowPriceId: logged.shadowPriceId,
      shadowMicros: logged.shadowMicros,
      budgetBasis: logged.budgetBasis,
      budgetDay: logged.budgetDay,
      holdMicros: logged.holdMicros,
      outcome: logged.outcome,
      detail: logged.detail,
      startedAt: new Date(logged.startedAt),
      endedAt: new Date(logged.endedAt),
    });
  });
  return { rows, unreadable };
}
