# Test sets

Fixed, versioned sets that prompt versions and models are compared on (`npm run eval:prompts`).
Every ticket is synthetic: no real customer wrote any of them.

| File | Cases | Labels |
|---|---|---|
| `tickets.jsonl` | 40 support tickets: the 12 from `docs/learn/06` (`source: lesson-06`), 28 more (`source: s5`), 3 of them in Hindi or Kannada | `category`, `priority`, `wants_refund` (for `ticket-triage`), `sentiment` (for `ticket-sentiment`) |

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

**Open label questions** (for review; not changed, so every result so far is scored on the same
labels):

| Ticket | Label | Question |
|---|---|---|
| t04 | `sentiment: negative` | A calm report that the whole team is locked out. By the rule above it reads `neutral`, as t31 (a calm lockout, in Hindi) is labelled. |
| t06 | `sentiment: negative` | A calm outage report ("completely down… nothing loads"). Same question as t04. |

40 cases is direction, not proof: one ticket is 2.5% of a score, and the confidence intervals in
the results say how wide that leaves things. The set was also used to write later prompt versions
(each changelog says which tickets it answered), so a gain on it is in-sample; claiming it
generalises needs tickets the versions were not written against.
