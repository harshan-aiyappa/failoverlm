/**
 * Walkthrough, Stop 6: what holding back the last word costs on a real model.
 * Time to the first VISIBLE character (a chunk that isn't only whitespace),
 * straight to Ollama against through the gateway, in alternating order.
 *
 *   node scripts/gateway.ts --config scripts/walkthrough/stop6.json   (route "m" = local mistral)
 *   node scripts/walkthrough/stop6-visible.ts [pairs, default 30]
 *
 * measure:overhead's own rule counts a bare " " chunk as the first text, which
 * makes the gateway look slower than a reader would see it; this rule doesn't.
 */
const pairs = Number(process.argv[2] ?? 30);
const messages = [{ role: "user", content: "Name three rivers in India, one line each." }];
/** A content field holding a character that isn't whitespace (escaped \n and \t count as whitespace). */
const VISIBLE = /"content":"(?:\s|\\n|\\t)*[^"\s\\]/;

async function time(url: string, model: string): Promise<{ first: number; total: number }> {
  const start = performance.now();
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, stream: true, max_tokens: 40, temperature: 0, messages }),
  });
  if (res.body === null) throw new Error(`${url}: HTTP ${res.status} with no body`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let seen = "";
  let first: number | undefined;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (first === undefined) {
      seen += decoder.decode(value, { stream: true });
      if (VISIBLE.test(seen)) first = performance.now() - start;
    }
  }
  if (first === undefined) throw new Error(`${url}: no visible text`);
  return { first, total: performance.now() - start };
}

const direct = () => time("http://localhost:11434/v1/chat/completions", "mistral");
const gateway = () => time("http://127.0.0.1:8097/v1/chat/completions", "m");
const percentile = (values: number[], p: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? Number.NaN;
};

for (let i = 0; i < 3; i++) {
  await direct();
  await gateway();
}
const addedFirst: number[] = [];
const addedTotal: number[] = [];
for (let i = 0; i < pairs; i++) {
  let a: { first: number; total: number };
  let b: { first: number; total: number };
  if (i % 2 === 0) {
    a = await direct();
    b = await gateway();
  } else {
    b = await gateway();
    a = await direct();
  }
  addedFirst.push(b.first - a.first);
  addedTotal.push(b.total - a.total);
}
const show = (values: number[]) => `p50 ${percentile(values, 50).toFixed(1)} ms, p95 ${percentile(values, 95).toFixed(1)} ms`;
console.log(`${pairs} pairs, mistral on Ollama, warm, alternating order`);
console.log(`added at first visible character: ${show(addedFirst)}`);
console.log(`added at whole answer:            ${show(addedTotal)}`);
