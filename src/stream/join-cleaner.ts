/**
 * Cleans the join when another model continues an answer the caller has
 * already partly seen (mid-stream failover).
 *
 * Exercise 3 (S3): replace the pass-through in cleanJoin so that
 * test/join-cleaner.test.ts passes with its `todo` marker removed. That file is
 * the spec; its cases are the joins measured in docs/learn/04-mid-stream-failover.md.
 *
 * Until then the gateway runs with no cleaning at all (the placeholder decides
 * at once, so a failover adds no wait), and the clean-join rate measured with
 * this placeholder is the "before" number.
 */

export type JoinResult =
  /** The text to send after `seen`: B's opening, cleaned. Can be "" if all of it repeated `seen`. */
  | { ok: true; text: string }
  /**
   * These cheap checks can't make the join clean. `text` is the best attempt;
   * the gateway shows it and logs the broken join (the route decides, later,
   * whether to show or restart).
   */
  | { ok: false; reason: "restarted_sentence"; text: string };

/** Not enough of the opening to decide yet: the gateway calls again with more. */
export type JoinWait = { wait: true };

/**
 * seen: the text the caller already has. It never ends in whitespace: the
 *   gateway holds back the unfinished last word, so a failover lands on a word
 *   boundary.
 * next: the continuing model's opening so far. The gateway calls again each
 *   time more arrives, until the cleaner decides (ADR 0003, checkpoint 1: text
 *   flows as soon as the cleaner can decide, not after a fixed buffer).
 * complete: true when `next` is all the cleaner will get: the opening reached
 *   64 characters, or the continuation ended. Then it must decide, never wait.
 *   While false, return { wait: true } if more text could change the answer
 *   (a preface or a repeat still being written); decide as soon as it can't.
 *
 * The checks, in the order the spec expects them:
 * 1. Strip a preface ("Sure, here's the rest:", "Continuing:").
 * 2. Drop words that repeat the end of `seen` (an overlap of two words or more).
 * 3. Drop a list marker ("2.", "-", "*") that opens `next` while `seen` stops
 *    mid-sentence, or right after a list marker of its own ("2." is a list
 *    marker, not a sentence end).
 * 4. Fix the whitespace at the join: one space between two words, none before
 *    punctuation, line breaks kept.
 * 5. Flag a restarted sentence: `seen` stops mid-sentence and `next` opens with
 *    a capitalised word ("When", "By"); acronyms like "API" and the word "I" are fine.
 */
export function cleanJoin(seen: string, next: string): JoinResult;
export function cleanJoin(seen: string, next: string, complete: boolean): JoinResult | JoinWait;
export function cleanJoin(seen: string, next: string, complete = true): JoinResult | JoinWait {
  void seen;
  void complete;
  return { ok: true, text: next };
}
