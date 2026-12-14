/**
 * Measures the latency the gateway adds (NUMBERS.md: p50 ≤ 15 ms, p95 ≤ 40 ms).
 *
 *   npm run measure:overhead                     the gateway against the fake provider
 *   npm run measure:overhead -- --self-check     the harness against itself: its own noise floor
 *
 * Options: --pairs 200 (measured pairs), --warmup 20 (discarded pairs),
 * --concurrency 1 (pairs in flight at once: overhead under load),
 * --fallback (the route gets a second target, never called: with someone who could continue the
 * answer, the gateway holds back the unfinished last word, as on any route with a fallback).
 *
 * The gateway runs as its own process, as it would in production, in front of
 * an in-process fake provider with fixed timing. Each pair is one request
 * straight to the fake and one through the gateway, in alternating order.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DEFAULT_TEXT, startFakeProvider } from "../src/testing/fake-provider.ts";
import { formatReport, measureOverhead, timeStream } from "./overhead/measure.ts";

const TARGET = { p50: 15, p95: 40 };

const { values } = parseArgs({
  options: {
    "self-check": { type: "boolean", default: false },
    pairs: { type: "string", default: "200" },
    warmup: { type: "string", default: "20" },
    concurrency: { type: "string", default: "1" },
    fallback: { type: "boolean", default: false },
  },
});
const pairs = Number(values.pairs);
const warmup = Number(values.warmup);
const concurrency = Number(values.concurrency);
if (!Number.isInteger(pairs) || pairs < 1 || !Number.isInteger(warmup) || warmup < 0 || !Number.isInteger(concurrency) || concurrency < 1) {
  console.error("--pairs and --concurrency must be 1 or more and --warmup 0 or more, all whole numbers");
  process.exit(1);
}
const load =
  (concurrency === 1 ? "one request at a time" : `${concurrency} pairs at once (${concurrency} requests in flight, about half through the gateway)`) +
  (values.fallback ? ", on a route with a fallback target (never called)" : ", on a route with one target");

// A provider with fixed, known timing: 50 ms to the first token, 5 ms between tokens.
const fake = await startFakeProvider({ defaultScenario: { firstTokenDelayMs: 50, tokenDelayMs: 5, text: DEFAULT_TEXT } });
const message = [{ role: "user", content: "Measure me." }];
const direct = () => timeStream(`${fake.baseUrl}/chat/completions`, { model: "fake", stream: true, messages: message });

const cleanups: (() => Promise<void>)[] = [() => fake.close()];
try {
  if (values["self-check"]) {
    const report = await measureOverhead({ baseline: direct, candidate: direct, pairs, warmup, concurrency });
    console.log(`Self-check: the fake provider against itself, ${pairs} pairs after ${warmup} warm-up pairs, ${load}.`);
    console.log("Both sides are the same path, so 'added' is the harness's own noise.\n");
    console.log(formatReport(report, { baseline: "direct A", candidate: "direct B" }));
  } else {
    const gatewayUrl = await startGateway(fake.baseUrl, values.fallback, cleanups);
    const viaGateway = () => timeStream(`${gatewayUrl}/v1/chat/completions`, { model: "test", stream: true, messages: message });
    const report = await measureOverhead({ baseline: direct, candidate: viaGateway, pairs, warmup, concurrency });
    console.log(`Gateway overhead: ${pairs} pairs after ${warmup} warm-up pairs, ${load}.`);
    console.log(`Node ${process.version}, ${cpus()[0]?.model ?? "unknown CPU"}, ${new Date().toISOString().slice(0, 10)}.\n`);
    console.log(formatReport(report, { baseline: "direct", candidate: "via gateway" }));
    console.log(`\nThrough the gateway: ${Math.round((pairs / report.elapsedMs) * 1000)} streamed requests a second (as many again direct).`);
    const { ttft, total } = report.added;
    const verdict = (s: { p50: number; p95: number }) =>
      s.p50 <= TARGET.p50 && s.p95 <= TARGET.p95 ? "within target" : "OVER TARGET";
    console.log(`\nTarget p50 ≤ ${TARGET.p50} ms, p95 ≤ ${TARGET.p95} ms: first token ${verdict(ttft)}, whole answer ${verdict(total)}.`);
    console.log("Compare with --self-check: about that much of 'added' is measurement noise.");
  }
} finally {
  for (const cleanup of cleanups.reverse()) await cleanup();
}

/** Starts scripts/gateway.ts as a child process with one route to the fake (and a fallback, never called); returns its URL. */
async function startGateway(fakeBaseUrl: string, fallback: boolean, cleanups: (() => Promise<void>)[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "failoverlm-overhead-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const configPath = join(dir, "config.json");
  await writeFile(
    configPath,
    JSON.stringify({
      server: { host: "127.0.0.1", port: 0 },
      providers: { fake: { baseUrl: fakeBaseUrl } },
      routes: {
        test: { targets: [{ provider: "fake", model: "fake" }, ...(fallback ? [{ provider: "fake", model: "fake-backup" }] : [])] },
      },
    }),
  );

  const script = fileURLToPath(new URL("gateway.ts", import.meta.url));
  const child = spawn(process.execPath, [script, "--config", configPath], { stdio: ["ignore", "pipe", "inherit"] });
  cleanups.push(async () => {
    if (child.exitCode !== null) return;
    child.kill("SIGTERM");
    await once(child, "exit");
  });

  // Read stdout to the end (the gateway logs every request there), and pick out the address.
  const lines = createInterface({ input: child.stdout });
  return new Promise<string>((resolve, reject) => {
    lines.on("line", (line) => {
      try {
        const entry = JSON.parse(line) as { event?: string; url?: string };
        if (entry.event === "listening" && typeof entry.url === "string") resolve(entry.url);
      } catch {
        // not a log line
      }
    });
    child.once("exit", (code) => reject(new Error(`the gateway exited (code ${code}) before listening`)));
  });
}
