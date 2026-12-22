# Console integration gaps (v1.1)

What the v1.0.0 gateway doesn't serve, so the console can't show it live. Each gap is shown on the
page that needs it (`web/lib/gaps.ts` is the source of this list) and stays until the gateway has the
endpoint. The console never fills a gap by reading the gateway's own tables or stores (ADR 0009).

The proposed shape of the `request-log`, `key-admin` and `budget-balance` endpoints, with what v1
stores and doesn't, is in [gateway-endpoints.md](gateway-endpoints.md) (a proposal: none of it is built).

With `FAILOVERLM_CONSOLE_FIXTURES=1`, the request log and the key list show labelled synthetic rows
(ids `fx_`, key prefixes `flm_live_fx`, names taken from the connected config) so the tables can be
built and tested. With it off, those pages explain the gap instead.

| Gap | The console needs | Today | Any endpoint for it must |
|---|---|---|---|
| `request-log` | `GET /v1/admin/attempts`: ledger rows, newest first, filtered by route, outcome, tenant and time, paged by cursor | Each attempt that got an answer is a row in the ledger (Postgres, `attempts`), and so is a first-token timeout; one that failed before its first token is only in the logs (`src/money/ledger.ts`). No HTTP endpoint reads the ledger | Take an operator credential, separate from tenant keys (a tenant key sees only its tenant); return no prompt or answer text (the ledger stores none, ADR 0006); cap pages at 200 rows and require a time window |
| `key-admin` | `GET/POST /v1/admin/keys`, `POST /v1/admin/keys/{id}/revoke` | `npm run keys -- create / list / revoke` (Postgres, `tenant_keys`; only the SHA-256 hash is stored) | Take an operator credential only; return a new key once, in the create response; list prefixes, never hashes; log every create and revoke with who did it |
| `budget-balance` | `GET /v1/admin/budgets?day=`: spent, held and left per tenant and feature for a UTC day | Counters in Valkey (held and settled micro-USD per day); `npm run money:rebuild` rebuilds them from the ledger | Be read-only (a cap stays a config change); scope a tenant key to its tenant |
| `breaker-state` | `GET /v1/admin/targets`: each target's breaker state per gateway instance | In each process (ADR 0002); Prometheus counts transitions, not the current state | Say which instance answered (one process's view isn't the fleet's); be read-only |
| `models-endpoint` | `GET /v1/models` (OpenAI-compatible): the routes a key may use, as model ids | Callers name a route as the model; routes come from the config file | List only the routes the calling key may use (as the 404 already does) |
| `console-login` | An operator identity for the console (OIDC, or an operator token the gateway checks) | None: the console listens on 127.0.0.1 only | Exist before the console is reachable from anywhere but loopback |
| `settings-write` | Nothing new, on purpose | Edit the JSON config and restart the gateway | Stay a reviewed change: the console shows the config, it doesn't change it (ADR 0006) |

Also not in metrics, on purpose: per-tenant spend (the counters carry no tenant label; per-tenant
money is the ledger's job). It arrives with `request-log` or `budget-balance`.
