---
status: active
last_validated: 2026-12-22
---

# Voice isolation

ElevenLabs voice isolation in place of standard noise removal, so a question
recorded in a car sounds closer to one recorded in a booth. Noise removal itself
(`audio.noise-removal`, RNNoise) is free on every plan; this is the paid
denoiser.

**Catalog entry:** `audio.voice-isolation` · **Creator Pro** · rationale: `compute_cost`

## Where it runs

On Antiphony, not here. Denoise is a stage of Antiphony's processing pipeline,
requested per post with `processing: { denoise: true }` on create, plus a
**processing class** that picks the denoiser: `standard` (RNNoise) or `premium`
(ElevenLabs). Antiphony writes the processed variant and reports the stage on
`embed.processing`. This repo never touches the bytes.

## Who gets which

The class follows whoever pays for the audio:
[`denoise-class.ts`](../../apps/vox-pop-api/src/lib/denoise-class.ts) sends
`premium` for a `creator_pro` payer and `standard` for anyone else, a missing
profile or a failed read included.

| Post | Denoise | Payer, whose plan picks the class |
| :--- | :--- | :--- |
| **Prompt** | Opt-in, every plan | the creator |
| **Org prompt** | Opt-in, every plan | the org (`OrganizationRecord.tier`; all `free` today) |
| **Reply** | Always on | the prompt's owner, or its org |

**Prompts.** `POST /api/v1/prompts`
([`prompts.ts`](../../apps/vox-pop-api/src/adapters/inbound/rest/prompts.ts))
accepts `processing.denoise` from any account and adds the class. Until
2026-12-22 it refused a free account with `TierRequiredError`; it no longer
refuses. The request schema only accepts `denoise`, so a client can name neither
another stage nor a class.

**Replies.** [`reply-creation.ts`](../../apps/vox-pop-api/src/lib/reply-creation.ts)
opts every reply into denoise. Its author is an audience member (often a phone
caller on an 8kHz line) who can never be the payer, so the class follows the
prompt owner's plan. A Creator Pro account's replies are isolated; a Hobby
account's get RNNoise.

A clip ElevenLabs cannot take (under 4.6 seconds) is denoised by RNNoise even on
`premium`: Antiphony falls through for input a provider refuses, never for a
failed call. If the platform cannot serve the class at all, it refuses the write
with `PROCESSING_CLASS_UNAVAILABLE` rather than quietly downgrading.

## Client

[`CreatePromptForm`](../../apps/web/src/components/features/prompt/CreatePromptForm.tsx)
and the mobile composer show the "Remove background noise" toggle on every
plan. The tier (`useViewerTier`) only changes its caption, and adds the shared
`FeatureUpsell` for voice isolation under it for non-Creator Pro accounts.

## History

The ElevenLabs-backed implementation (`functions/src/services/voiceIsolationService.ts`)
and its gate, which checked the *prompt author's* tier, were deleted on
2026-07-21 with the dead Firestore-trigger cluster. The `enhancedAudioUrl` /
`enhancedStoragePath` fields on `ReplyEnrichmentRecordSchema` are left over from
it and nothing writes them.

## Next

This tier was also meant to carry an "own your DID" upgrade, on the assumption
that Antiphony would mint a DID per account. It won't (2026-11-01): creators sign
in with their own AT Protocol accounts, personal prompts sit under Vox Pop's app
DID, and an org's DID is minted by its group host. What survives is claiming an
**org's** DID as a paid upgrade, still undecided
([`specs/organizations.md`](../../specs/organizations.md) § 5 and § 10, question 3).

## Ties into

`audio.noise-removal` (the free denoiser this replaces for Creator Pro) and
`enrichment.transcription` (the same Antiphony processing pipeline).
