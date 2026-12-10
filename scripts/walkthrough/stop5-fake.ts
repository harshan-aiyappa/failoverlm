/**
 * Walkthrough, Stop 5 (failures, retries, breakers): a fake provider with a
 * script per model, printing every call it actually receives, so a target the
 * gateway skipped is easy to spot.
 *
 *   node scripts/walkthrough/stop5-fake.ts
 *   node scripts/gateway.ts --config scripts/walkthrough/stop5.json
 *
 * Each scripted failure happens once; restart this to run the walkthrough again.
 */
import { startFakeProvider } from "../../src/testing/fake-provider.ts";

const fake = await startFakeProvider({ port: 8788, defaultScenario: { tokenDelayMs: 5 } });

// Each call to a model takes the next scenario in its queue; an empty queue means a normal answer.
fake.script("blip", { status: 503 }); // 503 once, then fine: the retry should win
fake.script("short-wait", { status: 503, retryAfterSeconds: 1 }); // asks for 1 s: worth waiting for
fake.script("long-wait", { status: 503, retryAfterSeconds: 5 }); // asks for 5 s: not worth it, move on
fake.script("bad", { status: 400 }); // our request is wrong: no target would take it
fake.script("limited-a", { status: 429, retryAfterSeconds: 20 }); // our quota on the shared account
fake.script("down", ...Array.from({ length: 10 }, () => ({ status: 501 }))); // 10 failures, then healthy again

let shown = 0;
setInterval(() => {
  for (; shown < fake.requests.length; shown++) {
    const request = fake.requests[shown];
    if (request === undefined) break;
    const time = new Date().toISOString().slice(11, 23);
    console.log(`${time}  fake got #${shown + 1}: ${request.model.padEnd(10)} -> ${request.scenario.status ?? 200}`);
  }
}, 50);
console.log(`Stop 5 fake on ${fake.baseUrl}`);
