# History scan (R3), on the release candidate, 2026-12-14

Everything that goes public with the repo, scanned for secrets and for traces that shouldn't be
there: every commit on every ref GitHub holds, and the text of every pull request, comment, issue and
release. Read-only: a mirror clone and `gh api` reads. Run at 09:43 UTC, with `main` at d134c8d.

**R3 stays in progress:** the history isn't final. The pull requests still to merge before v1 (this
verification, the release fixes, the release itself) add commits, and the scan is run again on the
final history before the repo goes public.

## Method

1. `git clone --mirror` of the GitHub repo: every branch, and the pull-request refs.
2. gitleaks 8.28.0 (the `zricethezav/gitleaks:v8.28.0` image) in git mode on `--all`, redacted report.
3. Every author and committer, counted.
4. Every commit message searched for AI trailers and footers (`Co-Authored-By`, "Generated with",
   the tool's name, its noreply address).
5. Every path ever committed searched for coding-assistant files (instruction files and settings
   folders).
6. Every revision of every file searched for employer names (from the résumé), the work email domain
   and this machine's local paths: counts only, and the patterns are kept outside the repo so the
   scan never plants what it looks for.
7. Every pull request's title and body, every comment and review comment, issue and release, searched
   for the same terms, for API key shapes (Google `AIza…`, OpenRouter `sk-or-v1-…`) and for personal
   email addresses.

## Results

| Check | Result |
|---|---|
| Refs, commits | 48 refs, 111 commits, `main` at d134c8d |
| gitleaks 8.28.0 | **0 leaks** in 86 commits scanned (the other 25 are GitHub merge commits, which carry no changes of their own) |
| Authors and committers | 86 commits by harshan.aiyappa (gmail) as author and committer; 25 GitHub merges, authored by Harshan's GitHub noreply address and committed by GitHub |
| AI trailers or footers in any message | **none** |
| Tool files ever committed | **none** |
| Employer names, work domain, local paths, in any revision | **0** for every pattern |
| GitHub text: 25 pull requests, 0 comments, 0 review comments, 0 issues, 0 releases | **0** for every pattern, key shape and email |

## Before

The same scan on 14 Dec, earlier: 97 commits to 3f1975e, then 109 commits to 3387996 (a rehearsal).
Both clean in every check.

## Not covered

- GitHub settings that go public with the repo: the description still says "Design phase", which is
  out of date (a setting, not history; for Harshan to change).
- Secrets that look like nothing gitleaks knows. `.env` has never been committed (R2: GitGuardian on
  every pull request), and the keys this project uses are checked by shape above.
