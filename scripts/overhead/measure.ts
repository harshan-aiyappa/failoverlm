/**
 * Measures the latency one path adds over another, from the client's side.
 *
 * The same streaming request is sent to a baseline (the fake provider, direct)
 * and a candidate (the gateway in front of it), alternating which goes first
 * so that drift and warm-up don't favour either. Each pair gives a difference;
 * the report is the p50 and p95 of those differences.
 *
 * Black-box on purpose: it needs no tracing and measures what a caller
 * actually feels. By default pairs run one at a time. Under load (concurrency
 * above 1), that many pairs run at once: each pair still sends its two
 * requests one after the other, so `concurrency` requests are in flight in
 * total, about half of them through the gateway, and both sides of every pair
 * meet the same load.
 */

export interface Sample {
  /** From sending the request to the first answer text. */
  ttftMs: number;
  /** From sending the request to the end of the stream. */
  totalMs: number;
}

export interface Summary {
  p50: number;
  p95: number;
}

export interface OverheadReport {
  pairs: number;
  /** Pairs in flight at once. */
  concurrency: number;
  /** Wall time of the measured pairs (warm-up left out). */
  elapsedMs: number;
  baseline: { ttft: Summary; total: Summary };
  candidate: { ttft: Summary; total: Summary };
  /** Per-pair differences, candidate minus baseline. */
  added: { ttft: Summary; total: Summary };
}

// Crude on purpose: enough to spot the first non-empty content in an OpenAI-style
// stream. The gateway's real parser is src/stream/sse-parser.ts.
// Visible text only: a chunk that is just a space or a line break doesn't count.
const FIRST_CONTENT = /"content":"(?:\s|\\[nrt])*[^\s"\\]/;

/** Sends one streaming chat request and times its first answer text and its end. */
export async function timeStream(url: string, body: unknown, headers: Record<string, string> = {}): Promise<Sample> {
  const start = performance.now();
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  if (!res.ok || res.body === null) {
    await res.body?.cancel();
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let seen = "";
  let ttftMs: number | undefined;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (ttftMs === undefined) {
      seen += decoder.decode(value, { stream: true });
      if (FIRST_CONTENT.test(seen)) ttftMs = performance.now() - start;
    }
  }
  const totalMs = performance.now() - start;
  if (ttftMs === undefined) throw new Error(`no answer text in the stream from ${url}`);
  return { ttftMs, totalMs };
}

/** Nearest-rank percentile: always one of the measured values, never an interpolation. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) throw new RangeError("percentile of no values");
  if (!(p > 0 && p <= 100)) throw new RangeError(`percentile must be in (0, 100], got ${p}`);
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[rank - 1] ?? Number.NaN;
}

const summarise = (values: readonly number[]): Summary => ({ p50: percentile(values, 50), p95: percentile(values, 95) });

export async function measureOverhead(options: {
  baseline: () => Promise<Sample>;
  candidate: () => Promise<Sample>;
  pairs: number;
  /** Pairs run first and thrown away: connection set-up, JIT, caches. */
  warmup?: number;
  /** Pairs in flight at once. Default 1. */
  concurrency?: number;
}): Promise<OverheadReport> {
  const { baseline, candidate, pairs, warmup = 0, concurrency = 1 } = options;
  if (!Number.isInteger(pairs) || pairs < 1) throw new RangeError("pairs must be a whole number, 1 or more");
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new RangeError("concurrency must be a whole number, 1 or more");

  const runPair = async (index: number): Promise<[Sample, Sample]> => {
    if (index % 2 === 0) {
      const b = await baseline();
      return [b, await candidate()];
    }
    const c = await candidate();
    return [await baseline(), c];
  };

  const base: Sample[] = [];
  const cand: Sample[] = [];
  /** Runs `count` pairs, `concurrency` at a time, each worker taking the next index. */
  const runPairs = async (count: number, keep: boolean) => {
    let next = 0;
    const worker = async () => {
      for (let index = next++; index < count; index = next++) {
        const [b, c] = await runPair(index);
        if (keep) {
          base[index] = b;
          cand[index] = c;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, count) }, worker));
  };
  await runPairs(warmup, false);
  const started = performance.now();
  await runPairs(pairs, true);
  const elapsedMs = performance.now() - started;

  const diff = (pick: (s: Sample) => number) => cand.map((c, i) => pick(c) - pick(base[i] as Sample));
  return {
    pairs,
    concurrency,
    elapsedMs,
    baseline: { ttft: summarise(base.map((s) => s.ttftMs)), total: summarise(base.map((s) => s.totalMs)) },
    candidate: { ttft: summarise(cand.map((s) => s.ttftMs)), total: summarise(cand.map((s) => s.totalMs)) },
    added: { ttft: summarise(diff((s) => s.ttftMs)), total: summarise(diff((s) => s.totalMs)) },
  };
}

export function formatReport(report: OverheadReport, labels: { baseline: string; candidate: string }): string {
  const ms = (value: number) => `${value.toFixed(1).padStart(7)} ms`;
  const row = (name: string, s: Summary) => `${name.padEnd(26)}${ms(s.p50)}${ms(s.p95)}`;
  return [
    `${"".padEnd(26)}${"p50".padStart(10)}${"p95".padStart(10)}`,
    row(`${labels.baseline}, first token`, report.baseline.ttft),
    row(`${labels.baseline}, whole answer`, report.baseline.total),
    row(`${labels.candidate}, first token`, report.candidate.ttft),
    row(`${labels.candidate}, whole answer`, report.candidate.total),
    row("added, first token", report.added.ttft),
    row("added, whole answer", report.added.total),
  ].join("\n");
}
