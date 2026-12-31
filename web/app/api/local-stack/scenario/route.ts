import { scenarioRequestSchema } from "@/lib/contracts";
import { readEnv } from "@/lib/server/env";
import { networkReason } from "@/lib/server/gateway";
import { BodyError, json, readJson, sameOrigin } from "@/lib/server/http";
import { scriptNextAnswer } from "@/lib/server/local-stack";

export const dynamic = "force-dynamic";

/** Scripts how the fake provider's next answer from one model breaks. Local test stack only. */
export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return json({ error: "requests must come from the console itself" }, 403);
  const env = readEnv();
  if (env.FAILOVERLM_LOCAL_STACK_URL === undefined) return json({ error: "the local test stack isn't connected" }, 404);
  let raw: unknown;
  try {
    raw = await readJson(request, 2_000);
  } catch (error) {
    return json({ error: error instanceof BodyError ? error.message : "unreadable body" }, 400);
  }
  const parsed = scenarioRequestSchema.safeParse(raw);
  if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? "invalid scenario" }, 400);
  try {
    const response = await scriptNextAnswer(env.FAILOVERLM_LOCAL_STACK_URL, parsed.data);
    return json({ scripted: response.ok }, response.ok ? 200 : 502);
  } catch (error) {
    return json({ error: `the local stack is ${networkReason(error)}` }, 502);
  }
}
