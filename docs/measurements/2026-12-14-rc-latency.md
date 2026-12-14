# Latency the gateway adds, rerun on the release candidate, 2026-12-14

The same method as the morning's record ([2026-12-14-latency.md](2026-12-14-latency.md)), run again on
the release candidate to check that the numbers hold. Code at 3387996; `main` is now d134c8d, which
differs only in docs (the decision records accepted), so `src/`, `scripts/`, `test/`, `config/`,
`prompts/` and `evals/` are the code measured here. A clean checkout, no uncommitted changes.

`npm run measure:overhead`: the gateway runs as its own process (`scripts/gateway.ts`) in front of the
in-process fake provider, 50 ms to the first token, then 10 tokens 5 ms apart. Each pair is one request
straight to the fake and one through the gateway, in alternating order; "added" is the per-pair
difference. 200 pairs after 20 warm-up. The self-check runs the same load with the fake on both sides:
its "added" is the harness's own noise. Apple M4, Node 24.14.1, loopback. Budgets, tenant keys and
telemetry off. Each cell is the worse of two runs, cell by cell. The runs went first, 09:19 to 09:23 UTC,
with the machine otherwise idle.

## Commands, in run order

```sh
npm run measure:overhead -- --self-check
npm run measure:overhead                                  # twice
npm run measure:overhead -- --concurrency 10              # twice
npm run measure:overhead -- --concurrency 50              # twice
npm run measure:overhead -- --self-check --concurrency 100
npm run measure:overhead -- --concurrency 100             # twice
npm run measure:overhead -- --self-check --concurrency 200
npm run measure:overhead -- --concurrency 200             # twice
npm run measure:overhead -- --fallback                    # twice
npm run measure:overhead -- --fallback --concurrency 100  # twice
```

## Results, before and after

| Route | Pairs in flight | Requests a second through the gateway | Added, first token p50 / p95 | Added, whole answer p50 / p95 | Harness noise p95, first token / whole answer | Morning run (first token; whole answer) |
|---|---:|---:|---|---|---|---|
| One target | 1 | 5 | +2.4 / +3.9 ms | +0.9 / +6.0 ms | 1.1 / 2.9 ms | +2.1 / +3.7; +0.6 / +5.3 |
| With a fallback | 1 | 5 | **+7.3 / +9.1 ms** | +0.9 / +5.9 ms | 1.1 / 2.9 ms | +7.4 / +9.0; +0.4 / +4.5 |
| One target | 10 | 49 | +1.7 / +5.1 ms | +2.3 / +7.5 ms | — | +1.1 / +4.6; +2.0 / +7.7 |
| One target | 50 | 236–237 | +1.4 / +9.4 ms | +2.6 / +13.3 ms | — | +1.6 / +5.4; +2.6 / +8.1 |
| One target | 100 | 441–449 | +2.6 / +19.2 ms | +4.5 / +23.9 ms | 9.9 / 13.8 ms | +1.9 / +11.4; +1.8 / +20.9 |
| With a fallback | 100 | 444–453 | **+6.2 / +17.8 ms** | +1.8 / +22.5 ms | 9.9 / 13.8 ms | +7.2 / +18.3; +2.1 / +16.0 |
| One target | 200 | 766–782 | not judged (first token p95 +27.0 and +28.4 ms in the two runs) | — | **39.1 / 43.7 ms** | not judged (noise 80.1 / 79.6 ms) |

Raw reports, in run order: [2026-12-14-rc-latency-raw.txt](2026-12-14-rc-latency-raw.txt).

## What it shows

- **The numbers hold.** Every judged cell is within target (p95 ≤ 40 ms) again, on both kinds of route,
  up to 100 pairs in flight and about 445 streamed requests a second. One at a time, the cells moved by
  0.1 to 1.4 ms, within the harness's own noise (p95 1.1 / 2.9 ms). The worst cells are again at 100 pairs: +19.2 ms at the
  first token and +23.9 ms on the whole answer (one target), with the harness's own noise at 10–14 ms.
- **The hold-back still costs one token gap at the first token, and nothing on the whole answer**: with
  a fallback the first word arrives about 5 ms later (+7.3 against +2.4 ms at p50).
- **At 200 pairs the harness still can't judge the gateway.** Its own p95 noise was 39 to 44 ms, about
  the size of the target, so the gateway's share can't be separated. Quieter than the morning (80 ms),
  not quiet enough. The ceiling stays as measured: 100 pairs.

## Not measured

- Load with budgets, keys and telemetry on, and long answers (as in the morning record).
- A load generator on another machine, so the gateway's own knee shows before the harness's.
