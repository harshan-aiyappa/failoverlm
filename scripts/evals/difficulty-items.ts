/**
 * The items of evals/difficulty.jsonl (v1.1, slice D0), and a reader for it.
 * Built by scripts/difficulty-set.ts.
 */
import { readFile } from "node:fs/promises";

export type Split = "dev" | "held_out";
export type DifficultyItem =
  | { id: string; kind: "ticket"; split: Split }
  | { id: string; kind: "maths"; source: string; split: Split; text: string; answer: number; topic?: string; level?: "easy" | "hard" };

export async function loadDifficultySet(path: string): Promise<DifficultyItem[]> {
  return (await readFile(path, "utf8"))
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as DifficultyItem);
}
