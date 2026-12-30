"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { frameBatcher } from "@/lib/frame-batch";
import { applyEvent, explainRefusal, failRun, finishRun, newRun, stopRun } from "@/lib/playground";
import { readStream, type StreamEvent } from "@/lib/sse";
import { useConsoleStore } from "@/lib/store";

export interface SendInput {
  route: string;
  prompt: string;
  system: string;
  maxTokens: number;
  tenant: string;
  feature: string;
  /** Held by the form in this tab's memory; sent in this one request's header, never stored. */
  key: string;
}

/** Sends one message through the console's server to the gateway and streams the answer into the run list. */
export function useRunner() {
  const startRun = useConsoleStore((state) => state.startRun);
  const updateRun = useConsoleStore((state) => state.updateRun);
  const abort = useRef<AbortController | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  const send = useCallback(
    async (input: SendInput): Promise<string> => {
      abort.current?.abort();
      const controller = new AbortController();
      abort.current = controller;
      const id = crypto.randomUUID();
      const t0 = performance.now();
      const at = () => Math.round(performance.now() - t0);
      startRun(newRun(id, input.route, input.prompt.trim(), Date.now()));
      setActiveId(id);
      const body = {
        route: input.route,
        prompt: input.prompt.trim(),
        maxTokens: input.maxTokens,
        ...(input.system.trim() !== "" ? { system: input.system.trim() } : {}),
        ...(input.tenant !== "" ? { tenant: input.tenant } : {}),
        ...(input.feature !== "" ? { feature: input.feature } : {}),
      };
      // Tokens are applied once per frame, not once each: the answer still streams, at the screen's pace.
      const pending = frameBatcher<[StreamEvent, number]>((batch) =>
        updateRun(id, (run) => batch.reduce((next, [event, t]) => applyEvent(next, event, t), run)),
      );
      void (async () => {
        try {
          const response = await fetch("/api/playground", {
            method: "POST",
            headers: { "content-type": "application/json", ...(input.key !== "" ? { authorization: `Bearer ${input.key}` } : {}) },
            body: JSON.stringify(body),
            signal: controller.signal,
          });
          const requestId = response.headers.get("x-request-id");
          // A tiered route says which tier it chose and which route that sent the request to.
          const tier = response.headers.get("x-failoverlm-tier");
          const tierRoute = response.headers.get("x-failoverlm-route");
          updateRun(id, (run) => ({ ...run, requestId, httpStatus: response.status, tier: tier !== null && tierRoute !== null ? { tier, route: tierRoute } : null }));
          if (!response.ok || response.body === null) {
            const payload = (await response.json().catch(() => null)) as { error?: { message?: string; code?: string } } | null;
            const message = explainRefusal(response.status, payload?.error?.message ?? response.statusText, response.headers.get("retry-after"), payload?.error?.code);
            // Shown in the answer and announced by the page's live region: no toast saying it a second time.
            updateRun(id, (run) => failRun(run, at(), message, response.status));
            return;
          }
          for await (const event of readStream(response.body)) pending.push([event, at()]);
          pending.flush();
          updateRun(id, (run) => finishRun(run, at()));
        } catch (error) {
          pending.flush();
          if (controller.signal.aborted) {
            updateRun(id, (run) => stopRun(run, at()));
          } else {
            const message = `The console couldn't finish the request: ${error instanceof Error ? error.message : "unknown error"}`;
            updateRun(id, (run) => failRun(run, at(), message, null));
          }
        } finally {
          if (abort.current === controller) abort.current = null;
          setActiveId((current) => (current === id ? null : current));
        }
      })();
      return id;
    },
    [startRun, updateRun],
  );

  const stop = useCallback(() => abort.current?.abort(), []);
  return { send, stop, activeId };
}
