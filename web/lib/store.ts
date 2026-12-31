import { create } from "zustand";
import type { FailoverNote } from "./sse";

/**
 * Client-side UI state only: what's open, and the playground's runs in this tab. Server data lives
 * in TanStack Query; filters and ranges live in the URL (nuqs). Nothing here is persisted, and no
 * key or credential is ever put here.
 */
export interface PlaygroundEvent {
  at: number;
  kind: "sent" | "first-token" | "failover" | "finished" | "error" | "stopped";
  label: string;
  detail?: string;
}

export interface PlaygroundRun {
  id: string;
  route: string;
  prompt: string;
  startedAt: number;
  status: "streaming" | "done" | "failed" | "stopped";
  requestId: string | null;
  /** On a tiered route: the tier the gateway chose and the route it sent the request to. */
  tier: { tier: string; route: string } | null;
  text: string;
  /** Where each model's part of the answer starts; a part after a failover carries its note. */
  segments: { model: string; from: number; handover?: FailoverNote }[];
  /** A failover seen in the stream whose next model hasn't sent text yet. */
  pendingHandover: FailoverNote | null;
  events: PlaygroundEvent[];
  usage: { input: number; output: number; estimated: boolean } | null;
  httpStatus: number | null;
  error: string | null;
}

interface ConsoleState {
  paletteOpen: boolean;
  setPaletteOpen: (open: boolean) => void;
  runs: PlaygroundRun[];
  startRun: (run: PlaygroundRun) => void;
  updateRun: (id: string, update: (run: PlaygroundRun) => PlaygroundRun) => void;
  clearRuns: () => void;
}

export const useConsoleStore = create<ConsoleState>()((set) => ({
  paletteOpen: false,
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  runs: [],
  startRun: (run) => set((state) => ({ runs: [run, ...state.runs].slice(0, 20) })),
  updateRun: (id, update) => set((state) => ({ runs: state.runs.map((run) => (run.id === id ? update(run) : run)) })),
  clearRuns: () => set({ runs: [] }),
}));
