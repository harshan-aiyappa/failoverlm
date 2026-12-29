# 10 · Routing by task difficulty

v1.1, part 2. Lessons 3 and 4 cover what happens once a route is chosen. This note adds one decision
before that: which of two routes, a **fast tier** or a **strong tier**, a request should start on,
judged from how hard it looks. It was written before the code (slice D0). The 16 design decisions behind it
were closed on 29 Dec 2026 (all as proposed, [`DECISIONS.md`](../../DECISIONS.md)); the full design is
[`docs/design/v1.1-difficulty-and-mcp.md`](../design/v1.1-difficulty-and-mcp.md).

## The problem

A caller names a route and always gets that chain. A helpdesk app sends "What's your refund window?" and
"Three invoices total ₹4,180 but the plan says ₹3,990: which line is wrong?" to the same route.

- **Start the route on a strong model,** and the easy question pays for reasoning tokens and a slower first
  token.
- **Start it on a fast model,** and the hard one comes back confidently wrong, with no error anywhere.

The live check on 29 Dec showed the second case on a one-line question
([record](../measurements/2026-12-29-live-providers.md)): local mistral answered all four times it was
asked, and all four answers misread "LLM" as a networking term (three different ones). Gemini answered it
correctly. **A fallback keeps a request alive; it doesn't make the answer right.** Routing by difficulty is
about the second part.

## Two ways to choose: predict, or try and check

| | Predict, then route | Cascade: try fast, check, escalate |
|---|---|---|
| Decided | Before the first token | After the fast answer |
| Signal | A guess from the request text | A real check on the answer |
| A miss costs | A hard request answered by fast: silent quality loss | Strong waits behind fast: an escalated request takes twice as long |
| Fits | Streamed chat: nothing can be checked before the stream starts | Prompt runs: the output check already exists (Lesson 6) |

FailoverLM does both. Chat requests are **predicted**. Prompt runs keep their single repair, but the repair goes to
the strong tier (decision 8): the failed check is a real signal, and FrugalGPT's cascades are built on the same
idea.

## What the scorer can be

| Option | Cost | Signal | Catch |
|---|---|---|---|
| A. Heuristics: length, code, maths, "step by step" | ₹0, under 1 ms | Weakest | Easy to game; English-only (6 of our 60 tickets are Hindi or Kannada) |
| B. kNN over embeddings of labelled examples | One local embedding call | Learns from our own "did fast get it right" labels | Needs labels; embeddings can be inverted (below) |
| C. A small trained classifier | Cheap per request | Good with enough data | RouteLLM needed ~120K judge labels to beat random on GSM8K |
| D. An LLM judging difficulty first | A whole model call | Flexible | Steerable by the text it judges; a second thing to fail |
| E. Cascade | Strong only on failure | A real check | Only where the output can be checked |
| F. A hosted router | No fee at OpenRouter | Unknown on our tasks | The model is unknown until after the call, so nothing can be reserved; no `localOnly` |

**Why bother measuring:** LLMRouterBench (Jan 2026) found that many routing methods perform about the same under
one evaluation, and several, commercial ones included, don't reliably beat a simple baseline. So: start cheap,
compare against baselines, and accept "routing didn't pay here" as a valid result.

**Decision 1:** kNN (B), with the heuristic (A) as its fallback, so the scorer can never fail a request.

## kNN, step by step

1. **Offline, build the index.** Every labelled example is run once through the fast tier. Each entry stores
   `{ id, vector, fastOk }`, where `fastOk` says whether fast gave the exact right answer.
2. **At request time, embed** the redacted request text with a local embedding model. Vectors are unit length,
   so cosine similarity is a dot product.
3. **Take the k nearest entries** and score the request as the similarity-weighted share that fast got wrong:
   `score = Σ sim × (fastOk ? 0 : 1) / Σ sim`, in [0, 1].
