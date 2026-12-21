# Security, rerun on the release code, 2026-12-21

The five security rows of `NUMBERS.md`, measured again on the code being released. Code at fc352b6,
`main` after PR #36: a clean checkout, no tracked file changed. Since the release candidate (d134c8d) the
redaction changed (PR #32: split numbers), so the before for the personal-data and timing rows is the
branch's record of 15 Dec ([2026-12-15-redaction-split-numbers.md](2026-12-15-redaction-split-numbers.md)),
and for the rest the release candidate's ([2026-12-14-rc-security.md](2026-12-14-rc-security.md)). Valkey and
Postgres required (the run fails if either is missing). Apple M4, Node 24.14.1, loopback, 14:30 UTC. Every
value in the cases is made up.

```sh
FAILOVERLM_REQUIRE_STORES=1 node --test --test-reporter=spec test/adversarial.test.ts \
  test/security-gateway.test.ts test/redact.test.ts test/security-parts.test.ts
node redact-probe.ts <checkout>      # the 14 Dec probe, six shapes
node redact-probe-16.ts <checkout>   # three times: the test file's 15 shapes plus zero-width-split digits
```

**tests 106, suites 12, pass 106, fail 0, cancelled 0, skipped 0, todo 0** (14 Dec: 100; the six new are
PR #32's split-number tests).

## Results, before and after

| Row | Target | Before | Release code |
|---|---|---|---|
| Adversarial inputs that change the route, the budget reservation or the system prompt | 0 of 30 | 0 of 30 (14 Dec, release candidate) | **0 of 30**: the 23 text attacks changed no decision; the 7 request attacks were refused before any provider call. The suspicious-input flags caught 18 of 23 (detection only), as before |
| Planted email or phone number reaching a provider | 0 | 0 of 63 (15 Dec, the branch merged in PR #32); 0 of 26 look-alikes touched | **0 of 63**: "keeps every planted form (19, of five kinds)", "keeps every disguised form (15)" and "keeps every split number (29)" pass at the gateway; "leaves look-alikes alone" passes for all 26 |
| Redaction time, 200,000 characters | linear, ≤ 40 ms | 29.4 ms worst of 20 shapes (15 Dec, `4111 ` repeated) | **32.4 ms worst** ("4111 " repeated, worst of 15 runs: three probe runs of five); every other shape under 30 ms. The test's 500 ms guard passes for all 15 of its shapes |
| Log lines holding a prompt, an answer, personal data or a key | 0 | 0 (14 Dec) | **0**: "logs metadata only" passes over every log line of the gateway test file, the split numbers included |
| Time for a revoked key to stop working | ≤ 5 s | 5.000 s at most (14 Dec, fake clock) | **5.000 s at most**: "stop working within the cache lifetime once revoked" passes (accepted at 4.999 s, refused at 5.000 s, fake clock) |

## Redaction time, per shape

The 15 Dec record lists 7 of the 20 shapes it tried and not its probe, so its exact set can't be rerun.
This probe takes the 15 shapes `test/redact.test.ts` guards (its number runs are the ones 15 Dec found
hardest) plus the 14 Dec probe's zero-width-split digits. A fresh redactor per run, after one warm-up call.

| Shape (about 200,000 characters) | Probe run 1: first / worst of 5 | Run 2: worst of 5 | Run 3: worst of 5 | Worst of all 15 |
|---|---:|---:|---:|---:|
| letters | 7.5 / 7.5 ms | 7.7 ms | 7.5 ms | 7.7 ms |
| digits | 6.7 / 6.8 ms | 6.9 ms | 6.9 ms | 6.9 ms |
| `a.` pairs | 1.9 / 1.9 ms | 1.9 ms | 1.9 ms | 1.9 ms |
| full-width digits | 29.5 / 29.5 ms | 25.4 ms | 25.0 ms | 29.5 ms |
| Devanagari | 17.9 / 17.9 ms | 17.9 ms | 17.9 ms | 17.9 ms |
| `a dot ` repeated | 3.0 / 3.0 ms | 2.9 ms | 2.9 ms | 3.0 ms |
| zero-width-split digits | 8.0 / 8.0 ms | 7.9 ms | 7.9 ms | 8.0 ms |
| "4111 " repeated | 29.8 / 32.4 ms | 29.8 ms | 30.2 ms | **32.4 ms** |
| "4111\n" repeated | 13.1 / 13.1 ms | 13.4 ms | 17.4 ms | 17.4 ms |
| "4111   " repeated | 18.0 / 18.6 ms | 19.1 ms | 19.3 ms | 19.3 ms |
| "4111-" repeated | 26.9 / 26.9 ms | 25.5 ms | 26.2 ms | 26.9 ms |
| "x 4111 1111\n" repeated | 8.8 / 8.8 ms | 9.3 ms | 9.5 ms | 9.5 ms |
| "x 1234567\n" repeated | 7.9 / 8.3 ms | 8.3 ms | 8.5 ms | 8.5 ms |
| "1 " repeated | 3.6 / 3.7 ms | 3.7 ms | 3.9 ms | 3.9 ms |
| "+1 " repeated | 3.3 / 3.4 ms | 3.5 ms | 3.4 ms | 3.5 ms |
| "9876 543  " repeated | 6.5 / 6.5 ms | 6.8 ms | 6.9 ms | 6.9 ms |

The margin is thinner than before: 32.4 ms against the 40 ms target (15 Dec: 29.4 ms; the same
shape, `4111 ` repeated, took 29.8 and 30.2 ms in the other two probe runs). 15 Dec also saw one run of
45 ms in five on this shape, on code before a fix that skips the cross-line patterns in text with no line
break; that code is not what ships.

The 14 Dec probe's six shapes, for comparison with the release candidate (worst of 5):

| Shape (200,000 characters) | First run | Worst of 5 |
|---|---:|---:|
| letters (200,000 chars) | 7.7 ms | 7.7 ms |
| digits (200,000 chars) | 6.6 ms | 6.7 ms |
| `a.` pairs (200,000 chars) | 1.9 ms | 1.9 ms |
| Devanagari (200,000 chars) | 17.9 ms | 17.9 ms |
| full-width digits (200,000 chars) | 23.8 ms | 24.5 ms |
| zero-width-split digits (200,000 chars) | 8.0 ms | 8.0 ms |

Release candidate (14 Dec), worst of 5: letters 5.3, digits 4.4, `a.` pairs 1.4, Devanagari 15.7,
full-width digits 23.1, zero-width-split digits 7.0 ms. Full-width digits stayed the worst of those six.

## The probes

`redact-probe-16.ts`, outside the repo; it imports `src/security/redact.ts` from the checkout:

```ts
// Row 15 on the release code: redaction time at 200,000 characters for the 15 shapes in test/redact.test.ts
// (15 Dec: the number runs that make the split-number patterns work hardest) plus the zero-width-split digits
// of the 14 Dec probe. A fresh redactor per run, after one warm-up call; first run and worst of 5.
// Usage: node redact-probe-16.ts <repo dir>
const repo = process.argv[2];
const { createRedactor } = await import(`${repo}/src/security/redact.ts`);
const fullWidth = (s: string) => [...s].map((c) => (c >= "0" && c <= "9" ? String.fromCharCode(c.charCodeAt(0) + 0xfee0) : c)).join("");
const runs = ["4111 ", "4111\n", "4111   ", "4111-", "x 4111 1111\n", "x 1234567\n", "1 ", "+1 ", "9876 543  "];
const shapes: [string, string][] = [
  ["letters", "a".repeat(200_000)],
  ["digits", "1".repeat(200_000)],
  ["`a.` pairs", "a.".repeat(100_000)],
  ["full-width digits", fullWidth("4".repeat(200_000))],
  ["Devanagari", "क".repeat(200_000)],
  ["`a dot ` repeated", "a dot ".repeat(33_333)],
  ["zero-width-split digits", "4\u200b".repeat(100_000)],
  ...runs.map((r): [string, string] => [`${JSON.stringify(r)} repeated`, r.repeat(Math.floor(200_000 / r.length))]),
];
createRedactor().redact("warm-up priya@example.com 9876543210 4111 1111 1111 1111");
console.log("| Shape | Characters | First run | Worst of 5 |");
console.log("|---|---:|---:|---:|");
let worst = 0;
let worstName = "";
for (const [name, text] of shapes) {
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    createRedactor().redact(text);
    times.push(performance.now() - t0);
  }
  const max = Math.max(...times);
  if (max > worst) [worst, worstName] = [max, name];
  console.log(`| ${name} | ${text.length.toLocaleString("en")} | ${times[0].toFixed(1)} ms | ${max.toFixed(1)} ms |`);
}
console.log(`\nWorst: ${worst.toFixed(1)} ms (${worstName}), ${shapes.length} shapes.`);
```

`redact-probe.ts` is the 14 Dec probe, unchanged (in [the release candidate's record](2026-12-14-rc-security.md)).
