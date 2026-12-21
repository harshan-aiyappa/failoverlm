# Redaction of split and neighbouring numbers, 2026-12-15

The README check of the same day found that a card, Aadhaar or Indian mobile number wrapped once across two
lines went to the provider as typed. Harshan approved the fix for v1. Measured on `main` at 427bcdd with the
change in `src/security/redact.ts` on the branch `feature/v1-three-decisions`, Apple M4, Node 24.14.1. Every
number here is made up or a card network's published test number.

## Two causes, not one

1. **The separators.** The printed-group patterns wanted the same separator between every group, so `4111
   1111⏎1111 1111` matched none of them. Two spaces, a tab, ` - ` or a mix failed the same way. A `+44` number
   lost only its first line: `+44 20 7946⏎0958` left as `<PHONE_1>⏎0958`.
2. **The neighbour,** found while looking for the first. The card pattern takes the longest run of digits it
   can, then checks only that run. **`4111 1111 1111 1111 12/27`, a card and its expiry date on one line, went
   through whole**, because the 18 digits together fail the Luhn check. So did `… 5 items`, and a number before
   the card.

## What changed

The policy is the same (ADR 0006): the same five kinds, the same checksums, the same placeholders.

- Groups of a card (4-4-4-4, 4-6-5, 4-6-4) or an Aadhaar number (4-4-4) may be split by a line break, up to
  three blanks, a dash, a dot, or any mix of them.
- Phone numbers the same way, but no tab (a table) and no ` - ` (a range), because nothing checks them. A
  number with a country code is joined across a line only while it's shorter than ten digits.
- An unbroken card or Aadhaar number cut once by a line break, if text comes before it on its line.
- If a match fails its check, it's tried again without its last groups, and from its next group.
- A line that starts with a date or a time was not wrapped. A row of a table is left alone: two more groups
  beside the number, or another row above or below it.

## Split and neighbouring forms

`node --test test/redact.test.ts test/security-gateway.test.ts`. Through the gateway, the text the provider
decodes is searched for any three digits in a row, not only for the number as typed.

| | Before | After |
|---|---|---|
| 29 split forms (15 cards, 5 Aadhaar, 9 phones): digits reaching the provider | 28 of 29 (the 29th lost all but its `+91`) | **0 of 29** |
| 8 numbers with a neighbour: number gone, neighbour kept | 1 of 8 | **8 of 8** |
| 34 planted and disguised forms (exercise 6 and before) | 0 through | 0 through |
| Restored exactly as typed | — | 29 of 29, and 8 of 8 |
| Log lines holding one of the 29 | — | 0 |

The old code fails five of the new tests.

## Random text: 400,000 messages

A card, Aadhaar, Indian mobile or `+91` number with a valid checksum, split at random, between random numbers,
dates and words (20,000 messages for each row and seed, five seeds). "Hidden" means no group of it was left.

| Split by | Hidden before | Hidden now |
|---|---|---|
| One space or dash | 93.3–93.6% | 99.2–99.5% |
| Nothing (unbroken) | 96.8–97.1% | 100% |
| Two spaces, tabs, ` - `, mixed | 38.0–38.9% | 97.0–97.3% |
| A line break at one or more gaps | 27.1–27.8% | 90.0–90.5% |

**11 of the 400,000 were hidden before and aren't now:** two numbers touch, and a wrong pair passes the checksum
by chance. Most of what's still missed is the limits below.

## Ordinary text: over-redaction

| Text | Before | Now |
|---|---|---|
| This repository: 251 files, 1.88 million characters | 159 replaced | 159, the same ones |
| Columns of 5- or 8-digit numbers; a list after a label | 0% | 0% |
| Tables of 4 or 6 columns of 4 digits (tabs, two spaces); 3 columns of 5 digits | 0% | 0% |
| Log lines that end in a number, then a date | 0% | 0% |
| A row of six 4-digit numbers, one space apart | 23.6% | 23.6% |
| Six years in a row | 21.0% | 21.0% |
| `order 12345678⏎87654321 units`: two 8-digit numbers meeting at a wrapped line | 0% | **9.8%** |
| `paid 70000⏎85000`: two 5-digit numbers meeting at a wrapped line | 0% | **44.6%** |

2,000 random texts a row; the figure is the share with at least one replacement. The last two are the price of
finding wrapped numbers. The first is the Luhn check's one in ten; the second has no checksum, and is what one
space between the same two numbers already did. The caller gets their text back on restore.

## Time, 200,000 characters

Best and worst of five runs, in ms. Target: linear, and 40 ms at most.

| Shape | Before | Now |
|---|---|---|
| `4111 ` repeated (the worst now) | 8.4 / 9.4 | **27.6 / 29.4** |
| `4111-` repeated | 7.7 / 8.6 | 27.1 / 27.9 |
| Full-width digits (the worst before) | 20.3 / 21.2 | 23.4 / 24.9 |
| `4111` and three spaces | 3.1 / 3.2 | 18.4 / 19.1 |
| `x 4111 1111⏎` repeated | 3.6 / 3.8 | 9.8 / 15.9 |
| Prose with phone numbers, cards and dates | 4.6 / 4.8 | 10.7 / 12.0 |
| Letters | 1.4 / 1.9 | 1.7 / 2.1 |

20 shapes tried, all under 30 ms. An earlier run of the same code, before text with no line break skipped the
cross-line patterns, had one run of 45 ms in five on the `4111 ` shape. The test's limit stays 500 ms, now on 15
shapes.

## Still sent as typed

- A number split by a blank line, by `> ` (a quoted reply), by `<br>`, or by commas.
- An en dash (`–`) or more than three blanks between groups.
- A wrapped Indian mobile without its code, or a cut unbroken number, at the start of its line or right after
  another number: it can't be told from a column of numbers.
- An Indian mobile cut inside a group (`9876⏎543210`).
- A number inside a table row.
- As before: most phone formats with neither a `+` nor an Indian shape (`415-555-0132`), `(+44) …`, names, street
  addresses, bank and passport numbers.

The fuzzing, over-redaction and timing scripts were throwaway ones; the forms and the time limit are in the tests.

## On `main`, after the merge

PR #32 was merged on 21 Dec at 12:22 UTC (cbb9f63). The files on `main` are identical to the reviewed
commit, 6ce2f44. CI on `main` (run 50799679864) ran the whole suite with the stores required: 649 of 649,
0 skipped, the tests above included. The numbers above were not measured again on `main`; its code is the
code they were measured on.