4. **Decide:** `score ≥ threshold` → strong. The threshold starts at 0.5; the sweep (below) sets it.

**Worked example, k = 3:** the neighbours have similarities 0.82 (fast wrong), 0.75 (fast right) and 0.70 (fast
wrong). Score = (0.82 + 0.70) / (0.82 + 0.75 + 0.70) = 1.52 / 2.27 = **0.67**: strong.

**The index is locked,** like `prompts.lock.json`. It records the embedding model, its dimension, the fast model
the labels came from, and a hash. Startup refuses a mismatch. A wrong dimension would fail loudly. A different
model with the same dimension would quietly return nonsense, so the model has to be checked by name. When the fast
model changes, its labels are stale and the index is rebuilt.

**Fallback:** an embedder error, a timeout (150 ms) or a wrong dimension → the heuristic scores instead, and the
decision is counted as `heuristic_fallback`. A request never fails because of the scorer.

## Measured: what embeddings group by

My Mac, 29 Dec 2026, Ollama's `nomic-embed-text` (768 dimensions) and `mxbai-embed-large` (1024). Cosine
similarity, four short requests each, so this shows the effect, not a rate.

**Topic or difficulty?** Two topics, an easy and a hard request in each:

| Pair | nomic | mxbai |
|---|---|---|
| billing easy ~ billing hard | **0.602** | **0.646** |
| shipping easy ~ shipping hard | 0.531 | 0.552 |
| billing hard ~ shipping hard | 0.523 | 0.589 |
| billing easy ~ shipping easy | 0.441 | 0.452 |

**Meaning or script?** Tickets t01 (English, charged twice), t52 (Hindi, charged twice), t31 (Hindi, password
reset) and t33 (Kannada, charged twice) from `evals/tickets.jsonl`:

| Pair | nomic | mxbai |
|---|---|---|
| t52 Hindi charged twice ~ t31 Hindi password | **0.866** | **0.901** |
| t52 Hindi charged twice ~ t33 Kannada charged twice | 0.693 | 0.718 |
| t01 English charged twice ~ t52 Hindi charged twice | 0.370 | 0.445 |

- **Topic comes first.** The nearest neighbour of a hard billing question is the easy billing question. kNN only
  works if every topic has labelled easy *and* hard examples, so the neighbours differ on difficulty and the
  labels decide. Fill the billing part of the index with hard examples only and kNN becomes a topic classifier.
- **These two embedders sort Hindi and Kannada by script, not meaning.** A Hindi "charged twice" sits closer to a
  Hindi password question than to the same complaint in English. With either model, a Hindi request's neighbours
  are the Hindi examples, whatever it asks. Slice D2 measures a multilingual embedder before choosing one. Until
  labelled examples exist in those languages, non-English text is scored by the heuristic. The six Hindi and
  Kannada tickets get their own row in every result.

## Measured: the latency budget

Same machine (Apple M4, Node 24.14.1, Ollama 0.40.22). 50 warm calls per embedding model, one short request
each. Search is brute force over random unit vectors, k = 7.

| What | p50 | p95 |
|---|---|---|
| `nomic-embed-text`, warm | 15.3 ms | 19.2 ms |
| `mxbai-embed-large`, warm | 20.9 ms | 25.1 ms |
| First call after the model loads | 0.95 s (nomic) | 6.0 s (mxbai) |
| Search, 1,000 entries × 768 | 0.54 ms | 0.76 ms |
| Search, 10,000 entries × 768 | 5.11 ms | 5.30 ms |

- **Warm, embedding plus search stays under 20 ms at p95,** inside the proposed 40 ms. Brute force is fine up to
  about 10,000 entries. An index bigger than that is a labelling problem long before it's a search problem, so no
  vector database is needed (HNSW and the like only pay off far past this size).
- **Cold is the real risk.** Ollama unloads an idle model after 5 minutes by default. The first request after a
  quiet spell then waits about a second, well past the 150 ms timeout, and goes to the heuristic. The fix is to
  keep the embedder loaded and warm it at startup. The `heuristic_fallback` rate shows when that isn't working.
