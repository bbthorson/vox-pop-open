# Spec: Audio Pipeline

---
status: active
last_validated: 2026-08-11
---

## Overview

The audio pipeline handles the complete lifecycle of audio in Vox Pop: recording on
client devices, upload via the Hono BFF Gateway (`apps/vox-pop-api`), transcription and
waveform generation **on the Antiphony platform**, app-layer AI scoring in the BFF, and
playback. It applies to both prompts and replies, with AI scoring executing on replies.

> **Where the work happens.** Since Stream 4, the audio itself is Antiphony's: it
> content-addresses the blob, transcribes it, and derives the waveform. The BFF never
> downloads or decodes audio. What the BFF adds is *app-layer* enrichment — it reads the
> finished transcript off the post and scores that **text** with Gemini. Read the rest of
> this document with that split in mind; several sections below used to describe a
> `functions/`-side pipeline that no longer exists.

## Pipeline Flow

```
Client Record ──► Upload via BFF ──► Storage Bucket + Antiphony Post Write
                                             │
                                  ┌──────────┴──────────┐
                                  │  Antiphony pipeline  │
                                  │  (separate platform) │
                                  ├──────────┬───────────┤
                             transcript      │      waveform
                        (embed.transcript)    │   (embed.waveform)
                                  └──────────┬───────────┘
                                             │
                                    processing.transcribe
                                        = 'ready'
                                             │
                                  ┌──────────┴──────────┐
                                  │   Hono BFF sweep     │
                                  │ (enrichment-sweep)   │
                                  │  polls for 'ready'   │
                                  └──────────┬──────────┘
                                             │
                                    transcript TEXT only
                                             │
                                  ┌──────────┴──────────┐
                                  │   reply-scorer.ts    │
                                  │ (Gemini 3.1 Flash    │
                                  │      Lite, text-in)  │
                                  └──────────┬──────────┘
                                             │
                                   sentiment, energyLevel,
                                   engagementScore, tags[],
                                   summary
                                             │
                                    App Enrichment Update
                                (enrichments/replies/items/{id})
```

**Not in this diagram:** denoising, because it runs on Antiphony rather than here (§ 2).
Every reply is scored the same way today regardless of the author's plan.

## 1. Recording & Upload

### Client-Side (Mobile & Web)
- **Recording:** Client devices capture audio in WebM/Opus format (using `expo-av` on Mobile, and the MediaRecorder API on Web).
- **Handoff:** Clients request an upload slot from the Hono BFF via `POST /api/v1/audio/upload-pending` to get signed storage paths and metadata.
- **Upload:** Clients upload audio blobs directly to designated storage paths `replies/{promptId}/{userId}_{timestamp}.webm`.
- **Record Creation:** Client calls `POST /api/v1/replies` on the BFF. The BFF forwards the canonical write to Antiphony, and performs local app-enrichment record creation.

### Storage Layout
```
Storage
  replies/
    {promptId}/
      {userId}_{timestamp}.webm              # Original recording
      {userId}_{timestamp}_enhanced.webm      # Denoised version (paid tiers only)
```

## 2. Studio Audio Denoising (Voice Isolation) — **runs on Antiphony**

**Status:** Denoising is a stage of Antiphony's processing pipeline, requested per post
with `processing: { denoise: true }` on create. Every reply opts in
(`apps/vox-pop-api/src/lib/reply-creation.ts`, all tiers); prompts opt in only for Creator
Pro accounts (`POST /api/v1/prompts`, `audio.voice-isolation`). Nothing in this repo
touches the bytes. The rest of this section is the history of the in-repo version.

The original implementation (`functions/src/services/voiceIsolationService.ts`, ElevenLabs
Audio Isolation, gated on `VOICE_ISOLATION_TIERS`) was **deleted on 2026-07-21** along with
the rest of the dead Firestore-trigger cluster. Nothing replaced it. `reply-enrichment.ts`
does not touch audio — it reads a transcript and calls the scorer.

What survives is the *shape* the feature would fill: `enhancedAudioUrl` and
`enhancedStoragePath` are still defined on the view schema
([`packages/shared/types/views.ts`](../packages/shared/types/views.ts)), and
`apps/web/src/lib/reply-audio.ts` still prefers `enhancedAudioUrl` for playback when
present. **Nothing writes either field.** They are a landing pad, not a live path.

