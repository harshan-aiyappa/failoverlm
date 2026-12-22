import type { Envelope, KeyRow } from "@/lib/contracts";
import { readEnv } from "@/lib/server/env";
import { currentShape, fixtureKeys } from "@/lib/server/fixtures";
import { json, ok } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** Tenant keys. v1.0.0 manages them with npm run keys only (gap key-admin). */
export async function GET(): Promise<Response> {
  const env = readEnv();
  if (env.FAILOVERLM_CONSOLE_FIXTURES !== "1") {
    return json({ state: "missing_endpoint", gap: "key-admin" } satisfies Envelope<KeyRow[]>);
  }
  return json(ok("fixture", fixtureKeys(await currentShape(env.FAILOVERLM_CONFIG_PATH)), "Development fixture: synthetic keys (prefixes flm_live_fx…), not the key store."));
}
