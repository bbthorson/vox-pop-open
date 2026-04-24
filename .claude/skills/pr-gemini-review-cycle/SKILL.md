---
name: pr-gemini-review-cycle
description: After pushing a PR, fetch the Gemini Code Assist review via `gh api`, evaluate each comment on merit, apply accepted fixes as a new commit on the branch, and post a single summary comment on the PR. Use on every PR push — this is the standard cycle, not an optional step. Replaces manual review via the GitHub web UI. Explicitly avoids the "commit suggestion" button in the web UI (which has corrupted files in this project due to anchor-line collisions).
---

# PR / Gemini review cycle

Gemini Code Assist reviews every push automatically. This skill handles the response loop: evaluate, apply in-code, summarize.

## When to invoke

- Every PR push, after the push completes.
- Re-run of a previous review (Gemini re-evaluates after fix commits — see "Re-run handling" at the bottom).

Do NOT invoke in a fresh session without context — this skill expects the user and the assistant are already mid-PR.

## Prerequisites

1. The PR exists and has a known number (`<N>`). `gh pr view <N>` should resolve.
2. The push has actually landed on the remote — `gh pr checks <N>` shows a build status, not an empty list.
3. `gh` is authenticated.

## Step 1 — Wait for Gemini to post

Gemini posts 30–90 seconds after push. Don't poll aggressively; use a single `until` loop with a 15s sleep:

```bash
until [ "$(gh api repos/<owner>/<repo>/pulls/<N>/comments --jq 'length' 2>/dev/null)" -gt 0 ]; do sleep 15; done
```

Cap total wait at ~5 minutes via the `timeout` on the Bash tool. If no comments land, Gemini may have nothing to say (clean PR) or may be degraded — proceed without blocking.

## Step 2 — Fetch comments

```bash
gh api repos/<owner>/<repo>/pulls/<N>/comments --jq '.[] | {path, line, commit_id, created_at, body: (.body | .[0:400])}'
```

Each comment returns:
- `path` — the file the comment is anchored to.
- `line` — the line number in the NEW version of the file.
- `commit_id` — the commit SHA the review was anchored against (useful for re-run detection below).
- `body` — the comment text. Gemini's severity is in an `![high]` / `![medium]` / `![low]` badge at the top.

## Step 3 — Evaluate each comment

For each comment, decide on the merits. Ignore the severity badge; read the actual reasoning.

- **Accept** — the suggestion is correct and worth applying. Common examples: schema parse missing `id: doc.id`, unguarded string param, type cast too narrow.
- **Partial accept** — the core concern is valid but the suggested fix isn't quite right. Apply a variant that addresses the concern (e.g., narrower guard, more explicit error type).
- **Reject** — the suggestion is wrong in context. Examples: Gemini doesn't see that the calling function already guards; Gemini is flagging a pattern that matches the project convention and shouldn't change.

If you're uncertain, **ask the user** — write a short paragraph of your reasoning and the options, not "should I accept this?". See the existing summary-comment tone for the level of detail.

## Step 4 — Apply accepted fixes as a new commit

For each accepted (or partially-accepted) comment:

- **Use the `Edit` tool** on the file directly. Never use the GitHub web UI's "commit suggestion" button.
  - **Why**: the web UI's suggestion mechanism is anchor-line-sensitive. If the line content has drifted between when Gemini wrote the comment and when the button is clicked (which can happen even on the same commit due to how GitHub's diff view works), the suggestion lands on the wrong line and can produce broken code. This has happened twice on this project — see the corruption in commit `06ac7f8` on branch `feat/core-api-firebase-handles-endpoint` for the pattern.
- Apply all accepted fixes in a single commit per review cycle. One commit per comment is excessive noise; one commit per full-review-cycle keeps the history clean.
- Include the phrase "address Gemini review on #<N>" in the commit message for grep discoverability.
- Re-run the local verification (typecheck / build / lint / test) before pushing.

```bash
git add <files>
git commit -m "fix(<scope>): address Gemini review on #<N>

<per-comment bullet list of what was applied>
"
git push
```

## Step 5 — Post a single summary comment on the PR

Not per-thread replies — one PR-level comment with a table. This keeps noise down and gives a single inline link for readers (including the user) to see the full resolution picture.

```bash
gh pr comment <N> --body "$(cat <<'EOF'
Gemini review threads addressed in-code (no web-UI suggestions applied):

| Comment | Severity | Resolution | Commit |
| :--- | :--- | :--- | :--- |
| <one-line summary> | HIGH/MED | Accepted / Partial (<reason>) / Rejected (<reason>) | \`<sha>\` |
EOF
)"
```

Template notes:
- Severity comes from Gemini's badge; record it for context but base the decision on reasoning, not severity.
- Resolution column stays short — the commit body carries the detail.
- Include the commit SHA as a literal (no hyperlink) so it stays readable in the GitHub UI even across renders.

## Re-run handling

Gemini sometimes re-reviews a fix commit and posts the SAME comments again, anchored to the new commit. When this happens, the comments don't represent new feedback — they're Gemini not recognizing its own applied suggestion. Don't re-apply fixes.

Detect this by comparing:
- `commit_id` of the comment — points at the commit being reviewed.
- The actual file content at the indicated line.

If the file already contains the suggested change, post a short confirmation comment on the PR pointing at the earlier resolution:

```markdown
@gemini-code-assist — these two comments are re-runs on commit `<sha>`, which IS the fix commit for these exact threads. The suggested changes are already in the code:

- `<method-name>`: <what the suggested change was> at line <current line>.

See the [earlier summary comment](<URL>) for the full resolution table. No further action on the code.
```

Do NOT reopen the threads on GitHub (you can't via `gh api` without a fresh review object). The PR-level comment is the signal.

## Step 6 — Report to the user

Short summary:

- How many threads landed, how many accepted / partial / rejected.
- Commit SHA the fixes landed in.
- Link to the summary comment.
- Anything you want the user to look at — uncertain calls, design trade-offs, etc.

## Common gotchas

- **Re-run false positives are common.** See "Re-run handling" above. Don't let Gemini's looping make you edit code that's already correct — read the current file content before accepting a comment.
- **Gemini's suggested change in "Suggested change" blocks can have subtle errors.** It's auto-generated against a partial context. Read the intent of the comment; don't copy-paste the suggestion verbatim if something looks off.
- **Quote escaping in the summary comment.** Backticks around SHAs need to be escaped in the heredoc (`\`<sha>\``) because shell history expansion and markdown syntax both want them. The template above handles this.
- **Don't let tests regress.** Sometimes accepting a Gemini suggestion changes a method's behavior in a way that breaks the existing test mocks. Re-run the test suite before pushing; if a test fails, the test was over-fitted to the pre-fix code — fix the test too, in the same commit.
- **Apps/web often has the same latent issues core-api is fixing.** When Gemini flags something on core-api that was copied from apps/web (e.g., schema parse without id merge), check whether backporting is worth it. Usually NOT — if the apps/web code is on the Phase 4a retirement path, backporting just adds churn. Note the decision in the summary comment ("Apps/web has the same latent brittleness; not worth backporting because that code is on the retirement path.") so the non-backport is explicit.
- **Medium-severity comments are often the best signal.** High-severity is frequently an over-reaction to patterns Gemini doesn't understand; medium is where the genuine "this is subtly wrong" feedback lives. Don't dismiss medium comments just because they're not marked critical.
