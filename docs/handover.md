# Handover: FailoverLM v1.0.0

For whoever maintains FailoverLM after the v1.0.0 release: what was released, what was verified, what isn't
done, and what to look after first. Written 22 Dec 2026. Each line links to the record it comes from.

## The release

| What | Value |
|---|---|
| Version | 1.0.0 (`package.json`) |
| Tag | Annotated `v1.0.0` (tag object d1c4953) on `main` at 1720599 (172059942bd277a2f227c679eddb031774f721e4) |
| GitHub Release | [FailoverLM v1.0.0](https://github.com/harshan-aiyappa/failoverlm/releases/tag/v1.0.0), 22 Dec 2026, 07:20 UTC; no uploaded files, GitHub's source archives only |
| Visibility | Public since 22 Dec 2026, 07:44 UTC |
| CI on the tagged commit | Run 50997899368: 653 of 653 with the stores required |
| Evidence | [Release-day record](measurements/2026-12-22-release-day.md) · [release notes](../RELEASE_NOTES.md) · [checklist](../COMPLETION_CHECKLIST.md) |

## What v1 is, and isn't

An API-only gateway in Node.js and TypeScript: one OpenAI-style chat API in front of OpenRouter's free models,
Google's Gemini (its own adapter) and local Ollama models. It routes each request along a named chain, fails over
before the first token and in the middle of an answer, enforces timeouts and per-customer budgets, prices every
request, serves versioned prompts, and redacts personal data before a provider sees it. Grafana, Prometheus and
Tempo are for whoever runs it. How it fits together: [architecture](architecture.md).

Not in v1: routing by task difficulty, tools over MCP and an operator console. They are **v1.1**, built and
measured on a branch on 30 Dec 2026, not released yet ([release notes](../RELEASE_NOTES.md#v110-not-released-yet)).
The console runs next to the gateway rather than hosted, and none of the three changes the v1.0.x line.

## What was verified

| Check | Result | Record |
|---|---|---|
| Every NUMBERS row on the release code (fc352b6) | 26 of 26 met | [21 Dec](measurements/2026-12-21-release-numbers.md) |
| Fresh clone, real providers (R4) | Ollama, OpenRouter, a forced 401 failing over, Gemini: all answered through the gateway | [21 Dec](measurements/2026-12-21-fresh-clone.md) |
| The tagged code, again | 653 of 653, 0 skipped; typecheck, lint, `npm audit` (0) and the prompt lock check pass | [22 Dec](measurements/2026-12-22-release-day.md) |
| History scan on the final history (R3) | Clean, with every Actions log | [22 Dec](measurements/2026-12-22-release-day.md) |

To check it yourself: `docker compose up -d --wait valkey postgres`, then `FAILOVERLM_REQUIRE_STORES=1 npm run check`
(the promtool alert tests need Docker).

## Limits to keep in mind

- **No production traffic.** Every number comes from one machine on loopback; the reliability, money and
  security numbers are against the fake provider. Evidence level: Project.
- **Per-process state.** Breaker state and rate limits live in one process; Postgres row-level security isn't
  built; names and street addresses pass the redaction.
- **Free tiers only.** No paid provider has been called; Gemini answered on `gemini-flash-lite-latest`, not on
  `gemini-flash-latest`.
- **The history scan** looks for known names and shapes; it can't prove nothing sensitive was written in another form.

Every limit, with its source: [limitations](limitations.md).

## Left on the checklist

48 of 49. **R6, the ship post,** is Harshan's, and he parked it on 22 Dec 2026 for later. Release gate item 7
asked for it the same day as the tag and public; that part isn't met, and the checklist records it. When the
post is live, its link goes in the R6 row and the count becomes 49 of 49.

## After the release

1. **Repository settings** (each needs the owner's approval). All are off today:
   - secret scanning and push protection (free for public repos);
   - Dependabot alerts;
   - a branch rule on `main`: pull requests only, the `check` status required, no force push, no deletion.
2. **Fixes** go to `main` through a pull request with green CI, and ship as `v1.0.x` tags on approval. A change
   that moves a number needs a new measurement record. Released prompts never change (the lock only grows).
3. **Old branches:** every branch on GitHub is merged into `main`. Deleting them loses no commits; that's the
   owner's call.
4. **Study phase** (decided 14 Dec, not counted on the checklist): the explain-backs, and the Lesson and Stop
   questions.
