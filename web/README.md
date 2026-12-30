# FailoverLM console (v1.1)

An operator console for one FailoverLM gateway: what's configured, how it's doing, and a safe place to
watch a failover happen. It reads only what the gateway publishes (its HTTP API, its Prometheus metrics
and its config file) and never its database or budget store. Why, and what that leaves out:
[ADR 0009](../docs/decisions/0009-console.md) and [the integration gaps](../docs/console/integration-gaps.md).

Status: built on `feature/v1.1-web` with the rest of v1.1, not released yet. A tiered route shows as its
fast and strong routes, and the playground says which tier answered. v1.0.0 stays API-only, and Grafana stays the
operations dashboard.

## Pages

| Page | Shows | From |
|---|---|---|
| Overview | Requests, the share that went well against the SLO, failovers, fallbacks, p95, spend; four charts; each route's chain | Prometheus, config |
| Providers | Each provider's address, dialect, timeouts, egress; failure rate and time to first token by model; attempts by result; breaker transitions | Config, Prometheus |
| Models | Every model a route can use, its position in each route, its price | Config |
| Routing and failover | Each route's chain and settings; failovers by route, reason and method | Config, Prometheus |
| Request log | Each attempt: outcome, model, tenant, tokens, cost (filter, search, page) | **Gap**: fixtures only, labelled |
| Usage and costs | Spend on the budget's basis, tokens in and out, by model and route | Prometheus, config |
| Budgets and limits | Daily caps per tenant and feature, refusals | Config, Prometheus |
| API keys | Builds `npm run keys` commands; the key list | **Gap**: fixtures only, labelled |
| Failover playground | Sends a message through the gateway and streams it; with the local test stack, breaks the next answer on purpose | Gateway |
| Settings | Theme, data sources and their health, environment, access | Console |

## Run it

```bash
cd web
npm ci

# The local test stack: the real gateway (:51301) in front of its fake provider (:51302), plus a
# control port (:51303) the playground uses to break answers. Nothing calls a real provider.
npm run stack
# with budgets and telemetry (start the stores and observability first; the defaults match
# docker-compose.yml's ports):
#   docker compose --profile observability up -d   (from the repo root)
#   npm run stack -- --with-stores --otlp http://127.0.0.1:4318

# In another terminal: the console on http://127.0.0.1:51300
FAILOVERLM_GATEWAY_URL=http://127.0.0.1:51301 \
FAILOVERLM_LOCAL_STACK_URL=http://127.0.0.1:51303 \
FAILOVERLM_PROMETHEUS_URL=http://127.0.0.1:9095 \
FAILOVERLM_CONFIG_PATH=.local-stack/gateway.json \
npm run dev
```

Against your own gateway, point the same variables at it. Any variable left unset makes the panels that
need it say "not connected" and how to connect, rather than show anything made up.

| Variable | For | Unset |
|---|---|---|
| `FAILOVERLM_GATEWAY_URL` | The gateway: health and the playground | `http://127.0.0.1:8080` |
| `FAILOVERLM_PROMETHEUS_URL` | Every chart and live number | Charts say "not connected" |
| `FAILOVERLM_CONFIG_PATH` | Routes, providers, prices, budgets (read-only) | Config panels say "not connected" |
| `FAILOVERLM_CONSOLE_FIXTURES` | `1`: labelled synthetic rows where the gateway has no endpoint | `0`: those pages explain the gap |
| `FAILOVERLM_LOCAL_STACK_URL` | Breaking answers on purpose (local test stack only) | No failure scripting |

Ports are in the dynamic range (49152–65535), which IANA never assigns to a service, so the console
and its test stack can't collide with a gateway, Postgres or Grafana on their usual ports. The console
listens on 127.0.0.1 only: it has no sign-in yet (gap `console-login`).

## Checks

```bash
npm run check       # typecheck, lint, unit and component tests
npm run test:e2e    # Playwright against the running stack (starts it if it isn't running),
                    # every page in light and dark checked with axe for WCAG 2.2 AA
npm run build       # production build
```

## Libraries, and why each

All open source (licence in brackets), chosen for the job they do here, one per job.

| Library | Version | Why it's here |
|---|---|---|
| Next.js (MIT) | 16.5 | App Router for the pages, and route handlers as the console's server: the browser never calls the gateway or Prometheus itself |
| React (MIT) | 19.3 | The UI. Strict mode on |
| TypeScript (Apache-2.0) | 6.0 | `strict` and `noUncheckedIndexedAccess`, as the gateway. 7.0 isn't supported by the Next tooling yet |
| Tailwind CSS (MIT) | 4.3 | The design tokens live in `app/globals.css` as CSS variables, light and dark |
| shadcn/ui on Radix (MIT) | radix-ui 1.9 | Accessible primitives (dialogs, menus, selects, sheets) copied into `components/ui`, so they're ours to change. `cn` (MIT) is its class-merge helper |
| TanStack Query (MIT) | 5.108 | Every fetch: caching, refetch on an interval, previous data kept while a filter changes, retries |
| TanStack Table (MIT) | 9.3 | Headless tables: client-side search, sort and paging for config tables; manual (server) paging for the request log |
| Apache ECharts (Apache-2.0) | 6.1 | Charts, tree-shaken to line and bar with the SVG renderer; ARIA descriptions on; colours from the tokens |
| Motion (MIT) | 15.0 | The playground's timeline and hand-over mark; follows the reduced-motion setting |
| Zustand (MIT) | 5.1 | Client UI state only: the command palette and the playground's runs in this tab. Never server data, never a key |
| React Hook Form + Zod (MIT) | 7.94, 4.6 | The key builder and the playground form; Zod also checks every API response and route input |
| nuqs (MIT) | 2.10 | Filters, page and time range in the URL, so a view can be shared or reloaded |
| cmdk (MIT) | 1.1 | The command palette (Ctrl/⌘ K) |
| Sonner (MIT) | 2.0 | Toasts |
| next-themes (MIT) | 0.4 | Light, dark or the system's, with no flash |
| Lucide (ISC) | 1.95 | Icons |
| IBM Plex Sans and Mono (OFL-1.1) | fontsource 5.3 | Self-hosted type; mono for ids, routes and commands |
| Vitest, Testing Library, MSW (MIT) | 5.1, 16.3, 3.0 | Unit and component tests; MSW stands in for Prometheus |
| Playwright (Apache-2.0), axe-core (MPL-2.0) | 1.66, 4.14 | End-to-end tests through the real gateway; accessibility checks |
| ESLint 10, typescript-eslint, react-hooks, the Next plugin (MIT) | | `eslint-config-next` still needs ESLint 9, which is end of life, so the same plugins are wired directly |

Not used, on purpose: no state library for server data besides TanStack Query, no second chart
library, no CSS-in-JS, no analytics or telemetry from the browser (`NEXT_TELEMETRY_DISABLED=1`).
