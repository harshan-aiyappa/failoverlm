/**
 * Walkthrough, Stop 7 (mid-stream failover): a fake provider whose first
 * targets break part way through an answer, and backups that carry it on.
 * It prints the last messages of every request, so you can see exactly what a
 * continuing target is sent.
 *
 *   node scripts/walkthrough/stop7-fake.ts
 *   node scripts/gateway.ts --config scripts/walkthrough/stop7.json
 *   node scripts/walkthrough/sse-watch.ts prefill
 *
 * Routes in stop7.json: prefill, instruction, early, stall, none, real (local mistral continues),
 * json (a prompt run whose JSON breaks after its first field; mistral continues it).
 */
import { startFakeProvider } from "../../src/testing/fake-provider.ts";
import type { Scenario } from "../../src/testing/fake-provider.ts";

const TEXT = "To reset your password, open Settings and tap Security. Then choose Reset password and follow the link we email you.";

const fake = await startFakeProvider({ port: 8788 });
const many = (scenario: Scenario): Scenario[] => Array.from({ length: 50 }, () => ({ text: TEXT, ...scenario }));

// Primaries, one per route so one route's breaker doesn't change another's demo.
fake.script("a-prefill", ...many({ tokenDelayMs: 120, failAfterTokens: 7, failMode: "error-event" }));
fake.script("a-instruction", ...many({ tokenDelayMs: 120, failAfterTokens: 7, failMode: "end-early" }));
fake.script("a-early", ...many({ tokenDelayMs: 120, failAfterTokens: 1, failMode: "reset" })); // only "To" sent: still held back
fake.script("a-stall", ...many({ tokenDelayMs: 120, failAfterTokens: 7, failMode: "stall" }));
fake.script("a-none", ...many({ tokenDelayMs: 120, failAfterTokens: 7, failMode: "error-event" }));
fake.script("a-real", ...many({ tokenDelayMs: 120, failAfterTokens: 7, failMode: "error-event" }));
// A prompt run's JSON, cut after the first field: who decides the rest? (route "json", POST /v1/prompts/run)
const JSON_TEXT = '{"category": "billing", "priority": "low", "wants_refund": false, "summary": "Customer cannot sign in"}';
fake.script("a-json", ...many({ text: JSON_TEXT, tokenDelayMs: 40, failAfterTokens: 9, failMode: "error-event" }));

// Backups: like a model that continues the partial answer it's given (prefill or instruction alike).
fake.script("b-continues", ...many({ tokenDelayMs: 60, continues: true }));
fake.script("b-none", ...many({ tokenDelayMs: 60 }));

let shown = 0;
setInterval(() => {
  for (; shown < fake.requests.length; shown++) {
    const request = fake.requests[shown];
    if (request === undefined) break;
    const tail = request.body.messages.slice(-2).map((message) => `${message.role}: ${JSON.stringify(message.content)}`);
    console.log(`fake got #${shown + 1}: ${request.model}, max_tokens ${String(request.body.max_tokens)}\n    ${tail.join("\n    ")}`);
  }
}, 50);
console.log(`Stop 7 fake on ${fake.baseUrl}`);
