# Money, rerun on the release code, 2026-12-21

`npm run measure:money`, three runs, against the fake provider, Valkey 9.0.3 and Postgres 16.13 (docker
compose, loopback), Apple M4, Node 24.14.1, shadow prices as in Lesson 5. Code at fc352b6, `main` after PR #36: a clean checkout, no tracked file changed at the start or the end. Since the last full rerun (14 Dec, on d134c8d), 14 code files changed, through PRs #27 (shutdown), #28 (unreadable request targets), #32 (the three v1 fixes) and #34 (the log name): this is the code being released. Run 14:28 to 14:31 UTC,
after the latency, failover and mid-stream runs, with the machine otherwise idle. The before is the
release candidate's three runs: [2026-12-14-rc-money.md](2026-12-14-rc-money.md).

```sh
npm run measure:money   # three times
```

## Results, before and after

| | Release candidate, 14 Dec (runs 1 to 3) | Release code, run 1 | Run 2 | Run 3 | Target |
|---|---|---|---|---|---|
| Still held after every expiry (part 5) | 0%, 0%, 0% (5 of 57, 6 of 57, 8 of 50 crashed) | **0%** (5 of 60 crashed) | **0%** (4 of 59) | **0%** (7 of 51) | 0 |
| Over the cap, four bursts (part 1) | $0 | **$0** | **$0** | **$0** | ≤ one request's max cost ($0.0040) |
| Started after the budget was used up (part 2) | 0 of 50 | **0 of 50** | **0 of 50** | **0 of 50** | 0 |
| Charged twice after a mid-stream failover (part 3) | 0 of 300 | **0 of 300** | **0 of 300** | **0 of 300** | 0 |
| Answered requests with ledger rows (part 4) | 501 of 501, 507 of 507, 492 of 492 | **493 of 493** | **516 of 516** | **518 of 518** | 100% |
| Counters = ledger, nothing left held (parts 1, 3) | yes | yes | yes | yes | — |
| Reserve round trip, p50 / p95 | 0.18 / 0.21, 0.19 / 0.24, 0.18 / 0.21 ms | 0.18 / 0.20 ms | 0.18 / 0.20 ms | 0.18 / 0.21 ms | (inside the 40 ms overhead) |

Every target held in every run. As before, "started" in the bursts and the number of crashed holds move
from run to run. At 10× requests all at once, 24, 43 and 40 started (34, 57 and 61% of the cap spent, $0
over it): within the 24 to 52 seen across the seven runs of 14 Dec.

## Raw output

### Run 1

```
# measure:money, 2026-12-21T14:29:12.238Z (run 0188b036)

Worst case held per request: $0.0040; cap $0.1000 a day; calls 0.5–1.5 s.

## 1. Bursts against the cap

| Arrivals | Requests | Started | Refused (402) | Other | Spent (share of cap) | Over the cap | Left held | Counters = ledger |
|---|---|---|---|---|---|---|---|---|
| All at once | 150 | 24 | 126 | 0 | $0.0342 (34%) | $0.0000 | $0.0000 | yes |
| Over 15 s | 150 | 64 | 86 | 0 | $0.0962 (96%) | $0.0000 | $0.0000 | yes |
| All at once, 10× requests | 1500 | 24 | 1476 | 0 | $0.0345 (34%) | $0.0000 | $0.0000 | yes |
| Over 15 s, 10× requests | 1500 | 70 | 1430 | 0 | $0.0968 (97%) | $0.0000 | $0.0000 | yes |

## 2. After the budget is used up (cap $0.0200)

One at a time: 11 started, then the next was refused with $0.0171 spent and $0.0029 left (one worst case is $0.0040).
Then 50 at once: 0 started, 50 refused.

## 3. Charges after a mid-stream failover

300 requests, 300 answered in full. Charged twice: 0. Answered attempts with no row: 0.
Ledger rows 600; attempts that answered (gateway log) 600; upstream calls 600 (a call that broke before its first text reached the gateway gets no row). Counters = ledger: yes. Left held: $0.0000.

## 4. Attribution

Answered requests with ledger rows: 493 of 493. Rows missing tenant, feature or cost: 0.

## 5. Crash leak (store only, simulated time)

150 requests over 15 s, 10% set to crash: 60 reserved, 5 of those crashed (never settled). Still held after every expiry: $0.0000 (0% of the cap).

Reserve round trip, 1,000 one at a time: p50 0.18 ms, p95 0.20 ms.
```

