import "server-only";
import type { ScenarioRequest, SourceStatus } from "@/lib/contracts";
import { hostOf } from "./env";
import { fetchWithin } from "./http";
import { networkReason } from "./gateway";

/**
 * The local test stack (scripts/local-stack.ts): the gateway in front of FailoverLM's own fake
 * provider, on this machine only. Its control port lets the playground script how the next answer
 * from one fake model breaks, so a failover can be watched end to end through the real gateway.
 * Nothing here reaches a real provider.
 */
export async function localStackStatus(baseUrl: string | undefined): Promise<SourceStatus> {
  if (baseUrl === undefined) {
    return { configured: false, reachable: false, target: null, latencyMs: null, detail: "FAILOVERLM_LOCAL_STACK_URL is not set" };
  }
  const started = performance.now();
  try {
    const response = await fetchWithin(`${baseUrl}/health`, { timeoutMs: 1_500 });
    return {
      configured: true,
      reachable: response.ok,
      target: hostOf(baseUrl),
      latencyMs: Math.round(performance.now() - started),
      detail: response.ok ? "fake provider scripting available" : `answered ${response.status}`,
    };
  } catch (error) {
    return { configured: true, reachable: false, target: hostOf(baseUrl), latencyMs: null, detail: networkReason(error) };
  }
}

export async function scriptNextAnswer(baseUrl: string, scenario: ScenarioRequest): Promise<Response> {
  return fetchWithin(`${baseUrl}/script`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(scenario),
    timeoutMs: 2_000,
  });
}
