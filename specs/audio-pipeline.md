---
status: active
last_validated: 2026-12-11
---

# Spec: Audio Pipeline

## Overview

The audio pipeline handles the complete lifecycle of audio in Vox Pop: recording on
client devices, upload via the Hono BFF Gateway (`apps/vox-pop-api`), transcription and
waveform generation **on the Antiphony platform**, app-layer AI scoring in the BFF, and
playback. It applies to both prompts and replies, with AI scoring executing on replies.

> **Where the work happens.** Since Stream 4, the audio itself is Antiphony's: it
> content-addresses the blob, transcribes it, and derives the waveform. The BFF never
> downloads or decodes audio. What the BFF adds is *app-layer* enrichment — it reads the
> finished transcript off the post and scores that **text** with Cloudflare's Clef decision
> model on Workers AI. Read the rest of
> this document with that split in mind; several sections below used to describe a
> `functions/`-side pipeline that no longer exists.

## Pipeline Flow

```
Client Record ──► Upload via BFF ──► Antiphony blob (CID) + Antiphony Post Write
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
                                  │ (Clef on Workers AI, │
                                  │  text-in, no prose)  │
                                  └──────────┬──────────┘
                                             │
                                   sentiment, energyLevel,
                                   engagementScore
                                             │
                                    App Enrichment Update
                                  (reply_enrichments, Postgres)
```

**Not in this diagram:** denoising and silence trimming, because they run on Antiphony
rather than here (§ 2). Nor the plan gate: scoring only runs when the prompt author is on
`creator_pro` (§ 4).

## 1. Recording & Upload

### Client-Side (Mobile & Web)
- **Recording:** Client devices capture audio (`expo-audio` on mobile, the MediaRecorder API — WebM/Opus — on web).
- **Upload:** Authenticated clients `POST /api/v1/audio/upload`
  ([`audio-upload.ts`](../apps/vox-pop-api/src/adapters/inbound/rest/audio-upload.ts)). The BFF
  validates the file and brokers one hop to Antiphony, which content-addresses the bytes; the
  response is an atproto **blob ref** (`{ $type: 'blob', ref: { $link: <cid> }, … }`), not a URL.
  The BFF stores nothing on this path.
- **Anonymous embed upload:** the embed iframe uses `POST /api/v1/audio/upload-pending`
  ([`audio-upload-pending.ts`](../apps/vox-pop-api/src/adapters/inbound/rest/audio-upload-pending.ts)),
  which stages the bytes until the listener completes OTP on the prompt page and the
  authenticated `POST /replies` binds them.
