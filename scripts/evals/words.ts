/**
 * The eval judge's own word count, by the definition in evals/README.md: a word is a run of
 * characters between whitespace, so "" and "   " have none, and text written without spaces
 * (Chinese, Japanese, Thai) is one word per run. Kept apart from the output checks' counter on
 * purpose (checkpoint 2), so a bug in one shows up against the other; test/word-count.test.ts holds
 * this one to the shared strings in test/fixtures/words.ts, and the output-checks spec does the same.
 */
export const words = (text: string): number => text.split(/\s+/).filter(Boolean).length;
