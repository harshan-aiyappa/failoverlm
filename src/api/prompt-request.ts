/**
 * The body of POST /v1/prompts/run: which prompt (optionally pinned to a
 * version), which route, and the prompt's variables.
 *
 *   { "prompt": "ticket-triage", "route": "default", "variables": { "ticket_text": "…" } }
 *   { "prompt": "ticket-triage@2", … }     exactly version 2 (evals, comparisons)
 */
import { z } from "zod";

const PromptRunSchema = z.strictObject({
  prompt: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}(@[1-9][0-9]{0,5})?$/, 'a prompt id, or "id@version"'),
  route: z.string().min(1).max(200),
  variables: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,40}$/, "variable names: lower-case letters, digits and _"), z.string().max(200_000)),
});

export interface PromptRunRequest {
  promptId: string;
  /** Undefined: the config's pin, else the latest released version. */
  version?: number;
  route: string;
  variables: Record<string, string>;
}

export type PromptRunParse = { ok: true; request: PromptRunRequest } | { ok: false; message: string; param?: string };

export function parsePromptRun(value: unknown): PromptRunParse {
  const parsed = PromptRunSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.join(".") ?? "";
    if (issue?.code === "unrecognized_keys") {
      const where = path ? `${path}.${issue.keys[0]}` : (issue.keys[0] ?? "");
      return { ok: false, message: `unsupported parameter "${where}"`, param: where };
    }
    return { ok: false, message: path ? `${path}: ${issue?.message ?? "invalid"}` : (issue?.message ?? "invalid request"), ...(path ? { param: path } : {}) };
  }
  const [promptId = "", version] = parsed.data.prompt.split("@");
  return {
    ok: true,
    request: { promptId, ...(version !== undefined ? { version: Number(version) } : {}), route: parsed.data.route, variables: parsed.data.variables },
  };
}
