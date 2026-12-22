import type { Status } from "@/lib/contracts";
import { configStatus } from "@/lib/server/config-file";
import { readEnv } from "@/lib/server/env";
import { gatewayHealth } from "@/lib/server/gateway";
import { json } from "@/lib/server/http";
import { localStackStatus } from "@/lib/server/local-stack";
import { prometheusStatus } from "@/lib/server/prometheus";

export const dynamic = "force-dynamic";

/** Which sources this console can read right now: shown in the header and on Settings. */
export async function GET(): Promise<Response> {
  const env = readEnv();
  const [gateway, prometheus, config, localStack] = await Promise.all([
    gatewayHealth(env.FAILOVERLM_GATEWAY_URL),
    prometheusStatus(env.FAILOVERLM_PROMETHEUS_URL),
    configStatus(env.FAILOVERLM_CONFIG_PATH),
    localStackStatus(env.FAILOVERLM_LOCAL_STACK_URL),
  ]);
  const status: Status = {
    gateway,
    prometheus,
    config,
    localStack,
    fixtures: env.FAILOVERLM_CONSOLE_FIXTURES === "1",
    checkedAt: new Date().toISOString(),
  };
  return json(status);
}
