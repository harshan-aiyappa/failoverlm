# ADR 0010: Routing by task difficulty, two tiers chosen before the first token

- **Status:** Proposed, 2026-12-29 (slice D0). Decisions 1 to 9 were made on 29 Dec 2026 (Harshan, all as
  proposed); 10 and 11 come from what D0 measured and were approved the same day. Becomes Accepted when it is
  built, tested and measured (slices D1 to D3) and Harshan approves it.
- **Decides:** how one route name sends each request to a fast or a strong chain, judged from how hard the
  request looks, without giving the judgement any authority. The teaching note is
  [`docs/learn/10-routing-by-difficulty.md`](../learn/10-routing-by-difficulty.md); the full design is
  [`docs/design/v1.1-difficulty-and-mcp.md`](../design/v1.1-difficulty-and-mcp.md).

## Context

In v1.0.0 a caller names a route and always gets that chain (ADR 0002 to 0004 cover what happens on it).
Mixed traffic behind one entry point then pays one of two prices. Start the chain on a strong model and
easy requests pay for its thinking and its slower first token. Start it on a fast model and hard requests
come back wrong, with no error anywhere: the live check on 29 Dec 2026 had local mistral misread "LLM" in
all four answers while Gemini answered it correctly
([record](../measurements/2026-12-29-live-providers.md)).

Published routers report large savings (RouteLLM, Hybrid LLM), but a 2026 benchmark (LLMRouterBench) found
that many methods perform about the same and several don't reliably beat a simple baseline. So the design
starts cheap, measures against baselines, and treats "routing didn't pay" as a possible result.

## Decisions

| # | Decision | Why | Given up |
|---|---|---|---|
| 1 | **The scorer is kNN over embeddings of labelled examples, with a heuristic as its fallback.** The score is the similarity-weighted share of the k nearest examples that the fast tier got wrong. An embedder error, a timeout (150 ms) or a wrong dimension scores with the heuristic instead, counted as `heuristic_fallback`. | Learns from our own "did fast get it right" labels at no cost; the fallback means the scorer can never fail a request. | A trained classifier might score better with enough labels; a hosted router needs no labels. Neither is measured here. |
| 2 | **Two tiers, `fast` and `strong`, each an ordinary route.** A route has `targets` or `difficulty`, never both, and a tier is never itself tiered. | One threshold to defend and test. | Middle tiers. |
| 3 | **The eval set has exact answers only:** 60 labelled tickets, 100 GSM8K test problems and 40 synthetic helpdesk tasks, split into dev and held out ([`evals/difficulty.jsonl`](../../evals/difficulty.jsonl)). | No judge to calibrate; reproducible on one machine. | Open-ended answers, which a judge would be needed for. |
| 4 | **No purchase.** Hosted models are measured on a labelled sample only, within the free tiers. | The project's budget is 0 ([build plan](../learn/09-build-plan.md), 8 Dec 2026). | A full hosted per-tier table. |
| 5 | **The target, proposed:** held-out quality at least 95% of all-strong's with no more than 50% of requests on strong, and CPT(80%) no more than ⅔ of random's. | Names what "worth it" means before the numbers exist. Revisited with a dated note once the per-tier table is in. | — |
| 6 | **Callers can't pick the tier** unless their key allows it; then the request header `x-failoverlm-tier` chooses. | Authority stays in config and keys (ADR 0006). | Callers who know better have to name the tier's route instead, if their key has it. |
| 7 | **Budget pressure keeps skip-then-402.** A strong hold that doesn't fit is skipped like any other; nothing quietly answers with fast instead. | A silent downgrade is a silent quality loss. | Some requests get a 402 where a fast answer might have done. |
| 8 | **A prompt run's repair goes to the strong tier** when its first answer fails the output check. | The failed check is a real signal, not a guess (the cascade idea). | Repairs cost more. |
| 9 | **A key allowed the tiered route reaches its tiers only through it.** | The tiered name is the contract; the tiers are its implementation. | — |
| 10 | **A target may set how much a thinking model thinks:** `reasoning: "none" \| "low" \| "medium" \| "high"`, sent upstream as `reasoning_effort` on the OpenAI-compatible dialect; the caller can't change it. Reasoning chunks stay what they have been since checkpoint 2: thinking events, a sign of life for the timers, never sent to the caller. | D0 found that thinking counts inside `max_tokens`: Qwen3 8B through Ollama spent a 2,048-token cap on thinking and gave no answer, so a prompt's 150-token cap would fail every time. `reasoning_effort: "none"` turns thinking off through Ollama's OpenAI-compatible endpoint (`think: false` and a `/no_think` text are ignored there). Today the request schema is strict and no target setting sends it. | Per-request control (authority stays in config); Gemini's own thinking settings, until a route needs them (startup refuses `reasoning` on a Gemini target for now). |
| 11 | **Proposed in D0: the embedder.** A local embedder only (startup refuses a hosted one), loaded at startup and kept loaded, and a multilingual model measured before one is chosen. Until then, non-English text is scored by the heuristic. | Measured in D0: warm, embedding plus search is under 20 ms at p95, but the first call after Ollama unloads the model takes about 1 s, past the timeout. Both local English-first embedders placed a Hindi "charged twice" ticket nearer a Hindi password ticket (0.87) than the same complaint in English (0.37). | A model download for the multilingual embedder, decided in D2. |

