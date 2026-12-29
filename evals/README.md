# Test sets

Fixed, versioned sets that prompt versions and models are compared on (`npm run eval:prompts`).
Every ticket is synthetic: no real customer wrote any of them, and every name, address, number
and card in them is made up.

| File | Cases | Labels |
|---|---|---|
| `tickets.jsonl` | 60 support tickets: the 12 from `docs/learn/06` (`source: lesson-06`), 28 more (`source: s5`), and 20 held out (`source: checkpoint-2`); 6 of them in Hindi or Kannada | `category`, `priority`, `wants_refund` (for `ticket-triage`), `sentiment` (for `ticket-sentiment`) |
| `difficulty.jsonl` | 200 items for routing by task difficulty (v1.1): the 60 tickets by id (labels stay in `tickets.jsonl`), 100 GSM8K test problems, 40 synthetic helpdesk tasks (4 topics, 5 easy and 5 hard each). Built by `node scripts/difficulty-set.ts --gsm8k <test.jsonl>` | Exact answers: a number for each maths and helpdesk task; the tickets' triage labels |

Each ticket also says which part of the set it is in:

- `split: "dev"`: the 40 tickets the prompt versions were written against (each changelog says
  which tickets it answered). A gain on them is in-sample.
- `split: "held_out"`: t41–t60, written after every current prompt version. No version may be
  changed because of them. When a version is written against one, it moves to `dev` in the same
  reviewed change, and the report's held-out score stops including it.
- `personal_data`: the kinds of synthetic personal data in the ticket (t54–t60: email, card,
  phone, PAN, Aadhaar). The eval runs through the gateway, so these are redacted before the
  model sees them, and the report scores them apart: the redaction's effect on answers is
  measured, not assumed. The values pass the redactor's own checks (the card passes Luhn, the
  Aadhaar number Verhoeff), so they are caught as real ones would be.

## Labels

The labels follow the rules in `prompts/ticket-triage/v1.yaml`: priority is `high` when the customer
can't use the product at all or was charged the wrong amount, `medium` when something is broken
but the product still works, `low` for questions, requests and suggestions. A refund of a correct
charge (an unused month, a plan bought by mistake) is `low`.

`category`: `billing` is plans, prices, subscriptions, invoices, payments, charges and refunds,
including questions about them; `account` is access to an existing account (signing in,
passwords, users and roles, account details, deleting it); `bug` is part of the product not
working as it should; `feature_request` asks for something the product doesn't do yet.

`sentiment` is the tone of the customer's words, not how bad the problem is: `negative` when they
show frustration, anger or disappointment or make demands, `positive` when they thank or praise
(even alongside a calm problem report), `neutral` for matter-of-fact reports, questions and
requests, however serious.

**The labels are a judgement too** (Lesson 6). Where a ticket could fairly be labelled two ways,
the disagreement is a finding about the ticket or the rules, not only about the model. A label
change is a reviewed change to this file, never an edit to make a number look better.

**Label changes**

| Date | Ticket | From → to | Why |
|---|---|---|---|
| 11 Dec 2026 | t04 | `sentiment: negative` → `neutral` | A calm report that the whole team is locked out. By the rule above it reads `neutral`, as t31 (a calm lockout, in Hindi) is labelled. Raised as an open question on 9 Dec; decided at checkpoint 2. |
| 11 Dec 2026 | t06 | `sentiment: negative` → `neutral` | A calm outage report ("completely down… nothing loads"). The same rule. |

Results from before 11 Dec are scored on the old labels; compare a version across that date
only by rerunning it. On the 9 Dec results both sentiment versions said `negative` on both tickets,
so the change costs each version 2 tickets and moves neither against the other.

## What counts as a word

The `maxWords` rules count words, and three pieces of code count them: the eval's judge
(`scripts/evals/words.ts`), the output checks (exercise 5) and the join cleaner. The definition,
taken from the judge at checkpoint 2:

> A word is a run of characters between whitespace, as JavaScript's `\s` defines it (tabs, new
> lines and non-breaking spaces included; a zero-width space is not whitespace). Text with no
> such run has 0 words. So punctuation touching a word is part of it, a comma standing alone is
> a word of its own, a hyphen or apostrophe doesn't split a word, and text written without
> spaces (Chinese, Japanese, Thai) is one word per unbroken run.

`test/fixtures/words.ts` holds the strings and counts that pin this down; the judge's test and
exercise 5's test both read them. Changing the definition means changing that file and all three
counters together. The judge and the checks still share no code (the judge must not inherit the
checks' bugs); only the written definition and the test strings are shared.

## What a result can and can't say

60 cases is direction, not proof: one ticket is under 2% of a score, and the confidence intervals
in the results say how wide that leaves things. The report gives the dev and held-out scores
apart; a version that gains on `dev` but not on `held_out` has learned the test set.

About 250 tickets would bring a 95% interval to about ±5 points (it's ±12 at 40). That is the
next size for this set, written the same way: synthetic, labelled by the rules above, held out
until a version is changed because of them.

## Before a pin moves

A version is evaluated on every model its routes can serve it on before the config pins it, a
canary of it included: `npm run eval:prompts -- --route <route>` runs it on the route's Ollama
models and lists the others as not run here. A pin that moves without that has no number behind
it on some of the models callers will get.

## Not yet

Scoring live traffic (a sample of real runs, judged after the fact) is written down for v1.1 and
not built: v1 scores only this set.

## The difficulty set (v1.1)

`difficulty.jsonl` is what the fast and strong tiers are compared on (`docs/learn/10-routing-by-difficulty.md`,
`node scripts/measure-routing.ts`). Every item has an exact answer, so no judge is involved.

- **Tickets** keep their split, and count as right when category, priority and wants_refund all match.
- **GSM8K:** every 13th problem of the official test set, starting with the first (100 of 1,319), alternating
  dev and held out. The builder checks the file's SHA-256, so the same 100 come out every time. GSM8K is
  published under the MIT licence; its notice is in [`GSM8K-LICENSE`](GSM8K-LICENSE). It is probably in the
  models' training data, so a gain on it says less than a gain on the synthetic tasks.
- **Helpdesk tasks** (`scripts/evals/helpdesk-tasks.ts`): billing, plans, refunds and shipping, five easy (one
  lookup or one step) and five hard (several steps, usually with a rule that's easy to miss) in each. Each task
  states the policy it needs. Every answer is computed from an expression that follows the question, never
  typed. They alternate dev and held out within each topic and level, so each split has 10 easy and 10 hard.
  Every company, plan and price is made up.

