# ADR 0010: Routing by task difficulty, two tiers chosen before the first token

- **Status:** Proposed, 2026-12-29 (slice D0). Decisions 1 to 9 were made on 29 Dec 2026 (Harshan, all as
  proposed); 10 and 11 come from what D0 measured and were approved the same day. On 30 Dec 2026 Harshan
  closed v1.1 with the heuristic scorer: decisions 1 (kNN), 8 (the repair on strong) and 11 (the embedder)
  move to v1.2 (see "Scope for v1.1"). Becomes Accepted when the rest is built, tested and measured and
  Harshan approves it.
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

All on this machine (Apple M4, 16 GB, Ollama), temperature 0, through the gateway. Fast is local `mistral`
(512 output tokens; tickets keep the prompt's 150). Strong is local `qwen3:8b` with thinking on and 3,584
output tokens, thinking included. Records:
[per-tier table](../measurements/2026-12-29-routing-tiers.md),
[heuristic curve](../measurements/2026-12-29-heuristic-curve.md),
[Qwen3 with thinking off](../measurements/2026-12-29-qwen3-no-thinking.md).

**The per-tier table** (200 items, each answered once by each tier):

| | Fast | Strong |
|---|---|---|
| Right, all items | 111/200 (56%, 49–62%) | 184/200 (92%, 87–95%) |
| Right, held out | 49/90 (54%) | 84/90 (93%) |
| Tickets / GSM8K / helpdesk hard | 43/60 · 45/100 · 4/20 | 56/60 · 91/100 · 17/20 |
| Output tokens, mean | 126 | 877 |
| Time, p50 / p95 | 5.4 s / 15.5 s | 42.7 s / 196.2 s |

- **The gap is real and one-sided.** 73 items were right only on strong and none only on fast (exact McNemar
  p < 0.0001). An oracle reaches strong's 92% with 37% of requests on strong. So on these two models routing
  can only trade cost and time; it can't add right answers that strong alone would miss.
- **Strong costs about 7× the output tokens and 8× the time at p50.** Both models are local and free here,
  so the shadow cost (18,339 against 108,264 µUSD for the 200) only follows tokens.
- **Eight of strong's 16 misses were not wrong answers but no answer:** 502 `upstream_empty_answer` after
  196–253 s, all maths (six GSM8K, two hard helpdesk). At Qwen3's speed here that is about the whole 3,584-token
  cap, consistent with the thinking using it all before any answer, the failure decision 10 was made for. One
  more ended on `length` (g1106). They count as wrong in the table.
- **Mistral repeats itself.** Its second run on the 60 tickets (the fast column of the thinking-off record)
  gave the same answer on 60 of 60, so at temperature 0 the fast column is stable enough to score offline.

**The heuristic** (D1's scorer, weights set before the table existed), scored offline on the table:

| At threshold 0.5 | Right | On strong | PGR | APGR | CPT(80%) |
|---|---|---|---|---|---|
| Dev (110) | 81% (73–87%) | 42% | 71% | 66% | 50% |
| Held out (90) | 78% (68–85%) | 50% | 60% | 52% | 83% |

- **Decision 5's target is not met on held out:** 83% of all-strong's right answers, not 95%, and CPT(80%) 83%
  against the ⅔-of-random line at 53%. APGR 52% is about what random routing gets (50%).
- **It loses on tickets.** It sent none of the 60 to strong (English mean score 0.09, Hindi and Kannada 0.00):
  tickets are short (17 words on average) with few numbers or step words (0.5 and 0.6 on average; "refund" is
  one), so the highest ticket score is 0.486. Whatever makes a ticket hard for mistral, the heuristic doesn't
  see it. That leaves 13 right answers on the table (11 English, 2 Hindi or Kannada). It does well on maths:
  72 of 100 GSM8K to strong, 81 right against fast's 45; 19 of 20 hard helpdesk to strong, 16 right against 4.
- **A threshold picked on dev** (the lowest strong share reaching 95% of all-strong's there) is 0.36. On held
  out it sends 69% to strong for 82% right, 88% of all-strong's: closer on quality, over the 50% share.
- **What kNN has to beat in D2:** the heuristic's held-out curve, on the same table, outside the noise
  (McNemar on the items they route differently), with tickets as the place to look.

**Qwen3 with thinking off** (decision 10's check: `reasoning: "none"`, a 150-token cap, the 60 tickets):

- **It fits.** 60 of 60 answered inside the cap, 0 on `length`, 60 of 60 in format, mean 41 tokens,
  2.6 s at p50 and 3.2 s at p95.
- **It costs quality.** 46/60 (77%) against 56/60 with thinking on (comparing the two records ticket by ticket):
  11 right only with thinking, 1 only without (p = 0.0063). Against mistral's 43/60 it is not distinguishable (5 against 8, p = 0.58), though it got
  all 6 Hindi and Kannada tickets where mistral got 4.
- With thinking on, the same tickets took 325 output tokens on average, 16.2 s at p50 and 30.0 s at p95.

**Embedder latency** (warm 19.2 ms at p95, cold about 1 s) is in Lesson 10, "Measured: the latency budget",
and was the basis for decision 11.

**Decided on 30 Dec 2026 (Harshan):** the threshold stays 0.5, as built; thinking-off Qwen3 is not added as
a tier, since on tickets it buys little over mistral; decision 5's target stays as proposed, and v1.1 doesn't
meet it. The Consequences rule about the default scorer waits for kNN in v1.2.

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
- **The console (30 Dec 2026):** its config reader takes tiered routes, with the strong tier's cap, deadline and
  data rules, as the gateway enforces them. Routing and Overview show which route each tier sends to and how the
  tier is chosen; the playground says which tier answered. `config/failoverlm.tiers.example.json` is the example:
  `helpdesk` over local `mistral` and `qwen3:8b`.

## Scope for v1.1 (30 Dec 2026)

Harshan closed v1.1 with what is built and measured, so the release doesn't wait on the kNN slice:

- **Ships in v1.1:** decisions 2 to 7, 9 and 10. The heuristic is the only scorer, at threshold 0.5. The
  console reads tiered routes.
- **Moves to v1.2:** kNN over embeddings with the heuristic as its fallback (decision 1), the local
  multilingual embedder (decision 11), a prompt run's repair on the strong tier (decision 8), and the
  adversarial texts aimed at the scorer. Until then a repair keeps its first answer's tier (scorer `repair`).
- **What that means for a user:** the heuristic misses decision 5's target on the held-out items (83% of
  all-strong's quality with half the requests on strong, "What D0 measured"), and it sends no support ticket
  to strong. A tiered route is worth turning on for traffic that mixes short questions with multi-step
  arithmetic; for tickets alone, name the route you want.
