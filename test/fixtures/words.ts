/**
 * The shared strings for counting words (checkpoint 2). Two counters must agree on every one: the
 * eval's judge (scripts/evals/words.ts, test/word-count.test.ts) and the output checks' maxWords
 * (the output checks, test/output-checks.test.ts). They are kept as two pieces of code on purpose, so a
 * bug in one shows up against the other; the definition they share is written in evals/README.md:
 *
 *   A word is a run of characters between whitespace (as JavaScript's \s defines it).
 *   Text with no such run has 0 words. Text written without spaces is one word per run.
 *
 * Change the definition there and the counts here together, never one alone.
 */
export const WORD_CASES: readonly { text: string; words: number; why: string }[] = [
  { text: "", words: 0, why: "empty" },
  { text: "  \n\t ", words: 0, why: "whitespace only" },
  { text: "refund", words: 1, why: "one word" },
  { text: "  charged twice  ", words: 2, why: "space at either end doesn't count" },
  { text: "charged\ttwice\nfor March", words: 4, why: "tabs and new lines separate like spaces" },
  { text: "don't re-send it", words: 3, why: "an apostrophe or a hyphen inside a run doesn't split it" },
  { text: "billing , not account", words: 4, why: "a comma standing alone is a run, so it counts" },
  { text: "two words", words: 2, why: "a non-breaking space is whitespace" },
  { text: "one​word", words: 1, why: "a zero-width space is not whitespace" },
  { text: "मेरा पासवर्ड रीसेट नहीं हुआ", words: 5, why: "Hindi is written with spaces" },
  { text: "ನನ್ನ ಕಾರ್ಡ್‌ನಿಂದ ಹಣ", words: 3, why: "a joiner (ZWNJ) inside a Kannada word doesn't split it" },
  { text: "我无法登录我的账户", words: 1, why: "Chinese is written without spaces: one run, one word (a real limit would need a tokenizer; not in v1)" },
];
