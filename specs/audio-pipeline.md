# Spec: Audio Pipeline

---
status: active
last_validated: 2026-07-16
---

## Overview

The audio pipeline handles the complete lifecycle of audio in Vox Pop: recording on client devices, upload via the Hono BFF Gateway (`apps/vox-pop-api`) to Firebase Storage, voice isolation (denoising), AI transcription/analysis, waveform generation, and playback. This pipeline applies to both prompts and replies, with AI enrichment executing on replies.

## Pipeline Flow

```
Client Record ──► Upload via BFF ──► Storage Bucket + Firestore Record
                                             │
                                     ┌───────┴───────┐
                                     │  Cloud Trigger │
                                     │ (onReplyCreated)│
                                     └───────┬───────┘
                                             │
                                    ┌────────┴────────┐
                                    │ Check Author Tier │
                                    └────────┬────────┘
                                             │
                              ┌─────────────┴───────┐
                          Paid Tier             Free Tier
                              │                     │
                    ┌─────────┴─────────┐           │
                    │ Voice Isolation    │           │
                    │ (ElevenLabs)       │           │
                    └─────────┬─────────┘           │
                              │                     │
                    Enhanced audio URL              │
                    stored on document              │
                              │                     │
                              └──────────┬──────────┘
                                         │
                             ┌───────────┴───────────┐
                             │     Run in Parallel   │
                             ├──────────┬────────────┤
                       AI Enrichment    │    Waveform Peaks
                       (Gemini 2.5)     │    (ffmpeg + PCM)
                             │          │          │
                             ▼          │          ▼
                       transcription    │    waveformPeaks[]
                       sentiment        │
                       energyLevel      │
                       engagementScore  │
                       tags[]           │
                       summary          │
                             │          │          │
                             └──────────┴──────────┘
                                        │
                               Firestore Update
                           (Dual write: Enrichment)
```

## 1. Recording & Upload

### Client-Side (Mobile & Web)
- **Recording:** Client devices capture audio in WebM/Opus format (using `expo-av` on Mobile, and the MediaRecorder API on Web).
- **Handoff:** Clients request an upload slot from the Hono BFF via `POST /api/v1/audio/upload-pending` to get signed storage paths and metadata.
- **Upload:** Clients upload audio blobs directly to the designated Firebase Storage path `replies/{promptId}/{userId}_{timestamp}.webm`.
- **Record Creation:** Client calls `POST /api/v1/replies` on the BFF. The BFF forwards the canonical write to Antiphony, and performs a local write to the Firestore `replies` collection (which triggers the Firebase Cloud Functions pipeline).

### Storage Layout
```
Firebase Storage
  replies/
    {promptId}/
      {userId}_{timestamp}.webm              # Original recording
      {userId}_{timestamp}_enhanced.webm      # Denoised version (paid tiers only)
```

## 2. Voice Isolation (ElevenLabs)

**Service:** `functions/src/services/voiceIsolationService.ts`
**API:** ElevenLabs Audio Isolation (`POST /v1/audio-isolation`)
**Gating:** Only runs for paid tiers (`creator_pro` and above)
**Cost:** Charged per minute of audio processed by ElevenLabs

### How It Works
1. Downloads original audio from Firebase Storage
2. Sends audio blob to ElevenLabs `audioIsolation.convert()` via the official SDK
3. Reads the response stream into a buffer
4. Uploads enhanced audio alongside the original (same path with `_enhanced` suffix)
5. Generates a signed URL for the enhanced file
6. Stores `enhancedAudioUrl` and `enhancedStoragePath` on the reply document

### Failure Handling
Voice isolation failure is **non-fatal**. If it fails, the pipeline continues with the original audio for transcription. The reply still gets transcribed and scored — it just won't have denoised audio.

### Tier Gating
The trigger looks up the prompt author's tier:
```
reply.promptId → prompts/{id}.authorId → users/{id}.tier
```
Only tiers in `VOICE_ISOLATION_TIERS` (currently `creator_pro`) trigger voice isolation. This pattern ensures external API costs are only incurred for paying users.

## 3. AI Enrichment (Gemini)

**Service:** `functions/src/services/aiService.ts`
**Model:** Gemini 2.5 Flash (`gemini-2.5-flash`)
**API:** Google GenAI SDK (`@google/genai`)

### How It Works
1. Downloads audio from Storage (uses enhanced audio if voice isolation succeeded)
2. Encodes as base64 inline data
3. Sends to Gemini with a structured JSON prompt requesting:
   - **Transcription:** Full text of the audio
   - **Sentiment:** Positive / Negative / Neutral
   - **Energy Level:** High / Low
   - **Engagement Score:** 1-10 numeric rating
   - **Tags:** Array of descriptive labels
   - **Summary:** Brief text summary
