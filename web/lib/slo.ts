/**
 * The gateway's SLO as docs/slo.md states it: 99.5% of requests good over a rolling 30 days. The
 * gateway doesn't serve its SLO over HTTP, so the console keeps it here, once; change it with the doc.
 */
export const SLO = { goodRatio: 0.995, window: "30 days", source: "docs/slo.md" } as const;