- **Every request on a tiered route pays for the embedding,** easy ones included. That's the price of routing, and
  it has to be smaller than what routing saves.

## Measuring whether it pays

**The eval set** (decision 3) has about 200 items, all with exact answers, so no judge needs calibrating:

- the 60 labelled tickets;
- 100 GSM8K test problems (MIT licence);
- 40 new synthetic multi-step helpdesk tasks, such as invoice arithmetic and policy lookups.

It has dev and held-out splits. GSM8K is likely in the models' training data, so the synthetic held-out tasks
carry the weight.

**A per-tier table:** every item goes once through each tier, through the gateway, recording right or wrong,
tokens, shadow cost and latency. Any scorer can then be scored offline without calling a model again (the
RouterBench idea).

**Baselines:**
- all-fast;
- all-strong;
- random, at each strong share;
- oracle: strong only where fast is wrong. Nothing can do better.

**Two numbers from RouteLLM:**
- **PGR** (performance gap recovered) = (router − fast) / (strong − fast).
- **CPT(x%)** = the smallest strong share that reaches PGR x%.

Worked example: fast gets 60% right and strong 90%. A router reaching 84% with 40% of requests on strong has
PGR = 24 / 30 = 80%, so CPT(80%) = 40%. A random router at the same 40% scores 60 + 0.4 × 30 = 72% (PGR 40%) and
needs 80% strong to reach PGR 80%.

**The target** (decision 5, *proposed*): held-out quality at least 95% of all-strong's with at most 50% of requests
on strong, and CPT(80%) no more than ⅔ of random's.

**The noise:** 100 held-out items at about 85% right give a 95% interval of about ±7 points. So:
- scorers are compared on the same items, counting only the items where they disagree (McNemar, Lesson 8);
- intervals are Wilson's;
- if kNN doesn't beat the heuristic outside the noise, that's the finding, and the heuristic becomes the default.

## How it fits the gateway

```json
"helpdesk": {
  "difficulty": {
    "tiers": { "fast": "helpdesk-fast", "strong": "helpdesk-strong" },
    "scorer": "knn",
    "threshold": 0.5,
    "knn": { "index": "routing/helpdesk.v1.jsonl", "k": 7,
             "embedder": { "provider": "ollama", "model": "nomic-embed-text" }, "timeoutMs": 150 },
    "escalateRepair": true,
    "override": false
  }
}
```

- **Shape:** a route has `targets` or `difficulty`, never both. Each tier is an ordinary route, never another
  tiered one. Two tiers only (decision 2), so there's one threshold to defend.
- **When:** after redaction, before the first hold. The scorer sees placeholders, and the hold is sized from the
  chosen tier's targets.
- **Failover stays inside the tier.** The tier is fixed for the request; the chain walk, breakers and continuation
  run on that tier's chain as before. Falling from fast to strong is a config choice: put a strong target last in
  the fast chain.
- **Money:** strong holds are larger, so a low budget refuses them first. The gateway keeps skip-then-402 and
  **never quietly answers with fast instead** (decision 7). A silent downgrade is a silent quality loss; a caller
  who wants fast can name the fast route.
- **Authority** (decisions 6 and 9): the scorer returns a number, and config maps it to a route.
  - A key allowed `helpdesk` reaches its tiers only through `helpdesk`.
  - The request header `x-failoverlm-tier` works only for keys allowed to override.
- **Startup refuses:**
  - a missing or nested tier;
  - a `localOnly` route with a non-local tier;
  - a non-local embedder;
  - an unlocked index, or one built with another embedder or fast model;
  - a tier target with no price while money is on.