4. Parses JSON response and writes fields to the reply document
5. Also writes `summary` → `notes` field (auto-populates author notes)

### Response Format
Gemini is instructed to return `application/json` via `responseMimeType`. The response is parsed directly into `AIAnalysisResult`.

### Prompt vs Reply Analysis
The prompt varies slightly based on whether the audio is a reply or a prompt:
- **Reply:** Full analysis with sentiment, energy, engagement score, tags, summary
- **Prompt:** Only transcription, tags, and summary (no sentiment/engagement scoring)

## 4. Waveform Generation

**Service:** `functions/src/services/waveformService.ts`
**Tool:** `ffmpeg` (pre-installed in Cloud Functions runtime)

### How It Works
1. Downloads original audio from Storage to a temp file
2. Uses ffmpeg to decode to raw 16-bit PCM mono at 8kHz
3. Divides PCM samples into 200 bins
4. Computes RMS (root mean square) amplitude per bin
5. Normalizes values to 0.0–1.0 range
6. Stores as `waveformPeaks` array on the reply document

### Why Original Audio
Waveform is always computed from the **original** audio (not enhanced), because the waveform should represent what the listener actually recorded. Enhanced audio may have different amplitude characteristics after noise removal.

## 5. Playback

### Audio URL Priority
Both web and mobile clients prefer enhanced audio when available:
```
uri = reply.record.enhancedAudioUrl || reply.record.audioUrl
```

### Waveform Visualization
- **With peaks:** `PlaybackWaveform` component renders horizontal bars proportional to peak values, colored by playback progress. Supports tap-to-seek.
- **Without peaks:** Falls back to a simple progress bar.

### Playback Hook (`useAudioPlayback`)
- Lazy-loads `expo-av` Sound on first play
- Tracks position, duration, and playing state
- Supports `seekTo(ms)` for waveform tap-to-seek
- Auto-cleans up on unmount or URI change
- Calls `onPlaybackComplete` when playback finishes (used to mark replies as read)

## 6. Firestore Document Fields

After the pipeline completes, fields are written across two document locations according to the AI-Enrichment Split model:

### Canonical Location: `replies/{replyId}`
These fields model the core audio payload and playback assets:

| Field | Type | Source | Description |
| :--- | :--- | :--- | :--- |
| `audioUrl` | string | Client upload | Original audio download URL |
| `storagePath` | string | Client upload | GCS path to original audio |
| `enhancedAudioUrl` | string? | Voice Isolation | Denoised audio signed URL (paid tiers) |
| `enhancedStoragePath` | string? | Voice Isolation | GCS path to denoised audio |
| `waveformPeaks` | number[]? | Waveform Service | 200 normalized amplitude values (0-1) |
| `audioDurationSec` | number? | Waveform Service | Total duration of the audio in seconds |

### Enrichment Location: `reply_enrichments/{replyId}`
These fields hold transient AI-generated metadata:

| Field | Type | Source | Description |
| :--- | :--- | :--- | :--- |
| `transcription` | string? | Gemini AI | Full text transcription |
| `sentiment` | enum? | Gemini AI | Positive / Negative / Neutral |
| `energyLevel` | enum? | Gemini AI | High / Low |
| `engagementScore` | number? | Gemini AI | 1-10 engagement rating |
| `aiLabels` | string[]? | Gemini AI | Descriptive tags |
| `aiSummary` | string? | Gemini AI | Brief text summary |
| `notes` | string? | Gemini AI (auto) | Auto-populated from summary |
| `aiStatus` | enum | Pipeline | `pending` → `complete` / `error` / `skipped_too_short` |
| `aiError` | string? | Pipeline | Error message if failed |

## 7. Secrets & Configuration

| Secret | Service | Required For |
|--------|---------|--------------|
| `GEMINI_API_KEY` | Google GenAI | AI transcription and analysis |
| `ELEVENLABS_API_KEY` | ElevenLabs | Voice isolation (paid tiers only) |

Both are configured as Firebase Cloud Functions secrets and injected via the `secrets` field on the trigger definition.

## 8. Error Handling & Idempotency

- The trigger checks `aiStatus` before processing — if already `complete` or `pending`, it returns early (idempotency guard).
- Voice isolation failure is non-fatal and falls back to original audio.
- AI enrichment failure sets `aiStatus: "error"` with `aiError` message.
- Waveform failure is logged but doesn't block the rest of the pipeline.
- All three steps (voice isolation, AI enrichment, waveform) are independent — partial failures don't cascade.
