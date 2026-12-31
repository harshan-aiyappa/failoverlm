import { KEY_PATTERN, playgroundRequestSchema } from "@/lib/contracts";
import { readEnv } from "@/lib/server/env";
import { forwardChat, networkReason } from "@/lib/server/gateway";
import { BodyError, json, readJson, sameOrigin } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** Headers of the gateway's answer that the playground shows; nothing else passes back. */
const PASS_BACK = ["content-type", "x-request-id", "retry-after", "www-authenticate", "x-failoverlm-tier", "x-failoverlm-route"];

/** The console's own refusals, shaped like the gateway's; a code lets the playground word them. */
function consoleError(status: number, message: string, code?: string): Response {
  return json({ error: { message, type: "console_error", ...(code ? { code } : {}) } }, status);
}

/**
 * Sends one playground message through the real gateway and streams its answer back unchanged.
 *
 * The browser never calls the gateway itself (it serves no CORS, and the console keeps one origin).
 * A key typed into the playground arrives here in the Authorization header, is checked for shape,
 * passed to the gateway for this one request, and is never stored, logged or echoed.
 */
export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return consoleError(403, "requests must come from the console itself");
  let raw: unknown;
  try {
    raw = await readJson(request, 32_000);
  } catch (error) {
    return error instanceof BodyError ? consoleError(error.status, error.message) : consoleError(400, "unreadable body");
  }
  const parsed = playgroundRequestSchema.safeParse(raw);
  if (!parsed.success) return consoleError(400, parsed.error.issues[0]?.message ?? "invalid request");

  const header = request.headers.get("authorization");
  let authorization: string | null = null;
  if (header !== null && header !== "") {
    const key = header.replace(/^Bearer\s+/i, "");
    if (!KEY_PATTERN.test(key)) return consoleError(400, "that doesn't look like a FailoverLM key (flm_live_ and 43 characters)");
    authorization = `Bearer ${key}`;
  }

  const env = readEnv();
  let upstream: Response;
  try {
    upstream = await forwardChat(env.FAILOVERLM_GATEWAY_URL, { request: parsed.data, authorization, signal: request.signal });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    // The gateway itself didn't answer, so no model was tried: a code of its own keeps the playground
    // from saying "no model could answer".
    return consoleError(502, networkReason(error), "gateway_unreachable");
  }
  const headers = new Headers({ "cache-control": "no-store" });
  for (const name of PASS_BACK) {
    const value = upstream.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}