## Consequences

- The tier is fixed per request. The chain walk, breakers and continuation run inside the tier, as before;
  falling from fast to strong is a config choice (a strong target last in the fast chain).
- The decision happens after redaction and before the first hold, so the scorer sees placeholders and the
  hold is sized from the chosen tier's targets.
- New response headers (`x-failoverlm-tier`, the chosen route), span attributes (`failoverlm.tier`,
  `.scorer`, `.difficulty`, `.scorer_ms`), a counter (`failoverlm.route_decisions`) and ledger columns
  (`tier`, `scorer`, `difficulty`).
- Startup refuses: a missing or nested tier; a `localOnly` route with a non-local tier; a non-local
  embedder; an unlocked index or one built with another embedder or fast model; an unpriced tier target
  while money is on.
- The index holds synthetic and public text only: embeddings can be inverted (Vec2Text).
- If kNN doesn't beat the heuristic outside the noise on the held-out items, the heuristic becomes the
  default scorer and this record says so.

## What D0 measured

The per-tier table (fast and strong on every item) is the next record in `docs/measurements/`, written
by `node scripts/measure-routing.ts`. This section is filled in from it.

## What D1 built (29 Dec 2026)

The tiered route, the heuristic scorer and the reasoning setting, with the choices the decisions above
left open:

- **Config.** `"difficulty": { "tiers": { "fast": "<route>", "strong": "<route>" }, "scorer": "heuristic",
  "threshold": 0.5, "override": false }` on a route with no `targets`. The tiers own `maxOutputTokens`,
  `deadlineMs`, `personalData` and `onRefusal`; setting one on the tiered route is refused, because it would
  be ignored. `localOnly` is allowed there as a promise both tiers keep. Startup also refuses tiers that
  disagree on `personalData` (the request is redacted before the tier is chosen), the same route twice, and
  `reasoning` on a Gemini target. `scorer` takes only `"heuristic"` until D2.
- **The scorer** (`src/routing/difficulty/heuristic.ts`): length, numbers, step words and asks for
  reasoning or code, weighted by reasoning rather than fitted; English words only, so Hindi and Kannada are
  scored on length and numbers. It reads the last user message, or a prompt run's variables (the template is
  the same every time), through a throwaway redactor so it sees placeholders. `score >= threshold` is strong;
  the exercise's `decideTier` takes over that line in D2.
- **Records.** Response headers `x-failoverlm-tier` and `x-failoverlm-route`; root-span attributes
  `failoverlm.tier`, `.tier_route`, `.scorer`, `.difficulty`, `.scorer_ms`; the counter
  `failoverlm.route_decisions` by route, tier and scorer; log fields `tieredRoute`, `tier`, `scorer`,
  `difficulty`. A ledger row's `route` is the tier's route, the chain the money was spent on; new columns
  `tiered_route`, `tier`, `scorer` and `difficulty` say how it got there.
- **Overrides** (decision 6): a key made with `npm run keys -- create … --choose-tier`, on a route with
  `"override": true`, may send `x-failoverlm-tier: fast | strong`. Otherwise: 400 `invalid_tier` or
  `route_not_tiered`, 403 `tier_override_off` or `tier_not_allowed`. Recorded with scorer `override`.
- **Prompt runs.** The repair keeps the first answer's tier (scorer `repair`) until D3 sends it to strong
  (decision 8). The run's response carries the tier headers of its last answer.
- **Reasoning** (decision 10): a target's `reasoning` is sent as `reasoning_effort`. Checked against Ollama
  only, in D0.
- **Not yet:** the console's config reader expects `targets` on every route, so a config with a tiered route
  can't be shown there until D3; no example config has one for that reason.
