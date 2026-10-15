---
status: active
last_validated: 2026-10-04
---

# Prompt analytics

Per-prompt metrics on the creator dashboard: reply count, average engagement
score, and a sentiment breakdown.

**Catalog entry:** `dashboard.prompt-analytics` · **Free** · no gate

## Where it's accessed

[`PromptsTab.tsx`](../../apps/web/src/components/features/dashboard/PromptsTab.tsx),
rendered by
[`PromptDetailPanel.tsx`](../../apps/web/src/components/features/dashboard/panels/PromptDetailPanel.tsx).

> Renamed from `PerformanceTab.tsx` in `01b7cae4`. The old path outlived the
> rename in `docs/feature-gates.md` and was still being cited in August 2026 — a
> small illustration of why the catalog's paths are now existence-checked.

## The gate that was dropped (2026-08-13)

This row spent its whole life as the catalog's **only** `willingness_to_pay`
gate, flagged in its own doc as the weakest in the set and explicitly marked
"worth re-deciding before the consolidation pass". It was re-decided, and
dropped.

The reason it was weak is that **"advanced analytics" was never one feature.**
Open `PromptDetailPanel` and the panel splits cleanly in two:

| Metric | Where the number comes from | Marginal cost |
| :--- | :--- | :--- |
| **Replies** | `prompt.replyCount` — a counter incremented on write | None |
| **Avg engagement** | `prompt.analytics.avgEngagementScore` — mean of per-reply LLM scores | Per-reply inference |
| **Sentiment** | `prompt.analytics.sentimentBreakdown` — tally of per-reply LLM labels | Per-reply inference |

The first row costs nothing extra to serve — it is a field we already store,
read on a page we already render. Gating it would have been the same argument
that killed [`prompts.live-limit`](../features.yaml): charging for something
with no bill behind it.

The other two rows are not analytics at all. They are
[`enrichment.ai-metadata`](enrichment-ai-metadata.md) *projected onto a second
surface* — the identical numbers `ReplyListItem` shows per reply, aggregated per
prompt. They have a real `compute_cost` rationale, and they are gated **at the
enrichment**, not here.

So the split is: **counts free for everyone, AI-derived signals ride the
enrichment gate.** One gate, at the point of spend, surfaced in two places.
That leaves every remaining paid entry in the catalog backed by an actual
invoice, which was the stated bar in
[`docs/feature-gates.md`](../feature-gates.md).

## What a free account sees

Because the enrichment gate is **ingest-side**, a free account's replies are
never scored — so `avgEngagementScore` and `sentimentBreakdown` are simply
absent, exactly as they are for a paid account whose enrichment hasn't finished
yet.

Those two states must not render the same. "No sentiment data yet. Replies are
scored when AI enrichment completes" is true of a pending reply and a lie to a
free account, where nothing is coming. `PromptView.analytics.enrichment`
(`{ scored, pending, gated }`, counted from each reply's `aiStatus`) carries
the distinction, `engagementState` in `packages/shared/types/prompt-performance.ts`
turns it into a state, and the panel renders the shared `FeatureUpsell` for the
gated case and the pending copy only while replies are actually pending.

## Ties into

`prompts.authoring` (the data it reports on), `enrichment.ai-metadata` (the
source of its two paid metrics, and where they are gated).

## How the numbers are made

The BFF aggregates them on read from `reply_enrichments`, grouped by the reply's
thread root (`root_post_id`, migration 0011), and sends them on the author's own
prompt reads only. Every scored reply counts, including ones the owner archived
in the inbox. Replies written before 0011 count once
`apps/vox-pop-api/scripts/backfill-reply-roots.ts` has run.

## Current state

Shipped and free. No entry in `FeatureIdSchema` — it names no gate, so no code
needs to name it.
