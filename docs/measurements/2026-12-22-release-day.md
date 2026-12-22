# Release day: the final history scan, the tag and public (R3, R7, R5), 2026-12-22

Release day in the order it happened, with the check behind each step. Each step was taken on Harshan's word.

## 1. The history scan on the final history (R3), 07:13 to 07:14 UTC

`main` at 1720599 (PR #41 merged; CI on `main` 653 of 653 with the stores required, run 50997899368). A
fresh mirror clone of everything GitHub holds, and `gh api` reads, by the method of the
[morning's scan](2026-12-22-history-scan.md). The patterns are kept outside the repo, so the scan never
plants what it looks for, and this record names none of them.

| Check | Result |
|---|---|
| Refs, commits | 80 refs (39 branches, 41 pull-request refs), 153 commits, `main` at 1720599 |
| gitleaks 8.30.1 | **0 leaks** in 111 commits scanned (the other 42 are merges, which carry no changes of their own) |
| Authors and committers | 112 commits by harshan.aiyappa (gmail) as author and committer; 41 GitHub merges, authored by Harshan's GitHub noreply address and committed by GitHub |
| AI trailers or footers in any commit message | **none** |
| Tool files or `.env` files ever committed | **none**, in 293 paths |
| Employer and client names, work domain, local paths, in any revision | **0** for every pattern, in 870 file revisions |
| AI trailers or footers in any file revision | **0**, except the [14 Dec scan record](2026-12-14-history-scan.md)'s own method, as before (one revision, added in b0a66a5) |
| API key shapes in any revision | **0** |
| GitHub text | 41 pull requests; 0 comments, review comments, reviews with text, issues or releases (the release came after the scan). No name, trailer, key shape or email address other than `example.*` and GitHub's noreply |

**Result: clean in every check.**

The checklist had planned this run after one more commit, the checklist recording the tag. It ran before the
tag instead, and nothing was committed between the scan and going public, so everything that went public had
been scanned. Two things the scan didn't cover were checked by hand: the tag's message ("FailoverLM v1.0.0",
tagged by harshan.aiyappa, gmail) and the release text, which is `RELEASE_NOTES.md` (scanned as a file) with
its links pointing at the tag. The commits after the scan, this record's own pull request, are documentation
only; like every commit, they are checked before they are pushed.

## 2. What else goes public with the repo, before the switch

| What | Result |
|---|---|
| Actions logs, every run (86) | 194 log files, about 11 MB: **0** employer or client names or local paths, **0** AI trailers or footers, **0** key shapes, no email address other than the allowed ones. One run's logs failed to download on the first pass and were scanned on their own |
| Workflow secrets | No version of the workflow has ever referenced a secret |
| Repository settings | 0 secrets, variables, environments or webhooks; 0 artifacts; wiki, discussions and Pages off |

## 3. The tag and the release (R7), 07:20 UTC

| What | Result |
|---|---|
| Tag | Annotated `v1.0.0` (tag object d1c4953) on 1720599, tagged by harshan.aiyappa (gmail), message "FailoverLM v1.0.0" |
| GitHub Release | "FailoverLM v1.0.0": marked latest, not a draft or a pre-release. The text is `RELEASE_NOTES.md` without its title line (the release shows the title), with its 10 file links pointing at the tag; each resolves at 1720599 |
| Side effects | None: CI runs on pushes to `main` and on pull requests only, and nothing is published as a package |

## 4. Public (R5), 07:44 UTC

| What | Result |
|---|---|
| The switch | `gh repo edit --visibility public`, 07:44:13 UTC |
| Checked without signing in | The repo API reports it public, default branch `main`; the latest release is `v1.0.0`; the tag resolves to d1c4953; the repo page, the release page and a file at the tag all open (HTTP 200) |
| GitHub's events feed | It lists one public-repository event, stamped 2026-12-08T04:35:25Z: the repo's creation time to the second. The feed puts it after the 07:20 release event, and the repo was private on every check before 07:44 (`gh repo view`, and R5 in this checklist), so it is read as today's switch carrying the creation time |

## 5. The tagged code, checked again, 08:00 to 08:20 UTC

A fresh worktree of `main` at 1720599, `npm ci`, Node 24.14.1, npm 11.11.0, with its own Valkey 9.0.3 and
Postgres 16.13 (a separate compose project on the usual ports, removed with its volume afterwards).

| Check | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0 |
| `FAILOVERLM_REQUIRE_STORES=1 npm test` | **653 of 653** pass; 0 fail, 0 skipped, 0 to-do, 0 cancelled (122 suites), the promtool alert tests included (2 of 2) |
| `npm audit` | 0 vulnerabilities |
| `npm run prompts:lock -- --grows-from origin/main` | passes: the lock only grew (0 new entries) |
| CI on `main` at 1720599 (run 50997899368) | the same: 653 of 653 |

The same tests by area, each run on its own with the stores required:

| Area | Files | Pass |
|---|---|---|
| Security and redaction | `redact`, `security-gateway`, `security-parts`, `adversarial` | 106 of 106 |
| Provider adapters and retry | `gemini`, `openai-compatible`, `fake-provider`, `chain`, `routing` | 156 of 156 |
| Rate limits and the circuit breaker | `rate-limits`, `circuit-breaker` | 42 of 42 |
| Failover and streaming | `failover`, `continuation`, `stream-contract`, `sse-parser`, `sse-encoder` | 72 of 72 |
| Budget and money safety | `money`, `money-gateway`, `money-rebuild`, `budget-holds`, `ledger`, `keys-store`, `usage`, `prices` | 79 of 79 |
| Telemetry and logging | `telemetry`, `log`, `server-shutdown` | 21 of 21 |
| Alerts (promtool) | `alerts` | 2 of 2 |
| Gateway, server and config | `gateway`, `server`, `server-request-target`, `config`, `chat-request` | 51 of 51 |

## Not covered

- A scan looks for known names and shapes. It can't prove that nothing sensitive was ever written in another
  form.
- GitHub's own secret scanning, push protection and Dependabot alerts are off on the repo, and `main` has no
  branch protection: merges have gone through pull requests with green CI by practice, not by a rule. Both are
  settings for Harshan to decide. GitGuardian checks every pull request.
- The ship post (R6) is Harshan's, and isn't part of this record.
