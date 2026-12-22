import { z } from "zod";
import { OUTCOMES, type Envelope, type RequestPage } from "@/lib/contracts";
import { readEnv } from "@/lib/server/env";
import { currentShape, fixtureAttempts, queryAttempts } from "@/lib/server/fixtures";
import { json, ok } from "@/lib/server/http";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  q: z.string().max(100).default(""),
  route: z.string().max(64).nullable().default(null),
  outcome: z.enum(OUTCOMES).nullable().default(null),
  page: z.coerce.number().int().min(0).max(10_000).default(0),
  pageSize: z.coerce.number().int().refine((n) => [10, 25, 50, 100].includes(n)).default(25),
});

/**
 * The request log. v1.0.0 has no endpoint for it (gap request-log): the rows are in the ledger,
 * which the console doesn't read directly. With fixtures on, a labelled synthetic log stands in so
 * the table, its filters and its paging can be built and tested against the shape the endpoint needs.
 */
export async function GET(request: Request): Promise<Response> {
  const env = readEnv();
  if (env.FAILOVERLM_CONSOLE_FIXTURES !== "1") {
    return json({ state: "missing_endpoint", gap: "request-log" } satisfies Envelope<RequestPage>);
  }
  const params = new URL(request.url).searchParams;
  const parsed = querySchema.safeParse({
    q: params.get("q") ?? undefined,
    route: params.get("route") || null,
    outcome: params.get("outcome") || null,
    page: params.get("page") ?? undefined,
    pageSize: params.get("pageSize") ?? undefined,
  });
  if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? "bad query" }, 400);
  const page = queryAttempts(fixtureAttempts(await currentShape(env.FAILOVERLM_CONFIG_PATH)), parsed.data);
  return json(ok("fixture", page, "Development fixture: synthetic rows (ids start fx_), not traffic. The gateway has no request-log endpoint yet."));
}
