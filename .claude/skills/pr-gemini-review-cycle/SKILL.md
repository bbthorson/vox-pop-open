---
name: pr-gemini-review-cycle
description: DEPRECATED — the Gemini Code Assist review service is no longer in service on this repo (removed 2026-07-17). Do NOT invoke this skill. PR review is now done with Claude's own `/code-review` skill. This file is kept only as a pointer.
---

# PR / Gemini review cycle — DEPRECATED

> **The Gemini Code Assist review bot was removed from this repository on 2026-07-17
> and no longer reviews pushes.** Do not wait for it, fetch its comments, or run the
> response loop this skill used to describe. This skill is retained only as a
> redirect; it should not be invoked.

## Use Claude's `/code-review` instead

PR review going forward is done with Claude's own review skill:

- **`/code-review`** — reviews the current working diff for correctness bugs and
  simplification/efficiency cleanups at a chosen effort level (`low`/`medium`/`high`/`max`).
  - `--comment` posts findings as inline PR comments.
  - `--fix` applies accepted findings to the working tree.
- **`/code-review ultra`** — deep multi-agent review in the cloud (user-triggered, billed).
- **`/review <PR#>`** — review a specific GitHub pull request.

The general workflow that replaces the old Gemini cycle: after pushing a PR, run
`/code-review` (add `--comment` to post inline), evaluate the findings on merit, apply
the accepted ones as a single follow-up commit, and re-run local verification before
pushing.

## Notes carried over from the Gemini era

These judgment notes still apply to any automated review, including `/code-review`:

- Evaluate every finding **on the merits**, not on its severity label.
- Apply accepted fixes with the `Edit` tool as a single follow-up commit per review
  cycle; re-run typecheck/build/lint/test before pushing.
- Never use the GitHub web UI's "commit suggestion" button — it is anchor-line-sensitive
  and has corrupted files on this project twice (see commit `06ac7f8` on branch
  `feat/core-api-firebase-handles-endpoint`).
- Don't let an accepted suggestion silently regress tests; if a test breaks because it
  was over-fitted to the pre-fix code, fix the test in the same commit.
