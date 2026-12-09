/**
 * Cleans the join when another model continues an answer the caller has
 * already partly seen (mid-stream failover).
 *
 * Exercise 3 (S3): replace the pass-through in cleanJoin so that
 * test/join-cleaner.test.ts passes with its `todo` marker removed. That file is
 * the spec; its cases are the joins measured in docs/learn/04-mid-stream-failover.md.
 *
 * Until then the gateway runs with no cleaning at all, and the clean-join rate
 * measured with this placeholder is the "before" number.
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

/**
 * seen: the text the caller already has. It never ends in whitespace: the
 *   gateway holds back the unfinished last word, so a failover lands on a word
 *   boundary.
 * next: the continuing model's opening, about the first 64 characters (all of
 *   it, if the continuation is shorter).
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
export function cleanJoin(seen: string, next: string): JoinResult {
  void seen;
  return { ok: true, text: next };
}
