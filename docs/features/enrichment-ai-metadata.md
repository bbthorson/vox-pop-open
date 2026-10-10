---
status: active
last_validated: 2026-10-09
---

# AI reply scoring

Per-reply derived metadata: sentiment, energy level and engagement score.
Generated from the reply's transcript by Cloudflare's Clef decision model on
Workers AI (`@cf/cloudflare/clef-flash`, `CLEF_MODEL=clef` for the larger one).

Tags and the AI summary were dropped on 2026-10-07 when scoring moved to Clef,
which answers typed questions but cannot write text. Replies scored earlier keep
theirs; nothing writes new ones until a generative step is added back.

**Catalog entry:** `enrichment.ai-metadata` · **Creator Pro (intended)** · rationale: `compute_cost`

## Where it's accessed

- Scored in [`reply-scorer.ts`](../../apps/vox-pop-api/src/lib/reply-scorer.ts),
  driven by [`reply-enrichment.ts`](../../apps/vox-pop-api/src/lib/reply-enrichment.ts)
- Reconciled by [`enrichment-sweep.ts`](../../apps/vox-pop-api/src/lib/enrichment-sweep.ts)
- Stored tier-2 in the Postgres `reply_enrichments` table, keyed by the Antiphony post id
- Surfaced to the creator in
  [`ReplyListItem.tsx`](../../apps/web/src/components/features/dashboard/ReplyListItem.tsx),
  composed by [`composed-reply-view.ts`](../../apps/vox-pop-api/src/lib/composed-reply-view.ts)

## What is *not* in scope

**Transcription is free and stays free.** It runs on Antiphony, not on our
compute — see `specs/audio-pipeline.md`. The BFF scores a transcript; it does not
produce one. That split is the entire cost argument here, so conflating the two
would undo the rationale.

**Key quote extraction does not exist.** It appears in pricing copy
([`plans.ts`](../../apps/public/src/copy/plans.ts)) but has no implementation.
Do not gate what does not exist.

## The gate — ingest-side (resolved 2026-08-13)

The fork was ingest-side (don't compute it) vs. read-side (compute it, don't
show it). **Ingest-side won**, in
[`reply-enrichment.ts`](../../apps/vox-pop-api/src/lib/reply-enrichment.ts).

The deciding argument: read-side would have paid the LLM bill it claimed to be
avoiding. `compute_cost` is the entire justification for this feature being paid
— it is what separates it from the `willingness_to_pay` gates that get proposed
and dropped — and a gate that spends the money anyway makes the rationale a
fiction. `reply-enrichment.test.ts` asserts `scorer.score` is never called for a
free account, so a refactor that quietly slides the check downstream fails there
rather than on the invoice.

The objection to ingest-side was that `runReplyEnrichment(postId)` is
deliberately "a function of a post id and nothing else", and gating it would
mean threading the author's tier through every trigger. That turned out to be
avoidable: `resolveOwnerTier` derives the payer **inside** the function, from
the post it has already read. The signature is unchanged, and every caller —
the create seam, the sweep, the future webhook — is untouched.

### Who pays

The **prompt author**, not the replier. A listener leaving a voice reply has
usually never heard of Vox Pop; billing the scoring to them would mean no
creator's gate ever applied. This is the same actor `reply-ownership.ts`
resolves, and for the same reason — `viewer.isAuthor` on a reply means "is the
viewer the replier", which is the wrong person for anything the prompt owner
owns.

Resolution costs one extra Antiphony read (the thread root) plus one Firestore
read, on a path that already does several. Every ambiguity — a reply with no
thread root, an unreadable root, a missing profile — resolves to `free` and logs
loudly. Failing the other way would mean one resolution bug silently scoring
every reply in the product.

### Where it sits in the sequence

**After** the transcript checks, not at the top of the function. A post that can
never be scored must reach the same terminal state on both tiers, so that
upgrading doesn't inherit a queue of replies marked `gated` that were in fact
broken. Everything above the gate is a cheap read; the LLM call is the only
expensive thing, and it is exactly what gets skipped.

## Gated is not pending

A skipped reply is written as `aiStatus: 'gated'` — a real terminal state on
`ReplyAppEnrichmentRecordSchema`, not an absence.

Two things needed it. The sweep claims `aiStatus: 'pending'` only, so leaving
these pending would have re-read every free account's replies on every pass
forever. And on the client, "an absent field with no signal renders as a blank
where an upsell belongs": `ReplyDetailPanel` renders its Insights block only
when the AI fields exist, so a gated reply would have shown *nothing at all* —
no data, no reason, no offer. It now renders
[`FeatureUpsell`](../../apps/web/src/components/features/billing/FeatureUpsell.tsx)
in that slot.

Transcription is unaffected — it runs on Antiphony and stays free — so a gated
reply still shows its transcript. Only the scoring is withheld.

## Known gap: no backfill on upgrade

Nothing re-scores a free account's existing replies when it upgrades. The
recompute path exists — `runReplyEnrichment(postId, { force: true })` — but
nothing calls it in bulk, so an upgrading creator sees enrichment on new replies
and permanent blanks on old ones.

This is the honest cost of choosing ingest-side; the read-side design would have
revealed history instantly. Worth a backfill job before the tier is purchasable,
since the first paying customer is also the first person to notice.

## Why it's paid

Per-reply LLM inference on every reply a creator receives — cost scales with
their success, which makes it a real variable cost rather than a lever. Weaker
than `recurring_cost` (no invoice arrives if nobody replies) but stronger than
`willingness_to_pay`.

## Ties into

`enrichment.transcription` (its input, and free).

## Current state

Shipped and **gated**. The catalog test's `UNGATED_PENDING_CONSOLIDATION`
exemption for this row was removed when the gate landed, so the enforcement
assertion now checks it on every CI run.
