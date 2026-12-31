import { keysEnvelope } from "@/lib/server/envelopes";
import { json } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** Tenant keys: fixtures, or the key-admin gap (see envelopes.ts). */
export async function GET(): Promise<Response> {
  return json(await keysEnvelope());
}