- **What it reports:**
  - response headers `x-failoverlm-tier` and the chosen route, since the decision comes before the stream;
  - span attributes `failoverlm.tier`, `.scorer` (`knn@<index hash>`, `heuristic`, `heuristic_fallback`,
    `override`), `.difficulty` and `.scorer_ms`;
  - a counter `failoverlm.route_decisions` by route, tier and scorer;
  - ledger columns `tier`, `scorer` and `difficulty`.

## Failure modes

| Failure | What you see | Defence |
|---|---|---|
| Hard request sent to fast | Wrong answers, no errors | Threshold set under a measured quality floor; repair escalates; strong share watched |
| Easy request sent to strong | Higher cost and slower first token | Capped by the budget; shows as strong share |
| Embedder down, slow or cold | `heuristic_fallback` rises | Heuristic answers; keep-alive and startup warm-up; alert on the rate |
| Stale labels (fast model changed) | Quality drifts after an upgrade | Index locked to the fast model; rebuild on change |
| Index from another embedder | Nonsense scores, no errors | Lock checks the model by name, not only the dimension |
| Topic-only index | Whole topics always go strong (or fast) | Easy and hard examples per topic; per-topic rows in the results |
| Non-English text | Scored by script, not meaning | Heuristic until labelled; multilingual embedder measured in D2 |
| Text written to look hard | More strong calls | Paid from the caller's own budget; can't leave the key's routes |

## Security and privacy

- **Determinism owns authority.** The score picks between two routes the key may already use. It can't name a
  third route, change the tenant or skip a hold, whatever the request text says.
- **Embeddings can be inverted.** Vec2Text recovered 92% of 32-token inputs exactly from their embeddings.
  - The index holds synthetic and public text only, never live traffic.
  - The embedder must be local; startup refuses a hosted one.
  - The scorer only ever sees redacted text.

## When not to use it

- One task type: a route per task already does the job.
- Tiers that cost and perform about the same.
- Calls where a wrong answer costs more than the strong model: name the strong route.
- No way to label answers as right or wrong: no labels, no kNN, and no way to know if routing works.

## Questions I should be able to answer

1. Why predict for streamed chat but escalate for prompt runs? What would a cascade cost on chat?
2. Fast gets 60% right, strong 90%. A router reaches 84% with 40% strong. What are its PGR and CPT(80%)? What
   does random score at 40%?
3. The embedder is down for ten minutes. What happens to requests, to the strong share, and which number shows it?
4. The nearest neighbour of a hard billing question is the easy one. Why, and how must the index be built so kNN
   still works?
5. A key allowed only `helpdesk` sends `x-failoverlm-tier: strong`. What happens, and why?
6. The budget is nearly spent and the scorer says strong. Why not quietly answer with fast?
7. Why can't the index hold real customer tickets, even on a local machine?

## Exercise (mine to write)

`knnScore(query, index, k)` and `decideTier(score, threshold)`, in `src/routing/difficulty/knn.ts` during slice D2,
about 40 lines plus tests:

- cosine similarity against entries `{ id, vector, fastOk }`; the k nearest; score = similarity-weighted share
  where fast was wrong, in [0, 1];
- ties broken by `id`; k larger than the index uses the whole index; zero vectors handled;
- an empty index or a dimension mismatch throws, so the caller falls back to the heuristic;
- `decideTier` returns `strong` at or above the threshold.

It sits on the request path, and its scores produce the threshold curve.

## Sources

- RouteLLM (PGR, CPT, the random baseline): https://arxiv.org/abs/2406.18665
- Hybrid LLM, ICLR 2024: https://arxiv.org/abs/2404.14618
- FrugalGPT (cascades): https://arxiv.org/abs/2305.05176
- RouterBench (pre-generated answers): https://arxiv.org/abs/2403.12031
- LLMRouterBench, Jan 2026: https://arxiv.org/abs/2601.07206
- Vec2Text, EMNLP 2023: https://arxiv.org/abs/2310.06816
- GSM8K: https://huggingface.co/datasets/openai/gsm8k
