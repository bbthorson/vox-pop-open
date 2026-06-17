# Archived specs

Completed migrations and executed plans, kept for runbook / historical value.

These documents describe work that has **fully shipped**. They are no longer
"what's next" — they're preserved so the *how* and *why* of a past migration
can be re-derived (e.g. if a lockdown ever needs to be undone, or a similar
pattern repeated). Active plans and design-only proposals stay in `specs/`
(and in-progress proposals in `specs/drafts/`).

**Convention:** when a spec's work is 100% shipped and it carries no remaining
forward work, move it here and update inbound links. If a doc is only partly
done (a later phase still pending), leave it in `specs/` or `specs/drafts/`.

## Contents

- **ai-enrichment-split.md** — moved 15 AI-derived fields off `ReplyRecord` into
  the `enrichments/replies/items/{id}` namespace. Shipped across 4 staged PRs.
- **signed-url-migration.md** — locked Firebase Storage behind core-api signed-URL
  proxy; revoked legacy tokens; flipped storage rules. Shipped 2026-05-28.
- **handle-rename-orphan-fix.md** — fixed orphaned `handles/{oldHandle}` docs on
  rename via atomic delete. Shipped PR #446 (2026-05-22).
