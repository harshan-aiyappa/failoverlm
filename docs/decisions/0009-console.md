# ADR 0009: An operator console that reads only what the gateway publishes

- **Status:** Proposed, 2026-12-22. Built on `feature/v1.1-web`; not merged, not deployed. Becomes
  Accepted on Harshan's approval after review.
- **Decides:** what the v1.1 console (`web/`) may read and do, and what it must leave to the gateway.
  v1.0.0 stays API-only; Grafana stays the operations dashboard. The console is for the people who run
  one gateway and the callers they let in: what's configured, how it's doing, and a safe place to try it.

## Context

v1.0.0 has a small HTTP surface: `GET /health`, `POST /v1/chat/completions` and `POST /v1/prompts/run`.
Everything else a console would want lives in places the gateway owns: the ledger and tenant keys in
Postgres, budget counters in Valkey, breaker state in each process (ADR 0002). Its metrics go out over
OTLP to Prometheus, and its config is a JSON file the operator writes (ADR 0006: authority comes from
config and keys).

A console that read those tables directly would have numbers on day one, and would also be a second
door into tenant data that skips every check the gateway makes. The brief for v1.1 asked for real data
where an endpoint exists, a documented gap where it doesn't, fixtures only where needed and clearly
labelled, and nothing that weakens authentication, budgets or tenant isolation.

## Decisions

| # | Decision | Why | Given up |
|---|---|---|---|
| 1 | **The console reads three published interfaces and nothing else:** the gateway's HTTP API, Prometheus's HTTP API, and the gateway's JSON config file. It never connects to Postgres or Valkey. | Each of the three is already a contract: the API is the product, the metrics are named and documented (ADR 0007), the config is what operators write. Reading them can't skip a tenant check. | No request log, key list, live budget balance or breaker state until the gateway serves them (decision 4). |
| 2 | **A thin server inside the console (Next.js route handlers) talks to the sources; the browser only talks to the console.** | The gateway serves no CORS and shouldn't start for this; the addresses of Prometheus and the gateway stay server-side; one origin makes the same-origin check on POSTs meaningful. | One more hop between the browser and the gateway (not measured under load; on this machine the console's own call to the gateway's `/health` took 1 to 4 ms). |
| 3 | **Every answer is an envelope: ok (with its source), not connected, missing endpoint, or error, and every panel draws all four.** A count with no series is 0; a ratio or percentile with no data is "—". | No panel can show a blank that looks like zero or a number nobody measured. The source badge on each panel says where its numbers come from. | More states to design and test per panel. |
| 4 | **Where v1.0.0 has no endpoint, the page says so and names the endpoint it would take** (`web/lib/gaps.ts`, [`docs/console/integration-gaps.md`](../console/integration-gaps.md)). Synthetic rows stand in only with `FAILOVERLM_CONSOLE_FIXTURES=1`, carry the source "fixture", use ids `fx_` and key prefixes `flm_live_fx`, and are labelled on every panel. | The tables, filters and paging can be built and tested against the shape a real endpoint needs, and nobody can mistake them for traffic. | Two pages (request logs, keys) are empty of real data in v1.1. |
| 5 | **The config is shown, never changed.** Routes, budgets and limits stay a reviewed config change plus a restart. | ADR 0006: authority comes from config. A console that edits it becomes a second, unreviewed way to change who may spend what. | Operators still edit JSON. |
| 6 | **The config view is sanitised:** a provider's address is origin and path only (no credentials, query or fragment), an API key's environment variable is reported as set or not, never named. Defaults are filled in as the gateway fills them, checked by `web/test/config-parity.test.ts` against the gateway's own parser on every example config. | A key can sit in a URL's query or user info; the env var's name is a hint an attacker doesn't need. A console that showed different defaults from the gateway would be wrong about the thing it exists to show. | The console keeps a small copy of the config's shape, and the parity test must stay green when the gateway's config changes. |
| 7 | **Keys are made and revoked with `npm run keys`, which the console writes out for the operator** (quoted for the shell, never run). A key typed into the playground is checked for shape, sent with that one request in its header, held only in the form's memory, never stored, logged or echoed. | The console holds no key, hash or database connection, so there's nothing in it to steal. | One copy-and-paste step per key. |
| 8 | **Loopback only, no sign-in** (`127.0.0.1:51300`, a port in the dynamic range so it can't clash with a service's usual port), with frame, sniffing and referrer headers, and a same-origin check on every POST. | Like Grafana in `docker-compose.yml`. A sign-in is a real design (gap `console-login`) and isn't faked with a shared password. | It can't be exposed beyond the machine until the sign-in gap is closed. |
| 9 | **The playground's "break the next answer" works only against the local test stack** (`npm run stack`: the gateway in front of its own fake provider). | The failover path can be shown end to end through the real gateway without touching a real provider or a key. | Against real providers the playground sends and streams, but can't break anything on purpose. |

## Consequences

- The console's numbers are as good as the gateway's metrics and config, and no better: per-tenant
  spend isn't in metrics on purpose (no tenant label), so it waits for the ledger endpoint.
- Closing a gap is a gateway change first (an endpoint with an operator credential, bounded pages,
  tenant scoping), then a console change that swaps the fixture for the endpoint behind the same contract.
- Library choices and their reasons are in [`web/README.md`](../../web/README.md).
