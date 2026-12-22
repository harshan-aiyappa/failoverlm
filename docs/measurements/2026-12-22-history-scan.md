# History scan (R3), after the release documents, 2026-12-22

Everything that goes public with the repo, scanned again for secrets and for traces that shouldn't be
there: every commit on every ref GitHub holds, and the text of every pull request, comment, issue and
release. Read-only: a fresh mirror clone and `gh api` reads. Run at 05:50 UTC, with `main` at 4e304d8
(PR #39, the release documents, merged). The same method as the [21 Dec scan](2026-12-21-history-scan.md)
and the [14 Dec scan](2026-12-14-history-scan.md).

**Result: clean in every check.** **R3 stays in progress:** the history isn't final yet. This record's own
pull request adds commits after it, and so will release day (the checklist recording the tag), so the scan
is run once more on release day, after the last commit and right before the repo goes public (R5).

## Method

1. `git clone --mirror` of the GitHub repo: every branch, and the pull-request refs.
2. gitleaks 8.30.1 (Homebrew) in git mode on `--all`, redacted report.
3. Every author and committer, counted.
4. Every commit message searched for AI trailers and footers (the trailer, the "generated" footer, the
   tool's name, its noreply address and link, the robot emoji).
5. Every path ever committed searched for coding-assistant files (instruction files and settings
   folders) and for `.env` files.
6. Every revision of every file (every blob reachable from any ref) searched for employer and client
   names (from the résumé), the work email domain and this machine's local paths, for the same AI
   trailers and footers, and for API key shapes: counts only. The patterns are kept outside the repo, so
   the scan never plants what it looks for, and this record names none of them.
7. Every pull request's title and body, every comment, review comment, review, issue and release,
   searched for the same terms, for API key shapes (Google, OpenRouter, OpenAI, GitHub tokens, private key
   blocks) and for email addresses other than `example.*` and GitHub's noreply.

## Results

| Check | Result |
|---|---|
| Refs, commits | 76 refs (37 branches, 39 pull-request refs), 149 commits, `main` at 4e304d8 |
| gitleaks 8.30.1 | **0 leaks** in 109 commits scanned (the other 40 are merges, which carry no changes of their own) |
| Authors and committers | 110 commits by harshan.aiyappa (gmail) as author and committer, one of them a local merge; 39 GitHub merges, authored by Harshan's GitHub noreply address and committed by GitHub |
| AI trailers or footers in any commit message | **none** |
| Tool files or `.env` files ever committed | **none**, in 291 paths |
| Employer and client names, work domain, local paths, in any revision | **0** for every pattern, in 856 file revisions |
| AI trailers or footers in any file revision | **0**, except the [14 Dec scan record](2026-12-14-history-scan.md)'s own method, which named the trailer and the footer it searched for (one revision, added in b0a66a5) |
| API key shapes in any file revision | **0** for every shape |
| GitHub text: 39 pull requests, 0 comments, 0 review comments, 0 reviews with text, 0 issues, 0 releases | **0** for every pattern, key shape and email |

## Before

21 Dec, after the release-code rerun: 72 refs, 145 commits to 580b12b, 0 leaks in 107 commits, clean in
every check ([record](2026-12-21-history-scan.md)). 14 Dec, on the release candidate: 111 commits to
d134c8d, clean ([record](2026-12-14-history-scan.md)). Since 21 Dec: PRs #38 (that record) and #39 (the
release notes, the limitations, the test results, version 1.0.0).

## Not covered

- GitHub settings that go public with the repo: the description still says "Design phase", which is
  out of date (a setting, not history; for Harshan to change).
- Secrets that look like nothing gitleaks knows. `.env` has never been committed (checked above, and R2:
  GitGuardian on every pull request), and the keys this project uses are checked by shape above.
- The commits after this scan: this record's pull request (its commit checked locally before the push,
  with gitleaks and the same patterns), and whatever lands on release day. Hence the last run right
  before going public.
