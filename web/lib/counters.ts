/**
 * The two counters the gateway keeps apart (src/telemetry.ts). A failover happens after an answer
 * started, and one answer can fail over more than once. A fallback is a request answered from the
 * start by a target after the route's first.
 */
export const FAILOVER_HINT = "An answer broke after it started and another target carried it on. One answer can fail over more than once.";
export const FALLBACK_HINT = "The route's first target couldn't answer (it failed or was skipped), so a later one answered from the start.";
