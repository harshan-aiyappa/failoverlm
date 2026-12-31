import { configEnvelope } from "@/lib/server/envelopes";
import { json } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return json(await configEnvelope());
}