- **Uploads with no user session:** `POST /api/v1/system/audio/upload`
  ([`system-audio-upload.ts`](../apps/vox-pop-api/src/adapters/inbound/rest/system-audio-upload.ts))
  is the system-auth twin of `/audio/upload`, for a caller that asserts the author as
  `authorUid` (telephony, after resolving the caller's number). `POST /api/v1/ingest/{id}`
  ([`ingest-webhook.ts`](../apps/vox-pop-api/src/adapters/inbound/rest/ingest-webhook.ts))
  lets any external phone provider push a recording into a creator's inbox with a per-webhook
  `vpwh_` token; its replies are attributed to the anonymous replier. Both take the bytes,
  never a URL to fetch, so the BFF holds no fetch-any-URL primitive and no provider
  credentials.
- **Reply audio names its parent.** Every reply lives in its prompt's private **reply space** on
  Antiphony (`audio.voxpop.space.replies/{promptRkey}`, [`organizations.md`](organizations.md) § 5),
  and Antiphony fixes a blob's visibility at its first upload. So a reply's upload sends
  `parentPostId`, and the BFF stores the audio in that space
  ([`reply-space.ts`](../apps/vox-pop-api/src/lib/reply-space.ts)); a prompt's upload sends none
  and stays public. The system upload, the inbound webhook and the pending-upload bind do the
  same. **If the space can't be had, they fail closed** with a 502 rather than store the audio
  flat: Antiphony fixes a blob's visibility at its first upload, so a flat fallback would
  publish a private reply permanently. Reply creation fails the same way.
  For an org with a linked group the space is on the group host, and the upload names it with
  `remoteSpace` instead ([`organizations.md`](organizations.md) § 5, "Remote posts"). Linking is off today.
- **Record Creation:** Client calls `POST /api/v1/replies` with the blob ref as the audio embed. The BFF forwards the canonical write to Antiphony, placed in the prompt's reply space (created lazily for prompts from before reply spaces), and performs local app-enrichment record creation. Every reply-creating path (`POST /replies`, the pending bind, telephony, the inbound webhook) goes through `createReplyOrchestrated` in [`reply-creation.ts`](../apps/vox-pop-api/src/lib/reply-creation.ts), which asks Antiphony for `processing: { transcribe: true, denoise: true }`.
- **Playback URLs for replies are signed.** A reply's `embed.url` carries a playback
  signature (`exp` + `sig`) and expires within the hour. It is a credential for the browser or
  phone that plays it, not an address: nothing stores one (the mobile inbox cache drops it).
  Prompts are flat, so their URLs are unsigned and stable.
- **The BFF reads bytes as itself, never with a playback signature.** Every server-side byte
  read (the prompt audio route, the creator download and its probes) takes the CID from
  `embed.url` and calls `dev.antiphony.audio.getAudio` with the app's own service auth
  (`fetchAntiphonyAudio` in
  [`antiphony-client.ts`](../apps/vox-pop-api/src/lib/antiphony-client.ts)). Antiphony scopes
  that read to this app's tenancy, so audio in a space and public audio are read the same way,
  and the signature in the URL is ignored.

### Storage Layout
There is no Vox Pop storage layout for canonical audio: Antiphony owns the blob, addressed by
CID. The only bytes this repo holds are staged uploads awaiting a bind (R2, see
`apps/vox-pop-api/src/adapters/outbound/r2/staged-audio-store.ts`).

## 2. Studio Audio Denoising (Voice Isolation) — **runs on Antiphony**

**Status:** Denoising is a stage of Antiphony's processing pipeline, requested per post
with `processing: { denoise: true }` on create. Every reply opts in
(`apps/vox-pop-api/src/lib/reply-creation.ts`), and any prompt may (`POST /api/v1/prompts`).
The payer's plan picks Antiphony's processing class
(`apps/vox-pop-api/src/lib/denoise-class.ts`): `premium`, ElevenLabs voice isolation, for
Creator Pro (`audio.voice-isolation`); `standard`, RNNoise, for everyone else
(`audio.noise-removal`). A reply's payer is the prompt's owner. Nothing in this repo touches
the bytes. The rest of this section is the history of the in-repo version.

Silence **trimming** is the other byte-changing stage: every prompt asks for it at create
(`trim: true`), replies do not. It is only ever requested at create. Trimming a published
prompt would change what `embed.url` plays and shift every timestamp under a link someone
already shared, which is why the transcribe-later route below never sends it.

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

## 3. Transcription — Antiphony, not the BFF

**Service:** the Antiphony platform (separate repo / `api.antiphony.dev`)

Transcription is **not** a Vox Pop concern and does not use the BFF's model. A post opts in
with `processing: { transcribe: true }` when it is created; Antiphony transcribes the blob and
exposes the result at `embed.transcript`, with `embed.processing.transcribe` moving
`pending` → `ready` (or `failed` / `skipped`).

- **Replies** always opt in, at create (§ 1, Record Creation).
- **Prompts** opt in at create since 2026-11-07 (`POST /api/v1/prompts` sends
  `transcribe: true, trim: true`). An older prompt's author can ask for one afterwards with
  `POST /api/v1/prompts/{postId}/transcribe`
  ([`prompts-transcribe.ts`](../apps/vox-pop-api/src/adapters/inbound/rest/prompts-transcribe.ts)),
  which calls Antiphony's `dev.antiphony.audio.reprocessPost` for the transcribe stage only and
  returns the stage as it stands if it is already `pending` or `ready`. The client polls
  `PromptView.transcriptStatus`.
- **Replies have no equivalent.** Replies created before the opt-in have no transcript, and
  nothing re-requests one. A backfill would use Antiphony's own `PATCH /api/v1/posts/{id}`
  with `{ processing: { transcribe: true } }`.

The BFF only *reads* the transcript. `runReplyEnrichment`
([`apps/vox-pop-api/src/lib/reply-enrichment.ts`](../apps/vox-pop-api/src/lib/reply-enrichment.ts))
flattens the timed transcript to plain text and hands it to the scorer. A post that never
opted into transcription is recorded as terminal, `aiStatus: 'skipped_too_short'` with an
`aiError` saying transcription was never requested, so the sweep stops re-reading it. A
`skipped` stage lands at the same status and a `failed` one at `error`.

Transcription is available on every tier.

## 4. AI Scoring (Clef on Workers AI)

**Service:** [`apps/vox-pop-api/src/lib/reply-scorer.ts`](../apps/vox-pop-api/src/lib/reply-scorer.ts)
**Provider:** Cloudflare Workers AI through the Worker's `AI` binding. There is no fallback provider; without the binding nothing is scored and replies stay `pending`.
**Model:** Cloudflare's Clef decision model, `@cf/cloudflare/clef-flash` by default (`CLEF_MODEL=clef` selects the 27B `@cf/cloudflare/clef`)
**API:** `env.AI.run()` with a `state` (the transcript) and typed `questions`; Clef returns a probability per option, never free text
**Input:** the transcript **text** — the scorer signature is `score(transcript: string)`. No audio is downloaded, decoded, or sent to the model.

### How It Works
1. `runReplyEnrichment` reads the post and checks `embed.processing.transcribe === 'ready'`
2. Flattens `embed.transcript` to plain text
3. Asks Clef three questions about that text:
   - **Sentiment** (`choice`): Positive / Negative / Neutral
   - **Energy Level** (`choice`): High / Low / Neutral
   - **Engagement Score** (`score`): a 10-level rubric; the weighted level index 0–9 maps to 1–10
4. Writes the three fields to the reply app-enrichment record

**Tags and summaries are not produced.** Clef is a decision model and cannot write text.
`aiSummary` and `aiLabels` stay in the record (replies scored before 2026-10-07 still carry
them) but nothing writes new ones; bringing them back means adding a generative step beside
Clef.

`transcription` is deliberately **not** written back: it is the fallback slot for when
Antiphony transcription is off, and `composeReplyViews` reads Antiphony-first, so copying
it would create two sources of truth.

### Failure Handling
A transient model failure leaves the enrichment **retryable** on purpose — the sweep
picks it up again rather than burning the reply. Each answer is parsed on its own, so one
missing or malformed answer costs that field rather than the whole enrichment; only a
response with no usable answer at all is treated as a failure.

### Gated to Creator Pro
Scoring runs only when the **prompt author** is on `creator_pro`; for anyone else the
record moves to `aiStatus: 'gated'` and the model is never called. The check sits in
`runReplyEnrichment`, immediately before the model call — see
[`docs/features/enrichment-ai-metadata.md`](../docs/features/enrichment-ai-metadata.md).
Transcription is not gated.

### Triggers: the create seam, the sweep, and Antiphony's webhook
`runReplyEnrichment` is the whole job, keyed by post id, and three things call it:

1. **The create seam** (`apps/vox-pop-api/src/lib/enrichment-queue.ts`) marks the reply
   `pending` and takes one optimistic shot, which almost always finds the transcript not ready.
2. **The sweep** (`apps/vox-pop-api/src/lib/enrichment-sweep.ts`, a Cron Trigger) re-attempts
   every `pending` record. This is the guarantee.
3. **Antiphony's webhook**, `POST /api/v1/webhooks/antiphony`
   (`apps/vox-pop-api/src/adapters/inbound/rest/antiphony-webhook.ts`). When a hosted post's
   `transcribe` stage settles, the receiver re-runs the pull for that post, so a reply is
   scored seconds after its transcript lands instead of at the next sweep. It is authenticated
   by an ES256 signature over the raw body, made with Antiphony's `#atproto` key (resolved from
   its DID document), and acknowledges before
   doing any work. Endpoint details are in `docs/system-api.md`.

