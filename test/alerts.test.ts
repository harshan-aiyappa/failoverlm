/**
 * The burn-rate alerts (observability/alerts/failoverlm-slo.rules.yml, docs/slo.md), checked by
 * Prometheus's own promtool: the rules parse, and the unit tests in failoverlm-slo.test.yml feed
 * synthetic good and bad traffic and say which alert fires when (an outage, Stop 15's callers who
 * give up, a slow leak, a budget just overspent) and which stay quiet (a healthy service, the same
 * outage counted the old way).
 *
 * promtool runs from the prom/prometheus image at the version the local stack runs (3.16.0), so
 * Docker is needed. Without it the tests are skipped with a reason, unless FAILOVERLM_REQUIRE_STORES
 * is set (CI sets it), where a missing Docker is a failure: an alert test must never pass by skipping.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, it } from "node:test";

const run = promisify(execFile);
const IMAGE = "prom/prometheus:v3.16.0";
const ALERTS = fileURLToPath(new URL("../observability/alerts/", import.meta.url));

async function skipUnlessDocker(): Promise<string | false> {
  try {
    await run("docker", ["version", "--format", "{{.Server.Version}}"], { timeout: 15_000 });
    return false;
  } catch {
    const reason = "Docker isn't available: the alert tests run promtool from the prom/prometheus image";
    if (process.env.FAILOVERLM_REQUIRE_STORES) throw new Error(reason);
    return reason;
  }
}

const promtool = async (...args: string[]) => {
  const { stdout, stderr } = await run("docker", ["run", "--rm", "-v", `${ALERTS}:/alerts:ro`, "-w", "/alerts", "--entrypoint", "promtool", IMAGE, ...args], {
    timeout: 300_000,
  });
  return `${stdout}${stderr}`;
};

const skip = await skipUnlessDocker();

describe("burn-rate alerts (promtool)", { skip }, () => {
  it("the rules parse: five error ratios and three alerts", async () => {
    const out = await promtool("check", "rules", "failoverlm-slo.rules.yml");
    assert.match(out, /SUCCESS: 8 rules found/);
  });

  it("fire under synthetic bad traffic and stay quiet inside the budget (failoverlm-slo.test.yml)", async () => {
    const out = await promtool("test", "rules", "failoverlm-slo.test.yml");
    assert.match(out, /SUCCESS/);
    assert.doesNotMatch(out, /FAILED/);
  });
});