When reply-audio enhancement is built, it attaches to the BFF `runReplyEnrichment` path
(or to Antiphony's pipeline, if the enhancement belongs to the canonical blob) — not to a
`functions/` trigger. It is slated to be a `creator_pro` feature; see
[`docs/features/audio-voice-isolation.md`](../docs/features/audio-voice-isolation.md).

## 3. Transcription — Antiphony, not Gemini

**Service:** the Antiphony platform (separate repo / `api.antiphony.dev`)

Transcription is **not** a Vox Pop concern and does not use Gemini. A post opts in via
`PATCH /api/v1/posts/{id}` with `{ processing: { transcribe: true } }`; Antiphony
transcribes the blob and exposes the result at `embed.transcript`, with
`embed.processing.transcribe` moving `pending` → `ready`.

The BFF only *reads* that. `runReplyEnrichment`
([`apps/vox-pop-api/src/lib/reply-enrichment.ts`](../apps/vox-pop-api/src/lib/reply-enrichment.ts))
flattens the timed transcript to plain text and hands it to the scorer. A post that never
opted into transcription terminates with `aiError`, because there is nothing to score.

Transcription is available on every tier.

## 4. AI Scoring (Workers AI, Gemini fallback)

**Service:** [`apps/vox-pop-api/src/lib/reply-scorer.ts`](../apps/vox-pop-api/src/lib/reply-scorer.ts)
**Provider:** Cloudflare Workers AI through the Worker's `AI` binding when it is bound; Gemini when only `GEMINI_API_KEY` is set. `REPLY_SCORER` (`workers-ai` | `gemini`) forces one.
**Model:** `@cf/google/gemma-4-26b-a4b-it` (override `WORKERS_AI_MODEL`); Gemini fallback `gemini-3.1-flash-lite` (override `GEMINI_MODEL`)
**API:** `env.AI.run()` in JSON mode; Google GenAI SDK (`@google/genai`) for the fallback
**Input:** the transcript **text** — the scorer signature is `score(transcript: string)`. No audio is downloaded, decoded, or sent to the model.

### How It Works
1. `runReplyEnrichment` reads the post and checks `embed.processing.transcribe === 'ready'`
2. Flattens `embed.transcript` to plain text
3. Sends that text to the active scorer with a structured JSON prompt requesting:
   - **Sentiment:** Positive / Negative / Neutral
   - **Energy Level:** High / Low / Neutral
   - **Engagement Score:** 1–10, clamped
   - **Tags:** array of descriptive labels
   - **Summary:** brief text summary, length-capped
4. Parses the response and writes the fields to the reply app-enrichment record
5. Writes `summary` → `aiSummary`

`transcription` is deliberately **not** written back: it is the fallback slot for when
Antiphony transcription is off, and `composeReplyViews` reads Antiphony-first, so copying
it would create two sources of truth.

### Failure Handling
A transient Gemini failure leaves the enrichment **retryable** on purpose — the sweep
picks it up again rather than burning the reply. Every scored field is `.optional().catch()`
in the response schema, so a partial or malformed model response degrades to missing
fields instead of failing the whole enrichment.

### Ungated today
Every field above is computed for every reply regardless of the author's plan. The
`creator_pro` gate on the premium metadata is **planned, not built** — see
[`docs/features/enrichment-ai-metadata.md`](../docs/features/enrichment-ai-metadata.md),
which also holds the open decision about *where* it attaches.

## 5. Waveform Generation — Antiphony

Waveform peaks are derived by **Antiphony** and arrive on the post at `embed.waveform`.
`normalizeWaveform` in
[`packages/bff-client/antiphony-view-adapter.ts`](../packages/bff-client/antiphony-view-adapter.ts)
maps them onto the view as `waveformPeaks`.

There is no `functions/src/services/waveformService.ts` — that file went with the trigger
cluster, and **`functions/` itself is gone** (2026-08-15, Phase A step 3 of
[`specs/future/cloudflare-migration.md`](future/cloudflare-migration.md)). The
transcoder that was its last inhabitant moved to its own Cloud Run service,
`apps/audio-rendition` — and **that is gone too** (2026-08-19/20, #914), along
with `AUDIO_RENDITION_FUNCTION_URL` and telephony's
`TELEPHONY_AUDIO_FUNCTION_URL`. Antiphony now serves the mp3 itself from its
audio route's `?format=mp3`; the BFF only *names* the rendition URL and confirms
it is servable, in
[`lib/audio-rendition.ts`](../apps/vox-pop-api/src/lib/audio-rendition.ts).
The rendition converts webm/opus → mp3 for Twilio `<Play>` and other consumers
that cannot decode opus. Nothing here re-encodes the canonical blob, because
Antiphony content-addresses audio and changing the bytes would change the CID.

## 6. Playback

### Audio URL Priority
Both web and mobile clients prefer enhanced audio when available:
```
uri = reply.record.enhancedAudioUrl || reply.record.audioUrl
```
In practice this always falls through to `audioUrl` — nothing writes `enhancedAudioUrl`
today (§ 2). The preference is kept so enhancement can land without a client change.

### Waveform Visualization
- **With peaks:** `PlaybackWaveform` component renders horizontal bars proportional to peak values, colored by playback progress. Supports tap-to-seek.
- **Without peaks:** Falls back to a simple progress bar.

### Playback Hook (`useAudioPlayback`)
- Lazy-loads `expo-av` Sound on first play
- Tracks position, duration, and playing state
- Supports `seekTo(ms)` for waveform tap-to-seek
- Auto-cleans up on unmount or URI change
- Calls `onPlaybackComplete` when playback finishes (used to mark replies as read)

## 7. Document Fields

### Canonical: the Antiphony post

Audio and its derived playback assets belong to the canonical post, not to Firestore.
The BFF composes them onto the view — see `antiphony-view-adapter.ts`.

| View field | Type | Source | Description |
| :--- | :--- | :--- | :--- |
| `audioUrl` | string | Antiphony `embed.url` | Audio download URL |
| `waveformPeaks` | number[]? | Antiphony `embed.waveform` | Normalized amplitude values (0–1) |
| `audioDurationSec` | number? | Antiphony `embed.durationMs` | Duration, seconds |
| `enhancedAudioUrl` | string? | — | Reserved for denoising; **nothing writes it** (§ 2) |
| `enhancedStoragePath` | string? | — | Reserved for denoising; **nothing writes it** (§ 2) |

### App enrichment: `enrichments/replies/items/{postId}`

Tier-2 derived state owned by Vox Pop, lifted into the reply view for the author only.

| Field | Type | Source | Description |
| :--- | :--- | :--- | :--- |
| `sentiment` | enum? | Gemini (scorer) | Positive / Negative / Neutral |
| `energyLevel` | enum? | Gemini (scorer) | High / Low / Neutral |
| `engagementScore` | number? | Gemini (scorer) | 1–10, clamped |
| `aiLabels` | string[]? | Gemini (scorer) | Descriptive tags |
| `aiSummary` | string? | Gemini (scorer) | Brief text summary |
| `transcription` | string? | — | Fallback slot only; **deliberately not written** while Antiphony transcription is on (§ 4) |
| `aiStatus` | enum | Pipeline | `pending` → `complete` / `error` / `skipped_too_short` / `gated` |
| `aiError` | string? | Pipeline | Error message if failed |

## 8. Secrets & Configuration

| Var | Service | Required For |
|--------|---------|--------------|
| `AI` (binding) | `apps/vox-pop-api` (Worker) | AI scoring via Workers AI. Declared in `wrangler.jsonc`; no secret needed |
| `WORKERS_AI_MODEL` | `apps/vox-pop-api` (Worker) | Optional model override (default `@cf/google/gemma-4-26b-a4b-it`) |
| `REPLY_SCORER` | `apps/vox-pop-api` (Worker) | Optional: `workers-ai` or `gemini` to force a provider |
| `GEMINI_API_KEY` | `apps/vox-pop-api` (Worker) | Fallback AI scoring. With neither this nor the binding, enrichment is skipped, not failed |
| `GEMINI_MODEL` | `apps/vox-pop-api` (Worker) | Optional Gemini model override (default `gemini-3.1-flash-lite`) |

`ELEVENLABS_API_KEY` is **no longer a runtime secret** — it went with the voice-isolation
service in 2026-07. It survives only in `functions/scripts/test-voice-isolation.ts`, a
manual scratch script.

## 9. Error Handling & Idempotency

- The sweep is the delivery guarantee, not an optimization: enrichment enqueued at the create seam almost always finds the transcript `pending`, so the sweep is what actually scores replies. See the header of `enrichment-sweep.ts`.
- `aiStatus` guards re-processing — an enrichment already `complete` is not rescored.
- A post that never opted into transcription terminates with `aiError` rather than retrying forever.
- **`gated` is a terminal state, not a failure.** When the prompt author is not `creator_pro`, scoring is skipped before the Gemini call and the record lands at `gated` (see `docs/features/enrichment-ai-metadata.md`). Terminal because the sweep claims `pending` only, so a free account's replies cost one visit each rather than one per pass forever — and because the client must be able to tell "not on your plan" from "still processing". Recoverable via `runReplyEnrichment(postId, { force: true })`; **no bulk backfill runs on upgrade yet.**
- A transient Gemini failure stays **retryable** so the next sweep pass picks it up.
- Individual malformed score fields degrade to missing (`.optional().catch()`) instead of failing the enrichment.
- All three steps (voice isolation, AI enrichment, waveform) are independent — partial failures don't cascade.
