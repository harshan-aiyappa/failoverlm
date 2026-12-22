# Test results for v1.0.0 (22 Dec 2026)

The test results R7 asks for: the whole check on the code being released, with the stores required, as CI
runs it.

## What was run

- **Code:** `main` at 66946fc (after PR #38), with `package.json` and `package-lock.json` at version 1.0.0
  (not committed yet at the time of the run; the version field is the only change). Nothing outside `docs/`
  and the Markdown files has changed since fc352b6, the code every NUMBERS row was measured on
  ([summary](2026-12-21-release-numbers.md)): `git diff fc352b6 66946fc` outside them is empty.
- **Machine:** Apple M4 (Darwin arm64), Node 24.14.1.
- **Stores:** Valkey 9.0.3 and Postgres 16.13 from the repo's `docker-compose.yml`, on loopback, under their
  own project name.
- **Command:** `FAILOVERLM_REQUIRE_STORES=1 npm run check`: the type check, lint, then every test. With the
  variable set, a test that needs Valkey or Postgres fails instead of skipping when a store is missing.

## Results

| Step | Result |
|---|---|
| Type check (`tsc --noEmit`) | Clean |
| Lint (`eslint .`) | Clean |
| Tests (`node --test`) | **653 of 653 pass** in 122 suites: 0 failed, 0 cancelled, 0 skipped, 0 to-do; 8.5 s |
| `npm audit` | 0 vulnerabilities |

The tests include the stores (the ledger in Postgres, budgets and holds in Valkey, the Lua scripts' spec)
and the burn-rate alert rules, run with promtool from Docker against synthetic traffic.

**CI on `main` at 66946fc** ([run](https://github.com/harshan-aiyappa/failoverlm/actions/runs/50829998788),
21 Dec, the stores required): 653 of 653 pass, 0 failed, 0 skipped, 0 to-do.

## What these don't show

Tests run against the fake provider and local stores. They show that the code does what its tests say;
the numbers it reaches are in [`NUMBERS.md`](../../NUMBERS.md), and what neither covers is in
[`docs/limitations.md`](../limitations.md).
