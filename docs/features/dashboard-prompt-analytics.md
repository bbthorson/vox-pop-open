---
status: active
last_validated: 2026-08-13
---

# Advanced analytics

Per-prompt engagement metrics and listener insights on the creator dashboard.

**Catalog entry:** `dashboard.prompt-analytics` · **Creator Pro (intended)** · rationale: `willingness_to_pay`

## Where it's accessed

[`PromptsTab.tsx`](../../apps/web/src/components/features/dashboard/PromptsTab.tsx),
reached from the tab nav in
[`navigation.ts`](../../apps/web/src/config/navigation.ts).

> Renamed from `PerformanceTab.tsx` in `01b7cae4`. The old path outlived the
> rename in `docs/feature-gates.md` and was still being cited in August 2026 — a
> small illustration of why the catalog's paths are now existence-checked.

## The gate — planned

When the consolidation pass runs: render an upsell card when
`tier !== 'creator_pro'`. **The nav entry stays visible** — discovery is the
point of a gate that exists to sell something; hiding it would make the feature
invisible to exactly the people meant to buy it.

## ⚠️ Why this one is flagged

This is the **only** entry in the catalog resting on `willingness_to_pay` rather
than a cost. That is recorded deliberately rather than dressed up, because gates
of this kind are the ones that get moved:

- [`prompts.live-limit`](../features.yaml) was the last `willingness_to_pay`
  gate. It was never built and has now been formally superseded.
- Everything else paid — phone ingress, denoising, AI metadata — has a bill
  behind it.

Nothing about serving an analytics panel costs more for one creator than
another. The argument for gating it is that it's valuable to people running a
show seriously, which is a real product argument but a fragile pricing one.
**Worth re-deciding before the consolidation pass**, rather than building the
gate on autopilot because the row exists.

## Ties into

`prompts.authoring` (the data it reports on).

## Current state

Shipped **ungated**. The catalog test carries an explicit exemption for this row.
