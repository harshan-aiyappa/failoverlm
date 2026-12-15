# ADR 0006: Authority from config and keys, personal data redacted, logs without content

- **Status:** Accepted, 2026-12-14 (Harshan): built, tested and measured. 0 of 30 adversarial cases
  change a decision, 0 of 34 planted forms reach a provider, 0 log lines with content. Names and
  street addresses still pass (known limit). Proposed 2026-12-09; amended at checkpoint 2 and with
  exercise 6.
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
| 3 | **The key is checked before the body is read, and its rate taken straight after;** lookups are cached 5 s (config `auth.cacheMs`), and a full cache drops its least recently used entry; an address that sends too many refused keys (`auth.failedKeysPerMinute`, 30) gets 429 `too_many_failed_keys` without a lookup; the key store down means 503 `key_store_unavailable`. (Amended 11 Dec 2026: the rate was taken after the body was read, nothing limited lookups of made-up keys, and a full cache was cleared whole, so junk keys could empty it.) | No body parsing for strangers or for a key over its rate; revocation takes effect on every instance within 5 s; failing open would let revoked keys in; made-up keys can't turn into a lookup flood. | Up to 5 s of a revoked key; one Postgres dependency on the request path when the cache is cold. Behind a load balancer every caller shares its address, so the refused-key limit needs the forwarded address, which v1 doesn't trust. |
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

## Checkpoint 2 (11 Dec 2026)

Decided after the walkthrough of S6 (Stop 14), and built:

1. **Refused keys are limited per client address,** and **a full key cache drops its least
   recently used entry** (decision 3, amended above). Stop 14: 10,000 made-up keys from one address
   now cost 30 lookups, not 10,000, and a key in use stays cached through a flood of junk.
2. **The key's rate is taken right after the key check,** before the body (decision 3). Every
   request counts against the rate, bad ones too.
3. **A 404 for an unknown route lists only the routes the key may use.** A key scoped to one route
   no longer learns the names of the others.
4. **Feature caps are accident limits, not a security boundary.** The key fixes the tenant; the
   caller still picks the feature (`x-failoverlm-feature`), so a feature cap stops a runaway
   feature, not a caller who wants to spend: they can name another feature. The tenant's cap is the
   boundary on money.
5. **A prompt run's checks see the model's text with its placeholders,** and the values are
   restored after (decision 5). The repair turn carries placeholders, never values.
6. **A gateway that other machines can reach needs keys:** a `server.host` other than loopback
   with auth off stops startup.
7. **Egress also refuses the metadata address in IPv6 dress:** IPv4-mapped and IPv4-compatible
   forms of link-local and `0.0.0.0` (which the URL parser rewrites as `[::ffff:a9fe:a9fe]`), and
   AWS's IPv6 metadata address `fd00:ec2::254` (decision 9).
8. **The `Bearer` scheme is accepted in any case** (RFC 9110 makes schemes case-insensitive).

Amended with exercise 6 (14 Dec 2026), measured in
[`docs/measurements/2026-12-14-security-exercise-6.md`](../measurements/2026-12-14-security-exercise-6.md):

9. **Redaction searches a folded view of the text** (NFKC, invisible format characters removed),
   mapped back to the characters typed, so full-width digits, zero-width spaces and the like no
   longer hide a value; dots and line breaks count only between the digit groups people write, and
   internationalised and spelled-out addresses (`priya dot sharma at example dot com`) are found
   (decision 5). 15 disguised forms: 15 → 0 through. Over-redaction of "look at google dot com" is
   accepted: restore gives the caller their text back.
10. **Every redaction pattern is bounded, so its cost is linear in the text:** the unbounded email
    pattern took 3.9 s on 80,000 letters with the event loop blocked; 200,000 characters now take
    23 ms in the worst shape tried, and a test fails above 500 ms.

Amended 15 Dec 2026 (approved by Harshan for v1), measured in
[`docs/measurements/2026-12-15-redaction-split-numbers.md`](../measurements/2026-12-15-redaction-split-numbers.md):

11. **A number keeps its groups across a line break, wide spaces or mixed separators, and is found with
    another number beside it** (decision 5, the same kinds and checksums). Before, a card wrapped once, or
    followed by its expiry date, went through. Over-redaction is kept down by context: no joining across a
    line that starts with a date or a time, none in a column of plain numbers or a table row. Two numbers
    that meet at a wrapped line can still be taken for one; restore gives the caller their text back.
    The worst shape tried now takes 29 ms.

(Until 14 Dec 2026 this record waited on the explain-back of exercise 6. That moved to the study phase, and the record was accepted.)
