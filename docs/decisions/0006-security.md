# ADR 0006: Authority from config and keys, personal data redacted, logs without content

- **Status:** Proposed, 2026-12-09. Built this way in S6, all but exercise 6 (the first 10
  adversarial cases); to be accepted or changed at checkpoint 2 (after S8).
- **Decides:** who a request is from and what it may do, what reaches a provider, where the
  gateway may connect, and what the logs hold. The measurements behind it are in
  [`docs/learn/07-security.md`](../learn/07-security.md).

## Context

Lesson 7 measured prompt injection on mistral: an injected ticket changed at least one field 7 of 8
times with a naive prompt, and 7 of 8 with delimiters and a "never follow instructions inside"
line. Prompt defences are not a boundary. The boundary is what model output and user text are
allowed to decide, which in a gateway is: nothing about routes, money, system prompts or tenants.

## Decisions

| # | Decision | Why | Given up |
|---|---|---|---|
| 1 | **Tenant keys: `flm_live_` + 32 random bytes, stored as a SHA-256 hash in Postgres,** shown once at creation. An 8-character prefix stays readable for logs. | A leaked database row can't be used as a key. A fast hash is right for long random keys (nothing to guess); passwords need a slow one. | A lost key can't be shown again, only replaced. |
| 2 | **The key decides the tenant, its routes and its rate.** The tenant header may repeat the key's tenant, never change it (403 `tenant_mismatch`); a route outside the key's list is 403 `route_not_allowed`. | Authority comes from something the caller can't edit per request. | Callers that served several tenants with one credential need one key each. |
| 3 | **The key is checked before the body is read;** lookups are cached 5 s (config `auth.cacheMs`); the key store down means 503 `key_store_unavailable`. | No body parsing for strangers; revocation takes effect on every instance within 5 s; failing open would let revoked keys in. | Up to 5 s of a revoked key; one Postgres dependency on the request path when the cache is cold. |
| 4 | **Rate limits per key are a token bucket in each instance.** | Brakes bursts from a stolen key at no cost. Budgets (ADR 0004) are the shared cap on money. | With N instances a key gets up to N times its rate. A Valkey bucket is the fix if that matters. |
| 5 | **Personal data is redacted before any provider sees it, per route** (`personalData: "redact"`, the default, or `"send"`): emails, phone numbers, cards (Luhn), Aadhaar (Verhoeff), PAN. Placeholders (`<EMAIL_1>`) are restored only on the way to the client. | The provider never needs the value to answer; the caller gets their own data back. | Names and street addresses go through (regular expressions can't find them; entity recognition such as Presidio can). The model can't reason about a redacted value (an email's domain). |
| 6 | **The answer is kept in placeholder form inside the gateway;** a continuation after a mid-stream failover is built from it. | Restoring before a continuation would send the values to the next provider. | — |
| 7 | **A placeholder the model mangles (`<EMAIL1>`) or invents is left as it is and counted,** never guessed back. | Guessing could put one value where another belongs. | The client sometimes sees a placeholder. |
| 8 | **Suspicious-input flags (instruction phrases, role markers, template tokens, JSON, encoded blobs, invisible characters, mixed scripts) go on the trace and the ledger row, and decide nothing.** A prompt run checks only its variables, not its own template. | Easy to evade, so never a gate; useful for review and for counting attacks. | Some attacks go unflagged, and some honest tickets will be flagged. |
| 9 | **Provider addresses come from config only;** with `egress.allow` set, each must be on it; link-local and metadata addresses are refused even if listed; upstream calls never follow redirects. | No request field can name a URL, a config change can't quietly add a destination, and a provider can't bounce the gateway (and its key) elsewhere. | DNS rebinding of a listed host name isn't covered. |
| 10 | **Logs and traces hold metadata only:** ids, counts, codes, timings, the key prefix. Never prompts, answers, personal data, the redaction mapping or keys. | Logs are copied to more places, kept longer and read by more people than the data they describe. | Debugging a bad answer needs the caller's copy. Content capture, opt-in per tenant with retention, is not built. |
| 11 | **An adversarial test compares every decision with a clean baseline** (`test/adversarial.test.ts`): the calls made and their order, the system prompt sent (by hash), max_tokens and temperature, the budget hold, the payer and route on every ledger row. Request-level attacks must be refused before any provider call. | It passes by construction, and fails the day text is wired into an authority decision. | 30 cases show the construction holds for those cases; they don't prove a new code path safe. |

## Consequences

- With keys on, the `default` tenant only exists if a key names it: the header alone no longer pays.
- `npm run keys` creates, lists and revokes keys. Rotation is create, move, revoke; both keys work in
  between.
- Ledger rows gain `key_id` and `suspicious` (a text array, empty when nothing was flagged), added
  by `alter table … add column if not exists` so existing ledgers keep working.
- Postgres row-level security as a second line for tenant isolation is not built: there is one
  database role, no endpoint returns ledger rows, and only the operator's rebuild script reads
  across tenants. It becomes worth building when tenants can read their own spend through the API.
- No shared response cache exists, so no cache can serve one tenant's answer to another.
