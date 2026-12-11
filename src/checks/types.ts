/**
 * The types the output checks work with. Kept apart from output-checks.ts
 * (exercise 5), so the exercise file holds only the pipeline.
 */
import type { SchemaCheck } from "./schema.ts";

export type Scalar = string | number | boolean;

/** A deterministic rule, declared in the prompt file. */
export type Rule =
  /** If `when.field` equals `when.equals`, then `then.field` must be one of `then.oneOf`. */
  | { kind: "requires"; when: { field: string; equals: Scalar }; then: { field: string; oneOf: Scalar[] }; message: string }
  /**
   * At most `max` words in `field`, or in the whole reply for text output. A word is a run of
   * characters between whitespace: the definition in evals/README.md, with the shared strings in
   * test/fixtures/words.ts.
   */
  | { kind: "maxWords"; field?: string; max: number; message: string };

export interface OutputSpec {
  format: "text" | "json";
  /** JSON only: the prompt's schema; returns [] when the value fits. */
  validate?: SchemaCheck;
  rules: readonly Rule[];
}

export interface ModelOutput {
  text: string;
  finishReason: string;
}

export type CheckResult =
  | { status: "ok"; value: unknown; cheapFix: boolean }
  | { status: "repair"; errors: string[] }
  | { status: "fail"; reason: "truncated" | "filtered"; errors: string[] };
