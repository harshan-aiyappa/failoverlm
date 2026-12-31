/**
 * What the v1.0.0 gateway doesn't offer yet, so the console can't show it live.
 *
 * Each entry is shown where it's needed (GapNotice) and listed in docs/console/integration-gaps.md.
 * The console never fills a gap by reading the gateway's own tables or stores directly: those are
 * internal, and reading them would skip the tenant boundary the gateway enforces (ADR 0009).
 */
import type { GapId } from "./contracts";

export interface Gap {
  id: GapId;
  /** "missing": the gateway could offer it and doesn't yet. "by-design": left out on purpose. */
  kind: "missing" | "by-design";
  title: string;
  /** What the console needs from the gateway. */
  needs: string;
  /** Where the data lives today. */
  today: string;
  /** What any endpoint for it must keep true. */
  guardrails: string[];
}

export const GAPS: Record<GapId, Gap> = {
  "request-log": {
    id: "request-log",
    kind: "missing",
    title: "Request log",
    needs: "GET /v1/admin/attempts: ledger rows, newest first, filtered by route, outcome, tenant and time, paged by cursor.",
    today: "Each attempt that got an answer is a row in the ledger (Postgres, table attempts), and so is a first-token timeout; an attempt that failed before its first token is only in the logs. No HTTP endpoint reads the ledger.",
    guardrails: [
      "An operator credential, separate from tenant keys; a tenant key sees only its own tenant's rows.",
      "Rows carry no prompt or answer text: the ledger never stores content (ADR 0006).",
      "Bounded pages (at most 200 rows) and a time window, so one call can't scan the table.",
    ],
  },
  "key-admin": {
    id: "key-admin",
    kind: "missing",
    title: "API key management",
    needs: "GET/POST /v1/admin/keys and POST /v1/admin/keys/{id}/revoke.",
    today: "Keys are made, listed and revoked with npm run keys (Postgres, table tenant_keys). Only the SHA-256 hash is stored.",
    guardrails: [
      "Operator credential only; never a tenant key.",
      "A new key is returned once, in the create response, and never again.",
      "Listing returns the prefix, never the hash.",
      "Every create and revoke is logged with who did it.",
    ],
  },
  "budget-balance": {
    id: "budget-balance",
    kind: "missing",
    title: "Live budget balance",
    needs: "GET /v1/admin/budgets?day=: spent, held and left per tenant and feature for a day.",
    today: "Counters live in Valkey (held and settled micro-USD per day); the ledger can rebuild them (npm run money:rebuild).",
    guardrails: [
      "Read-only: changing a cap stays a config change, reviewed like code.",
      "A tenant key sees only its own tenant.",
    ],
  },
  "breaker-state": {
    id: "breaker-state",
    kind: "missing",
    title: "Circuit breaker state",
    needs: "GET /v1/admin/targets: each target's breaker state (closed, open, half-open) per gateway instance.",
    today: "State is in each gateway process (ADR 0002). Prometheus counts the transitions, not the current state.",
    guardrails: ["Per instance: one process's view isn't the fleet's.", "Read-only."],
  },
  "models-endpoint": {
    id: "models-endpoint",
    kind: "missing",
    title: "Models list",
    needs: "GET /v1/models (OpenAI-compatible): the routes a key may use, as model ids.",
    today: "Callers name a route as the model. The routes come from the config file.",
    guardrails: ["A key limited to some routes lists only those (as the 404 already does)."],
  },
  "console-login": {
    id: "console-login",
    kind: "missing",
    title: "Console sign-in",
    needs: "An operator identity for the console (e.g. OIDC, or an operator token checked by the gateway).",
    today: "None. The console listens on 127.0.0.1 only, like Grafana in docker-compose.yml.",
    guardrails: ["Until it exists, never expose the console beyond loopback."],
  },
  "settings-write": {
    id: "settings-write",
    kind: "by-design",
    title: "Changing routes, budgets and limits",
    needs: "Nothing new, on purpose: authority comes from the config file (ADR 0006).",
    today: "Edit the JSON config and restart the gateway.",
    guardrails: ["A config change goes through review; the console shows it, it doesn't change it."],
  },
};
