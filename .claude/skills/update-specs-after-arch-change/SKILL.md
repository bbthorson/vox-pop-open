---
name: update-specs-after-arch-change
description: Audit the project's spec docs after a substantive architectural change has landed (or is about to land). Identifies which docs the change affects, flags now-stale or superseded drafts, and proposes consolidations. Use when the user says "we just shipped X, what docs need updating" or after merging a structural PR (data-separation split, tier-2 extraction, schema reshape). Saves doc-rot from accumulating. Invoke explicitly — this skill doesn't trigger automatically.
---

# Update specs after an architectural change

Architectural changes leak into doc-rot if specs aren't updated alongside the code. This skill is a checklist for auditing what needs to change.

**Not a code-modifying skill** — outputs are doc edits. Run this AFTER the architectural code change is decided/landed, not before.

## Prerequisites

1. **A specific architectural change to anchor on.** Vague "we cleaned up some code" doesn't trigger this skill; "we just shipped #403 which split reply notes into enrichments" does. Ask the user for the PR / commit range / decision being audited.
2. **`gh` and `git` authenticated** for fetching the change.

## Inputs

- **Anchor change**: PR number, commit range, or short description of the architectural decision.

## Step 1 — Map the change to its surface

Pull the change's diff stat:

```bash
gh pr view <N> --json files --jq '.files[].path' | sort | uniq -c | sort -rn | head -20
# or for a commit range
git diff <base>..<head> --stat | head -20
```

For each touched directory, infer what kind of doc would describe it:

| Touched directory | Likely affected specs |
| :--- | :--- |
| `packages/shared/types/` | `specs/data-model.md`, `lexicons/README.md` (AT Proto records) |
| `packages/core/services/` | `specs/architecture.md` (service layer), feature-specific spec if one exists |
| `apps/core-api/src/adapters/inbound/rest/` | `specs/architecture.md` (REST conventions), `specs/api-ledger.md` (per-route ledger) |
| `apps/web/src/services/` | `specs/data-separation.md` (orchestration), `specs/frontend-patterns.md` |
| `apps/web/src/app/(...)/` | `specs/frontend-patterns.md`, `specs/design-system.md` |
| `apps/mobile/` | `specs/mobile-app.md` |
| `firestore.rules` | (often no spec; rules are self-documenting) |
| ~~`functions/`~~ | *Deleted 2026-08-15; spec archived at `specs/archive/cloud-functions.md`.* |
| rendition / transcode changes (now Antiphony's, not this repo's) | `specs/audio-pipeline.md`, `specs/future/cloudflare-migration.md` § 9 |
| `apphosting.yaml` | `specs/architecture.md` (deployment section) |
| `.github/workflows/` | `specs/testing-strategy.md` if CI; `docs/4b-carveout-runbook.md` if sync |
| New `apps/<service>/` | `specs/architecture.md`, `specs/data-separation.md` |
| `scripts/migrate-*` | `docs/data-migrations.md` if it exists; otherwise note in PR body |

## Step 2 — Grep for stale references

For terms or symbols that the change renamed / moved / removed, grep all spec files:

```bash
grep -rn "<oldName>\|<oldPath>\|<oldField>" specs/ docs/ CLAUDE.md README.md 2>/dev/null
```

Each hit is a doc that needs updating. Common stale patterns from recent changes:

- After a field-rename (e.g., `creatorRating` → `authorRating`): grep both names.
- After a route move (e.g., `/handles/check` → `/users/me/handle/available`): grep both paths.
- After a tier reorganization: grep the old tier name + the deployable that moved.
- After a schema field-removal: grep the field name.

## Step 3 — Audit `specs/drafts/`

Draft specs go stale fast. The retirement draft was rendered obsolete by data-separation.md; pre-PR drafts may now be merged-and-shipped. For each draft file:

```bash
ls specs/drafts/
```

Check whether:
- The decision it sketches has been made (move out of `drafts/`, or replace body with a "decided" or "SUPERSEDED" notice).
- The architecture it assumes still holds (if not, mark SUPERSEDED with a pointer to the new spec).
- It's been there > 30 days without movement (consider archiving — `git rm` is fine; git history preserves it).

## Step 4 — Check `CLAUDE.md` Agent Navigation Guide

The `## Agent Navigation Guide (Specs Reference)` section in CLAUDE.md lists which spec to read for each domain. After the architectural change, verify:

- New specs are listed.
- Renamed/superseded specs are updated.
- The one-line domain descriptions still accurately summarize each spec.

## Step 5 — Check `decoupling-migration.md` and post-4a follow-ups

Phase 4a's spec tracks "Post-4a Follow-ups". Any change that completes one of those follow-ups should:

- Move the item from "Post-4a Follow-ups" to "Completed".
- Add a Decision Log entry with date + PR.

## Step 6 — Propose doc updates

Don't make doc edits silently — surface what you found:

```markdown
## Doc audit for <change>

**Stale references found:**
- `specs/<file>.md:42` — references `oldName`, should be `newName`
- `specs/<file>.md` — entire section on `<topic>` predates this change

**Drafts that may now be stale:**
- `specs/drafts/<draft>.md` — sketches X, but this change changed X; review for SUPERSEDED status.

**Specs that need new sections:**
- `specs/<file>.md` — should add a section on `<new concern>`.

**Decision-log additions:**
- `specs/decoupling-migration.md` Post-4a Follow-ups → done: <item>.

Want me to land these as a doc PR?
```

Then, if the user says yes, make the edits in a focused `docs/<topic>` branch and PR.

## Common gotchas

- **Don't update specs in the same PR as the code change**, unless the change is small. Doc reviews and code reviews want different things. Land the code, then audit + PR docs separately. Exception: when the new spec MUST land alongside the code for context (e.g., `data-separation.md` landed alongside #385 because the code couldn't be reviewed without the model).
- **Don't delete drafts** — replace bodies with SUPERSEDED notices instead. Future readers may stumble on a link in a closed PR and want context; an empty 404 is worse than a SUPERSEDED stub.
- **Updates to `architecture.md` need a careful tone**: it's the project's structural reference, so additions should be precise and the existing structure shouldn't be churned without need. Add sections, don't rewrite.
- **CLAUDE.md changes affect every future agent run.** Be conservative — only add what's load-bearing for orientation.
- **Don't update `decoupling-migration.md` retroactively** for events more than ~1 quarter old; the historical record is more useful than a polished one. Focus on the most recent Post-4a items.

## Output

Always end with a short summary:

- How many docs touched (proposed).
- How many drafts marked SUPERSEDED (proposed).
- Whether the audit found nothing (it happens — small changes often need zero doc updates).
- A single follow-up PR proposal (or "no follow-up needed").
