# Contributing

Bug reports, questions and small fixes are welcome. For anything larger, open an issue first, so we can agree on
the approach before you write code.

## Set up

You need Node 24 (`.nvmrc`) and, for the budget and ledger tests, Docker.

```bash
npm ci
docker compose up -d       # Valkey on 127.0.0.1:6390, Postgres on 127.0.0.1:5442
npm run check              # type check, lint, tests
(cd web && npm ci && npm run check)   # the operator console
```

No API key is needed: the tests use a fake provider. Without Docker, the tests that need a store are skipped. If a
port is taken, point the tests elsewhere with `FAILOVERLM_TEST_DATABASE_URL` and `FAILOVERLM_TEST_VALKEY_URL`.
The console's browser tests are described in [`web/README.md`](web/README.md).

## Before a pull request

- `npm run check` passes, and so does the console's if you touched `web/`.
- A bug fix comes with a test that fails without it.
- A change to an MCP tool's definition updates `tools.lock.json` (`npm run tools:lock`), and a change to a released
  prompt is a new version, never an edit.
- A number in the documents links to a record in `docs/measurements/` that says how it was measured and where.
- A change to a design decision starts from its record in [`docs/decisions/`](docs/decisions/).
- No keys, `.env` files or real personal data, in tests and examples too.

What the project doesn't do yet is in [`docs/limitations.md`](docs/limitations.md); what has gone wrong, and why, is in
[`FAILURES.md`](FAILURES.md). Contributions are accepted under the [Apache 2.0 licence](LICENSE).

Found a security problem? Don't open an issue: see [`SECURITY.md`](SECURITY.md).
