/**
 * Walkthrough, Stop 6 (the stream out): a fake provider with two misbehaving
 * models, printing every call it receives.
 *
 *   node scripts/walkthrough/stop6-fake.ts
 *   node scripts/gateway.ts --config scripts/walkthrough/stop6.json
 *
 * Route "m" in stop6.json is local mistral through Ollama; "breaks" and
 * "no-usage" come here.
 */
import { startFakeProvider } from "../../src/testing/fake-provider.ts";
import type { Scenario } from "../../src/testing/fake-provider.ts";

const fake = await startFakeProvider({ port: 8788 });
const many = (scenario: Scenario): Scenario[] => Array.from({ length: 50 }, () => scenario);
fake.script("breaks", ...many({ tokenDelayMs: 100, failAfterTokens: 4, failMode: "error-event" })); // dies after 4 tokens
fake.script("no-usage", ...many({ omitUsage: true })); // answers, but never says how many tokens it used

let shown = 0;
setInterval(() => {
  for (; shown < fake.requests.length; shown++) {
    const request = fake.requests[shown];
    if (request === undefined) break;
    console.log(`fake got #${shown + 1}: ${request.model}`);
  }
}, 50);
console.log(`Stop 6 fake on ${fake.baseUrl}`);
