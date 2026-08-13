---
status: draft
last_validated: 2026-08-13
---

# Studio-quality audio denoising

Strips background noise and room echo from a reply's audio, so a voicemail
recorded in a car sounds closer to one recorded in a booth.

**Catalog entry:** `audio.voice-isolation` · **Creator Pro (intended)** · rationale: `compute_cost`

## Current state: nothing exists

This is the only paid catalog entry with **no implementation at all**, and the
row is kept precisely so that stays visible.

The ElevenLabs-backed implementation (`functions/src/services/voiceIsolationService.ts`)
and its gate — `VOICE_ISOLATION_TIERS = new Set(["creator_pro"])`, which checked
the *prompt author's* tier — were deleted on 2026-07-21 along with the rest of
the dead Firestore-trigger cluster, once reply audio processing moved to
Antiphony's enrichment pipeline. Nothing replaced them.

What survives is the shape of the hole:

- `enhancedAudioUrl` and `enhancedStoragePath` are still on
  `ReplyEnrichmentRecordSchema` ([`records.ts`](../../packages/shared/types/records.ts))
- `ReplyViewPublicSchema` still keeps `enhancedAudioUrl` public and strips
  `enhancedStoragePath` ([`views.ts`](../../packages/shared/types/views.ts))
- `apps/web`'s audio player still *prefers* `enhancedAudioUrl` when present

So the read path is wired end to end for a field nothing writes.

## Where it would attach

[`reply-enrichment.ts`](../../apps/vox-pop-api/src/lib/reply-enrichment.ts) — the
BFF `runReplyEnrichment` path, **not** a `functions/` trigger. That cluster is
gone and is not coming back; enrichment is pull-first with a reconciliation
sweep, because delivery-based enrichment silently drops work.

## Why it would be paid

Per-second audio processing through a third-party API on every reply. Same
variable-cost shape as [`enrichment.ai-metadata`](enrichment-ai-metadata.md), and
it would face the same ingest-side vs. read-side question — except here
read-side gating is not even available, because denoising produces a new audio
artifact rather than a field you can withhold.

**The gate cannot precede the feature.** Do not add a tier check to a code path
that does not run.

## Ties into

`enrichment.transcription` (shares the enrichment pipeline).
