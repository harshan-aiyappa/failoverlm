# FailoverLM's SLO

> **Exercise 7, given 14 Dec 2026** (`docs/learn/08-observability-and-evaluation.md`). The SLI is
> computed in the gateway (`sli()` in `src/telemetry.ts`, ADR 0007 decision 4); this document says
> what it promises, how much failure that allows, and when someone is woken up.
> `test/slo-doc.test.ts` checks every section is filled in and the six panels exist on the dashboard;
> `test/alerts.test.ts` checks the alerts fire.

## The SLI

**Good requests ÷ (good + bad requests),** counted once per request when it ends, from
`failoverlm_requests_total{sli}`.

- **Good:** the caller got its answer. A chat finished with a finish reason that isn't an error,
  inside the route's deadline, even if another model took over part way (`ok`); a prompt run's output
  passed its checks, first time or after the one repair (`ok`, `repaired`).
- **Bad:** the caller didn't get its answer, whoever's fault it was. Every target failed or was
  resting (`all_targets_failed`, `unavailable`), the deadline passed, the output failed its checks
  after the repair, the budget store was down past the allowance, the operator gave a key a tenant
  with no budget (`tenant_not_configured`). And, from 14 Dec, **a caller that left before any of its
  answer arrived (`abandoned`)**.
- **Excluded** (in neither count): refusals the caller caused (bad request, no key, a route its key
  can't use, its own rate or budget) and a caller that left after its answer had started
  (`client_closed`). They are the gateway doing its job, or the caller's own choice. From v1.1, MCP
  requests other than `tools/call` (discovery, listing) are excluded too (`mcp_housekeeping`): they ask
  about the service rather than use it. A `tools/call` counts like any request.

Why `abandoned` is bad: in Stop 15 (11 Dec) five callers waited 500 ms for a first token that took
3 s and left. Each was `client_closed`, excluded, so the success ratio and every burn-rate query came
back empty during what was, for those callers, an outage. A caller that gives up before seeing
anything is the commonest way an outage ends. The rule is "nothing had reached the caller" (the
response headers go out with the first answer text), not a time limit, because callers' patience
varies (500 ms in Stop 15) and any fixed limit would miss the impatient ones. The cost: a caller that
cancels on purpose before the first token counts against the gateway. For apps calling a gateway
that is rare, and it errs toward seeing an outage. One narrow gap the other way: when the first model
breaks inside its first word, the failover notice sends the headers before any text (272 of 2,400
mid-stream runs restarted unseen like this), so a caller that leaves while the backup starts counts
`client_closed`, excluded. Tested in `test/telemetry.test.ts`.

The other questions Stop 15 left, settled:
- **Slow is good, inside the deadline.** An answer after 2.5 s counts the same as one after 20 ms;
  the route's deadline is what makes time count (past it, `deadline_exceeded`, bad). Latency gets
  its own panels ("Time to first token, p95", "Gap between tokens, p99"), not a second SLI in v1.
- **Filtered after some text is good on a chat, bad on a prompt run.** The chat's caller got a
  terminal finish; the prompt run's caller asked for checked output and got a 502.
- **Nothing counted is not zero bad.** When no request ends at all, the ratio is empty and no
  burn-rate alert fires. Every caller leaving early is now counted (`abandoned`); the gateway
  itself down, or its metrics not reaching Prometheus, is not. That needs a separate alert on the
  scrape (`up`) or on traffic disappearing, which belongs to the deployment, not to v1's local stack:
  a known limit.

## The SLO, and why that number

**99.5% of requests good, over a rolling 30 days.** The error budget is the other 0.5%.

- **What FailoverLM can honestly promise.** v1 runs on free hosted models (rate limits of a few
  requests a minute, 429s on busy days) and local models on one machine. The fallback chain absorbs
  single-provider failures (0 of 2,700 failed when a provider died before its first token, 0 of 2,400
  mid-stream, NUMBERS.md), but a request is still bad when every target on its route is resting at
  once, and on free tiers that happens. 99.9% would page on every quota-heavy day; 99% would let an
  outage of several hours a month go by without a page.
- **Per request, not per minute.** A gateway's users feel failed requests, not failed minutes: at
  10,000 requests a month, 99.5% allows 50 bad ones; at a million, 5,000.
- **Above the providers, not instead of them.** A paid provider's own SLA (typically 99.9% a month)
  bounds one target; the chain is what lets the route do better than its weakest target.
- **Revisit** when routes move to paid targets: the same chain over two paid providers should hold
  99.9%.

## The error budget

**0.5% of good + bad requests in the last 30 days.** The "Good requests" panel over a 30-day range
shows how much is left.

How it's spent and what happens when it's gone:
- **Spending it is allowed.** A prompt version on a canary, a new model added to a route, or a
  deliberate failover drill all cost some budget; that's what it's for.
- **When it's gone,** risky changes stop until the 30-day ratio is back above 99.5%: no pin moves,
  no new targets, no new routes; only fixes that make requests good again.
- **Bad requests are investigated by outcome first** (the "Outcomes" panel): `abandoned` and
  `deadline_exceeded` point at slow providers, `all_targets_failed` at the chain being too short,
  `output_check_failed` at a prompt or a model, `tenant_not_configured` at the operator.

## Burn-rate alerts

Multi-window, multi-burn-rate alerts, as in the Google SRE workbook, in
`observability/alerts/failoverlm-slo.rules.yml`. A page means the budget is going fast enough that
someone has to act now; a ticket means it will run out this month if nothing changes. One bad
request never pages: absorbing errors is the gateway's job.

| Alert | Burn rate | Long window | Short window | Fires when | Severity |
|---|---|---|---|---|---|
| `FailoverLMErrorBudgetFastBurn` | 14.4× | 1 h | 5 min | over 7.2% bad in both, for 2 min: 2% of the month's budget in an hour | page |
| `FailoverLMErrorBudgetSlowBurn` | 6× | 6 h | 30 min | over 3% bad in both, for 15 min: 5% of the budget in 6 hours | page |
| `FailoverLMErrorBudgetTicket` | 1× | 3 d | 6 h | over 0.5% bad in both, for 1 h: on track to use all of it | ticket |

- **The long window** says the budget is really burning; **the short one** says it still is, so an
  alert clears soon after the problem ends instead of an hour later.
- **No traffic, no alert:** with no good or bad requests the ratio is empty, and nothing fires.
- **Tested** (`test/alerts.test.ts`, promtool 3.16 against synthetic traffic in
  `failoverlm-slo.test.yml`): a 10% outage pages within 10 minutes (fast) and by 30 (slow); Stop 15's
  callers who give up page once counted as `abandoned` and page nobody when counted the old way; a
  4% leak pages slow but not fast; 1% gives a ticket and no page; 0.2% fires nothing.
- **Not alerted in v1,** watched on panels instead: the fallback rate (the "Failovers" panel: users
  are fine, but cost and quality change) and spend velocity ("Spend rate by model").
- **Where they run:** any Prometheus that scrapes the gateway's metrics loads the rules file. The
  local stack (`grafana/otel-lgtm`) has no Alertmanager, so locally the rules are checked with
  promtool, not delivered.

## The first six panels

The provisioned dashboard (`observability/dashboards/failoverlm.json`) has more; these six answer the
questions in the order someone on call asks them.

### Good requests

Are we meeting the SLO? The SLI over the dashboard's range; over 30 days, how much budget is left.

### Requests by SLI class

Is it getting worse right now? Good, bad and excluded requests a minute: a rise in bad (or in
excluded with no rise in good) shows before the ratio over a long range moves.

### Outcomes

What kind of bad is it? Every outcome by kind and class: `abandoned`, `deadline_exceeded`,
`all_targets_failed` and `output_check_failed` each point somewhere different.

### Attempt failure rate

Which provider is hurting? Failed attempts per model. The chain can hide a dying provider from the
SLI for a long time; this panel doesn't.

### Time to first token, p95

Are providers slow rather than down? Slow first tokens come before deadlines and callers giving up,
and they say whether the first-token limit fits.

### Spend rate by model

Is a failover costing money? Spend per hour by model: a fallback to a dearer model, or a runaway
caller, shows here before the budget refuses anyone.
