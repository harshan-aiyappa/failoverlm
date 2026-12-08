/**
 * The request FailoverLM accepts: the OpenAI chat completions shape, limited to
 * the parameters v1 understands. Anything else is refused with a 400 that names
 * it, rather than dropped silently or passed to a provider that may not support it.
 */
import { z } from "zod";

const MessageSchema = z.strictObject({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string().max(200_000),
});

const ChatRequestSchema = z.strictObject({
  /** The route name, e.g. "default". The route decides the real provider and model. */
  model: z.string().min(1).max(200),
  messages: z.array(MessageSchema).min(1).max(500),
  stream: z.boolean().optional(),
  stream_options: z.strictObject({ include_usage: z.boolean().optional() }).optional(),
  temperature: z.number().min(0).max(2).optional(),
  top_p: z.number().gt(0).max(1).optional(),
  max_tokens: z.number().int().positive().max(1_000_000).optional(),
  stop: z.union([z.string(), z.array(z.string()).max(4)]).optional(),
  seed: z.number().int().optional(),
});

export type ChatRequest = z.infer<typeof ChatRequestSchema>;
export type ChatMessage = z.infer<typeof MessageSchema>;

/** Sampling parameters forwarded to the provider unchanged. */
export const FORWARDED_PARAMETERS = ["temperature", "top_p", "max_tokens", "stop", "seed"] as const;

export type ParseResult = { ok: true; request: ChatRequest } | { ok: false; message: string; param?: string };

export function parseChatRequest(value: unknown): ParseResult {
  const parsed = ChatRequestSchema.safeParse(value);
  if (parsed.success) return { ok: true, request: parsed.data };

  const issue = parsed.error.issues[0];
  if (issue === undefined) return { ok: false, message: "invalid request" };
  const path = issue.path.join(".");

  if (issue.code === "unrecognized_keys") {
    const [key] = issue.keys;
    const where = path ? `${path}.${key}` : key;
    return { ok: false, message: `unsupported parameter "${where}"`, param: where };
  }
  if (/^messages\.\d+\.content$/.test(path) && issue.code === "invalid_type") {
    return { ok: false, message: `${path} must be a string (v1 accepts text messages only)`, param: path };
  }
  return { ok: false, message: path ? `${path}: ${issue.message}` : issue.message, ...(path ? { param: path } : {}) };
}
