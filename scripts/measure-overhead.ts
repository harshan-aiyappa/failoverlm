/**
 * Measures the latency the gateway adds (NUMBERS.md: p50 ≤ 15 ms, p95 ≤ 40 ms).
 *
 *   npm run measure:overhead -- --self-check     the harness against itself: its own noise floor
 *   npm run measure:overhead                     the gateway against the fake provider (once S1 is wired)
 *
 * Options: --pairs 200 (measured pairs), --warmup 20 (discarded pairs).
 */
import { parseArgs } from "node:util";
import { DEFAULT_TEXT, startFakeProvider } from "../src/testing/fake-provider.ts";
import { formatReport, measureOverhead, timeStream } from "./overhead/measure.ts";

const { values } = parseArgs({
  options: {
    "self-check": { type: "boolean", default: false },
    pairs: { type: "string", default: "200" },
    warmup: { type: "string", default: "20" },
  },
});
const pairs = Number(values.pairs);
const warmup = Number(values.warmup);
if (!Number.isInteger(pairs) || pairs < 1 || !Number.isInteger(warmup) || warmup < 0) {
  console.error("--pairs must be 1 or more and --warmup 0 or more, both whole numbers");
  process.exit(1);
}

if (!values["self-check"]) {
  console.error(
    "The gateway's chat pipeline isn't wired yet: it lands with the stream parser (exercise 1).\n" +
      "Run with --self-check to measure the harness's own noise floor.",
  );
  process.exit(1);
}

// A provider with fixed, known timing: 50 ms to the first token, 5 ms between tokens.
const fake = await startFakeProvider({ defaultScenario: { firstTokenDelayMs: 50, tokenDelayMs: 5, text: DEFAULT_TEXT } });
const body = { model: "fake", stream: true, messages: [{ role: "user", content: "Measure me." }] };
const direct = () => timeStream(`${fake.baseUrl}/chat/completions`, body);

try {
  const report = await measureOverhead({ baseline: direct, candidate: direct, pairs, warmup });
  console.log(`Self-check: the fake provider against itself, ${pairs} pairs after ${warmup} warm-up pairs.`);
  console.log("Both sides are the same path, so 'added' is the harness's own noise.\n");
  console.log(formatReport(report, { baseline: "direct A", candidate: "direct B" }));
} finally {
  await fake.close();
}
