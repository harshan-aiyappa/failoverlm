import { requestQuerySchema, requestsEnvelope } from "@/lib/server/envelopes";
import { json } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** The request log: fixtures, or the request-log gap (see envelopes.ts). */
export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const parsed = requestQuerySchema.safeParse({
    q: params.get("q") ?? undefined,
    route: params.get("route") || null,
    outcome: params.get("outcome") || null,
    page: params.get("page") ?? undefined,
    pageSize: params.get("pageSize") ?? undefined,
  });
  if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? "bad query" }, 400);
  return json(await requestsEnvelope(parsed.data));
}
