# Latency the gateway adds, rerun on the release code, 2026-12-21

The same method as the release candidate's record ([2026-12-14-rc-latency.md](2026-12-14-rc-latency.md)),
run again on the code being released. Code at fc352b6, `main` after PR #36: a clean checkout, no tracked
file changed at the start or the end. Since the release candidate (d134c8d), 14 code files changed, through
PRs #27, #28, #32 and #34, the redaction among them.

`npm run measure:overhead`: the gateway runs as its own process (`scripts/gateway.ts`) in front of the
in-process fake provider, 50 ms to the first token, then 10 tokens 5 ms apart. Each pair is one request
straight to the fake and one through the gateway, in alternating order; "added" is the per-pair
difference. 200 pairs after 20 warm-up. The self-check runs the same load with the fake on both sides:
its "added" is the harness's own noise. Apple M4, Node 24.14.1, loopback. Budgets, tenant keys and
telemetry off. Each cell is the worse of two runs, cell by cell. The runs went first, 14:12 to 14:16 UTC,
with the machine otherwise idle (Valkey and Postgres up; the observability container stopped).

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

| Route | Pairs in flight | Requests a second through the gateway | Added, first token p50 / p95 | Added, whole answer p50 / p95 | Harness noise p95, first token / whole answer | Release candidate, 14 Dec (first token; whole answer) |
|---|---:|---:|---|---|---|---|
| One target | 1 | 5 | +2.3 / +4.1 ms | +1.1 / +5.6 ms | 1.9 / 4.2 ms | +2.4 / +3.9; +0.9 / +6.0 |
| With a fallback | 1 | 5 | **+7.7 / +9.9 ms** | +1.2 / +5.8 ms | 1.9 / 4.2 ms | +7.3 / +9.1; +0.9 / +5.9 |
| One target | 10 | 47 | +1.7 / +5.7 ms | +2.6 / +10.4 ms | — | +1.7 / +5.1; +2.3 / +7.5 |
| One target | 50 | 232–234 | +1.4 / +6.4 ms | +2.2 / +8.3 ms | — | +1.4 / +9.4; +2.6 / +13.3 |
| One target | 100 | 443–447 | +1.1 / +14.7 ms | +1.2 / +19.1 ms | 11.7 / 14.0 ms | +2.6 / +19.2; +4.5 / +23.9 |
| With a fallback | 100 | 443–449 | **+6.1 / +17.5 ms** | +0.5 / +15.8 ms | 11.7 / 14.0 ms | +6.2 / +17.8; +1.8 / +22.5 |
| One target | 200 | 566–758 | **not verified**: first token p95 +25.4 ms in one run and +128.1 ms in the other | — | **81.7 / 82.4 ms** | not judged (noise 39.1 / 43.7 ms) |

Raw reports, in run order: [2026-12-21-release-latency-raw.txt](2026-12-21-release-latency-raw.txt).

## What it shows

- **The numbers hold on the release code.** Every judged cell is within target (p50 ≤ 15 ms, p95 ≤ 40 ms)
  on both kinds of route, up to 100 pairs in flight and about 445 streamed requests a second. One at a
  time, the cells moved by 0.1 to 0.8 ms against the release candidate, within the harness's own noise
  (p95 1.9 / 4.2 ms). The worst cells are again at 100 pairs: +17.5 ms at the first token (with a fallback)
  and +19.1 ms on the whole answer (one target), with the harness's own noise at 12–14 ms.
- **The hold-back still costs one token gap at the first token, and nothing on the whole answer**: with
  a fallback the first word arrives about 5 ms later (+7.7 against +2.3 ms at p50).
- **At 200 pairs the harness can't judge the gateway, more clearly than before.** Its own p95 noise, with
  no gateway in the path, was 82 ms: twice the target. The second gateway run printed "OVER TARGET"
  (+128.1 ms at the first token, p95) and moved fewer requests (566 a second against 758), so the machine
  was saturated, not only the gateway; the gateway's share can't be separated. Not verified at 200, as on
  14 Dec. The ceiling stays as measured: 100 pairs.

## Not measured

- Load with budgets, keys and telemetry on, and long answers (as in the earlier records).
- A load generator on another machine, so the gateway's own knee shows before the harness's.