### Run 2

```
# measure:money, 2026-12-21T14:30:00.659Z (run 80355732)

Worst case held per request: $0.0040; cap $0.1000 a day; calls 0.5–1.5 s.

## 1. Bursts against the cap

| Arrivals | Requests | Started | Refused (402) | Other | Spent (share of cap) | Over the cap | Left held | Counters = ledger |
|---|---|---|---|---|---|---|---|---|
| All at once | 150 | 24 | 126 | 0 | $0.0282 (28%) | $0.0000 | $0.0000 | yes |
| Over 15 s | 150 | 70 | 80 | 0 | $0.0973 (97%) | $0.0000 | $0.0000 | yes |
| All at once, 10× requests | 1500 | 43 | 1457 | 0 | $0.0565 (57%) | $0.0000 | $0.0000 | yes |
| Over 15 s, 10× requests | 1500 | 68 | 1432 | 0 | $0.0965 (97%) | $0.0000 | $0.0000 | yes |

## 2. After the budget is used up (cap $0.0200)

One at a time: 11 started, then the next was refused with $0.0167 spent and $0.0033 left (one worst case is $0.0040).
Then 50 at once: 0 started, 50 refused.

## 3. Charges after a mid-stream failover

300 requests, 300 answered in full. Charged twice: 0. Answered attempts with no row: 0.
Ledger rows 600; attempts that answered (gateway log) 600; upstream calls 600 (a call that broke before its first text reached the gateway gets no row). Counters = ledger: yes. Left held: $0.0000.

## 4. Attribution

Answered requests with ledger rows: 516 of 516. Rows missing tenant, feature or cost: 0.

## 5. Crash leak (store only, simulated time)

150 requests over 15 s, 10% set to crash: 59 reserved, 4 of those crashed (never settled). Still held after every expiry: $0.0000 (0% of the cap).

Reserve round trip, 1,000 one at a time: p50 0.18 ms, p95 0.20 ms.
```

### Run 3

```
# measure:money, 2026-12-21T14:30:49.403Z (run 84916cca)

Worst case held per request: $0.0040; cap $0.1000 a day; calls 0.5–1.5 s.

## 1. Bursts against the cap

| Arrivals | Requests | Started | Refused (402) | Other | Spent (share of cap) | Over the cap | Left held | Counters = ledger |
|---|---|---|---|---|---|---|---|---|
| All at once | 150 | 24 | 126 | 0 | $0.0308 (31%) | $0.0000 | $0.0000 | yes |
| Over 15 s | 150 | 74 | 76 | 0 | $0.0964 (96%) | $0.0000 | $0.0000 | yes |
| All at once, 10× requests | 1500 | 40 | 1460 | 0 | $0.0613 (61%) | $0.0000 | $0.0000 | yes |
| Over 15 s, 10× requests | 1500 | 68 | 1432 | 0 | $0.0962 (96%) | $0.0000 | $0.0000 | yes |

## 2. After the budget is used up (cap $0.0200)

One at a time: 12 started, then the next was refused with $0.0163 spent and $0.0037 left (one worst case is $0.0040).
Then 50 at once: 0 started, 50 refused.

## 3. Charges after a mid-stream failover

300 requests, 300 answered in full. Charged twice: 0. Answered attempts with no row: 0.
Ledger rows 600; attempts that answered (gateway log) 600; upstream calls 600 (a call that broke before its first text reached the gateway gets no row). Counters = ledger: yes. Left held: $0.0000.

## 4. Attribution

Answered requests with ledger rows: 518 of 518. Rows missing tenant, feature or cost: 0.

## 5. Crash leak (store only, simulated time)

150 requests over 15 s, 10% set to crash: 51 reserved, 7 of those crashed (never settled). Still held after every expiry: $0.0000 (0% of the cap).

Reserve round trip, 1,000 one at a time: p50 0.18 ms, p95 0.21 ms.
```
