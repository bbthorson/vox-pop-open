---
status: active
last_validated: 2026-09-24
---

# Studio-quality audio denoising

Strips background noise and room echo from a prompt's audio, so a question
recorded in a car sounds closer to one recorded in a booth.

**Catalog entry:** `audio.voice-isolation` · **Creator Pro** · rationale: `compute_cost`

## Where it runs

On Antiphony, not here. Denoise is a stage of Antiphony's processing pipeline,
requested per post with `processing: { denoise: true }` on create. Antiphony
writes the processed variant and reports the stage on `embed.processing`. This
repo never touches the bytes.

## What is gated, and what isn't

| Post | Denoise | Who pays |
| :--- | :--- | :--- |
| **Prompt** | Opt-in, **Creator Pro** | the creator |
| **Reply** | Always on, every tier | Vox Pop |

**Prompts** — `POST /api/v1/prompts`
([`prompts.ts`](../../apps/vox-pop-api/src/adapters/inbound/rest/prompts.ts))
accepts `processing.denoise` and, when it is set, runs `checkCreatorPro()`
([`require-tier.ts`](../../apps/vox-pop-api/src/middleware/require-tier.ts))
before the Antiphony write. A free account gets `TierRequiredError` with
`feature: 'audio.voice-isolation'`. Prompt creation itself stays free by policy,
so the gate is on the opt-in, not on the route. The request schema only accepts
`denoise`; other Antiphony stages are a 400, not a silently forwarded spend.

**Replies** — [`reply-creation.ts`](../../apps/vox-pop-api/src/lib/reply-creation.ts)
opts every reply into denoise regardless of anyone's tier. Replies are Vox
Pop-owned audience content, their author (often a phone caller) can never be
the one paying, and 8kHz telephony audio is what needs denoising most.

## Client

[`CreatePromptForm`](../../apps/web/src/components/features/prompt/CreatePromptForm.tsx)
shows a "Remove background noise" toggle to Creator Pro accounts
(`useViewerTier`) and the shared `FeatureUpsell` to everyone else. A
submit-time `TIER_REQUIRED` (a plan lapsing mid-session) unticks the toggle and
swaps in the upsell rather than showing an error.

## History

The ElevenLabs-backed implementation (`functions/src/services/voiceIsolationService.ts`)
and its gate, which checked the *prompt author's* tier, were deleted on
2026-07-21 with the dead Firestore-trigger cluster. The `enhancedAudioUrl` /
`enhancedStoragePath` fields on `ReplyEnrichmentRecordSchema` are left over from
it and nothing writes them.

## Next

This tier is also meant to carry the "own your DID" upgrade: accounts get an
Antiphony-minted DID by default and claiming it as their own is paid. That part
waits on Antiphony's DID minting.

## Ties into

`enrichment.transcription` (the same Antiphony processing pipeline).
