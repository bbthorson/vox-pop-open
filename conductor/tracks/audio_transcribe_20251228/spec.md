# Specification: Audio Transcription & AI Enrichment

## Overview
This track implements a robust, end-to-end audio transcription and AI enrichment pipeline using Gemini 1.5 Flash. It extends the existing scaffolding to handle both Prompts and Replies, ensuring all audio content on the platform is automatically transcribed and analyzed for sentiment, energy, and engagement.

## Functional Requirements
1.  **Dual Triggering:** The transcription process must trigger for both new `PromptRecord` and `ReplyRecord` documents in Firestore that contain an `audioUrl`.
2.  **Gemini Integration:** Use Gemini 1.5 Flash via Vertex AI to perform transcription and analysis.
3.  **Unified AI Schema:** Standardize the AI enrichment fields across Prompts and Replies:
    - `transcription`: Full text of the audio.
    - `aiStatus`: `pending`, `complete`, or `error`.
    - `aiSummary`: A brief summary of the audio content.
    - `aiLabels`: An array of tags/keywords.
    - `sentiment`: (Replies only) Positive, Negative, or Neutral.
    - `energyLevel`: (Replies only) High or Low.
    - `engagementScore`: (Replies only) 1-10.
4.  **MIME Type Accuracy:** Explicitly use `audio/webm` when sending audio data to Gemini to match our internal recording format.
5.  **Robust Path Resolution:** Improve GCS URI resolution from `audioUrl` or `storagePath`.

## Non-Functional Requirements
1.  **Idempotency:** The Cloud Function must handle retries gracefully and avoid re-processing "complete" documents.
2.  **Type Safety:** Update Zod schemas in `shared/types/records.ts` to include the AI enrichment fields as optional.
3.  **Observability:** Implement structured logging in Cloud Functions to track processing success and failure rates.

## Acceptance Criteria
- [ ] New prompts with audio are transcribed within 60 seconds of creation.
- [ ] New replies are transcribed and analyzed (sentiment, etc.) within 60 seconds.
- [ ] `aiStatus` is correctly updated through `pending`, `complete`, or `error` states.
- [ ] Transcription text is visible in the Dashboard (verified by existing UI components).
- [ ] Unit tests for the Cloud Function logic (mocking Vertex AI).

## Out of Scope
- Real-time transcription during recording.
- Multi-language support (English only for MVP).
- Transcription of external RSS feed audio (Core features only).
