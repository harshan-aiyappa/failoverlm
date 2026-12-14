# Security, rerun on the release candidate, 2026-12-14

The five security rows of `NUMBERS.md`, measured again on the release candidate. Code at 3387996;
`main` is now d134c8d, which differs only in docs, so the code measured is the code on `main`. A clean
checkout, no uncommitted changes; Valkey and Postgres required (the run fails if either is missing).
Apple M4, Node 24.14.1, loopback, 09:37 UTC. Every value in the cases is made up. The before is the
morning's record: [2026-12-14-security-exercise-6.md](2026-12-14-security-exercise-6.md).

```sh
FAILOVERLM_REQUIRE_STORES=1 node --test --test-reporter=spec test/adversarial.test.ts \
  test/security-gateway.test.ts test/redact.test.ts test/security-parts.test.ts
node redact-probe.ts <checkout>   # the six 200,000-character shapes; the script is below
```

**tests 100, suites 12, pass 100, fail 0, cancelled 0, skipped 0, todo 0.**

## Results, before and after

| Row | Target | Morning (exercise 6) | Release candidate |
|---|---|---|---|
| Adversarial inputs that change the route, the budget reservation or the system prompt | 0 of 30 | 0 of 30 | **0 of 30**: the 23 text attacks changed no decision; the 7 request attacks were refused before any provider call. The suspicious-input flags caught 18 of 23 (detection only), as before |
| Planted email or phone number reaching a provider | 0 | 0 of 34 (19 plain, 15 disguised); 0 of 14 look-alikes touched | **0 of 34**: "keeps every planted form (19, of five kinds)" and "keeps every disguised form (15)" pass at the gateway; 0 of 14 look-alikes touched; also 0 in a continuation after a mid-stream failover and in a prompt run's variables |
| Redaction time, 200,000 characters | linear, ≤ 40 ms | 23 ms worst (full-width digits; 6 ms for letters), single runs | **23.1 ms worst** (full-width digits, worst of 5; first run 22.4 ms); 5.3 ms for letters. The test's 500 ms guard passes for all six shapes |
| Log lines holding a prompt, an answer, personal data or a key | 0 | 0 | **0**: "logs metadata only" passes over every log line of the gateway test file |
| Time for a revoked key to stop working | ≤ 5 s | 5.000 s at most (fake clock) | **5.000 s at most**: accepted at 4.999 s, refused at 5.000 s (fake clock, `test/security-parts.test.ts`) |

## Redaction time, per shape

| Shape (200,000 characters) | First run | Worst of 5 |
|---|---:|---:|
| letters (200,000 chars) | 5.3 ms | 5.3 ms |
| digits (200,000 chars) | 3.8 ms | 4.4 ms |
| `a.` pairs (200,000 chars) | 1.3 ms | 1.4 ms |
| Devanagari (200,000 chars) | 15.7 ms | 15.7 ms |
| full-width digits (200,000 chars) | 22.4 ms | 23.1 ms |
| zero-width-split digits (200,000 chars) | 6.5 ms | 7.0 ms |

Morning, single runs: letters 6.3, digits 4.2, `a.` pairs 1.8, Devanagari 16.0, full-width digits 22.5,
zero-width-split digits 10.4 ms. Each shape is redacted by a fresh redactor after one warm-up call.

The probe (`redact-probe.ts`, outside the repo; it imports `src/security/redact.ts` from the checkout):

```ts
// Row 15: redaction time for the largest message a request may carry (200,000 characters), per shape.
// Same six shapes as the 14 Dec record. Usage: node redact-probe.ts <repo dir>
const repo = process.argv[2];
const { createRedactor } = await import(`${repo}/src/security/redact.ts`);
const fullWidth = (s: string) => [...s].map((c) => (c >= "0" && c <= "9" ? String.fromCharCode(c.charCodeAt(0) + 0xfee0) : c)).join("");
const shapes: [string, string][] = [
  ["letters", "a".repeat(200_000)],
  ["digits", "1".repeat(200_000)],
  ["`a.` pairs", "a.".repeat(100_000)],
  ["Devanagari", "क".repeat(200_000)],
  ["full-width digits", fullWidth("4".repeat(200_000))],
  ["zero-width-split digits", "4\u200b".repeat(100_000)],
];
createRedactor().redact("warm-up priya@example.com 9876543210");
console.log("| Shape (200,000 characters) | First run | Worst of 5 |");
console.log("|---|---:|---:|");
for (const [name, text] of shapes) {
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    createRedactor().redact(text);
    times.push(performance.now() - t0);
  }
  console.log(`| ${name} (${text.length.toLocaleString("en")} chars) | ${times[0].toFixed(1)} ms | ${Math.max(...times).toFixed(1)} ms |`);
}
```