**The webhook only accelerates the pull.** Delivery is at most three attempts, unordered and
never redelivered, and a stage can settle twice, so the receiver never reads the event's
`status` and keeps no record of events seen: each one causes a re-read of the post view, which
is the truth. Repeating that is safe because `runReplyEnrichment` short-circuits on a
`complete` record and otherwise re-derives its outcome from the post. A lost event costs
latency, not an enrichment; the sweep still runs.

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
`TELEPHONY_AUDIO_FUNCTION_URL`. Antiphony now serves the mp3 itself (`getAudio` with
`format: 'mp3'`; the audio route's `?format=mp3` for players such as Twilio); the
BFF reads it, after a one-byte probe confirms it is servable, in
[`lib/audio-rendition.ts`](../apps/vox-pop-api/src/lib/audio-rendition.ts).
The rendition converts webm/opus → mp3 for Twilio `<Play>` and other consumers
that cannot decode opus. Nothing here re-encodes the canonical blob, because
Antiphony content-addresses audio and changing the bytes would change the CID.

## 6. Playback

### Audio URL Priority
The web dashboard prefers enhanced audio when available
([`apps/web/src/lib/reply-audio.ts`](../apps/web/src/lib/reply-audio.ts)):
```
uri = reply.enhancedAudioUrl || reply.record.audioUrl
```
In practice this always falls through to `audioUrl` — nothing writes `enhancedAudioUrl`
today (§ 2). The preference is kept so enhancement can land without a client change. The
mobile player (`apps/mobile/src/components/AudioPlayer.tsx`, `expo-audio`) plays the
embed URL as-is.

### Waveform Visualization
`waveformPeaks` is rendered by the dashboard's prompt and reply detail panels and by the
public prompt page (`apps/public/src/components/public/PublicPrompt.tsx`); without peaks they
fall back to a plain progress display.

### Playback Hook (web)
[`apps/web/src/hooks/use-audio-playback.ts`](../apps/web/src/hooks/use-audio-playback.ts)
reuses one `HTMLAudioElement` for a whole reply list and guards against stale `ended` /
`error` events from a row the user already switched away from.

## 7. Document Fields

### Canonical: the Antiphony post

Audio and its derived playback assets belong to the canonical post, not to app data.
The BFF composes them onto the view — see `antiphony-view-adapter.ts`.

| View field | Type | Source | Description |
| :--- | :--- | :--- | :--- |
| `audioUrl` | string | Antiphony `embed.url` | Audio download URL |
| `waveformPeaks` | number[]? | Antiphony `embed.waveform` | Normalized amplitude values (0–1) |
| `audioDurationSec` | number? | Antiphony `embed.durationMs` | Duration, seconds |
| `enhancedAudioUrl` | string? | — | Reserved for denoising; **nothing writes it** (§ 2) |
| `enhancedStoragePath` | string? | — | Reserved for denoising; **nothing writes it** (§ 2) |

### App enrichment: the `reply_enrichments` table (Postgres, keyed by post id)

Tier-2 derived state owned by Vox Pop, lifted into the reply view for the author only.

| Field | Type | Source | Description |
| :--- | :--- | :--- | :--- |
| `sentiment` | enum? | Clef (scorer) | Positive / Negative / Neutral |
| `energyLevel` | enum? | Clef (scorer) | High / Low / Neutral |
| `engagementScore` | number? | Clef (scorer) | 1–10 |
| `aiLabels` | string[]? | — (legacy) | Descriptive tags. **Nothing writes it** since 2026-10-07; replies scored earlier keep theirs |
| `aiSummary` | string? | — (legacy) | Brief text summary. **Nothing writes it** since 2026-10-07; replies scored earlier keep theirs |
| `transcription` | string? | — | Fallback slot only; **deliberately not written** while Antiphony transcription is on (§ 4) |
| `aiStatus` | enum | Pipeline | `pending` → `complete` / `error` / `skipped_too_short` / `gated` |
| `aiError` | string? | Pipeline | Error message if failed |

## 8. Secrets & Configuration

| Var | Service | Required For |
|--------|---------|--------------|
| `AI` (binding) | `apps/vox-pop-api` (Worker) | AI scoring via Clef on Workers AI. Declared in `wrangler.jsonc`; no secret needed. Without it, enrichment is skipped, not failed |
| `CLEF_MODEL` | `apps/vox-pop-api` (Worker) | Optional: `clef-flash` (default) or `clef` |
| `ANTIPHONY_SERVICE_PUBLIC_KEY` | `apps/vox-pop-api` (optional) | Pins the P-256 Multikey that verifies Antiphony's webhooks (§ 4, Triggers). Unset, it is read from Antiphony's `/.well-known/did.json`; unresolvable, the receiver answers `503` and enrichment falls back to the sweep alone. `ANTIPHONY_WEBHOOK_SECRET` is no longer read |

`ELEVENLABS_API_KEY` is **no longer a secret here** — it went with the voice-isolation
service in 2026-07, and its last scratch script was deleted with `functions/` on 2026-08-15.
There is no provider API key for scoring either: Clef runs inside Cloudflare.

## 9. Error Handling & Idempotency

- The sweep is the delivery guarantee, not an optimization: enrichment enqueued at the create seam almost always finds the transcript `pending`, so the sweep is what actually scores replies. See the header of `enrichment-sweep.ts`.
- `aiStatus` guards re-processing — an enrichment already `complete` is not rescored.
- A post that never opted into transcription terminates at `skipped_too_short` (with an `aiError` saying why) rather than retrying forever; a backfill would reopen it by requesting the stage and resetting it to `pending`.
- **`gated` is a terminal state, not a failure.** When the prompt author is not `creator_pro`, scoring is skipped before the model call and the record lands at `gated` (see `docs/features/enrichment-ai-metadata.md`). Terminal because the sweep claims `pending` only, so a free account's replies cost one visit each rather than one per pass forever — and because the client must be able to tell "not on your plan" from "still processing". Recoverable via `runReplyEnrichment(postId, { force: true })`; **no bulk backfill runs on upgrade yet.**
- A transient model failure stays **retryable** so the next sweep pass picks it up.
- Each Clef answer is parsed on its own: a missing or malformed answer costs that field, not the enrichment.
- Denoise, transcription and waveform run on Antiphony as independent stages; BFF scoring depends only on the transcript.
