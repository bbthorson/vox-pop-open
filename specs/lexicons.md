# AT Protocol Lexicon Alignment

> **Heads-up (2026-04-25):** Lexicons live in **open-core**. This file (and the `lexicons/` directory it will move into in Phase 4c) is the source of truth for the AT Protocol record shapes Vox Pop publishes. See [`4c-atproto-prompts.md`](4c-atproto-prompts.md) for the in-progress phase that introduces actual JSON lexicon files + a publisher in `packages/core`.
>
> **Scoping decision:** Phase 4c ships **Prompts + Profile** lexicons and a publisher. **Replies are deferred** — they carry AI-enriched fields (transcription, sentiment, engagement scores) populated by the closed-tier `functions/`. Publishing them faithfully would leak premium output for free; a public-projection lexicon design is needed first.

## Overview
This document maps the current Vox Pop data model to AT Protocol Lexicons — the canonical schemas for federated record types. Maintaining alignment ensures our architecture stays compatible with decentralization and interoperability work.

## 1. com.voxpop.audio.prompt
Maps to our `PromptRecord`.

| Field | Type | Current Mapping | Notes |
| :--- | :--- | :--- | :--- |
| `title` | string | `PromptRecord.title` | Required. |
| `description` | string | `PromptRecord.description` | Optional. |
| `audio` | blob | `PromptRecord.audioUrl` | Maps to an AT Proto blob (CID). |
| `createdAt` | datetime | `PromptRecord.createdAt` | ISO 8601 string. |
| `status` | string | `PromptRecord.status` | Enums: `live`, `archived`. |

## 2. com.voxpop.audio.reply
Maps to our `ReplyRecord`.

| Field | Type | Current Mapping | Notes |
| :--- | :--- | :--- | :--- |
| `prompt` | ref | `ReplyRecord.promptId` | Strong ref to the parent prompt. |
| `audio` | blob | `ReplyRecord.audioUrl` | Maps to an AT Proto blob (CID). |
| `createdAt` | datetime | `ReplyRecord.createdAt` | ISO 8601 string. |
| `replyTo` | ref | `ReplyRecord.replyToUri` | (Optional) For nested threading. |
| `notes` | string | `ReplyRecord.notes` | Private notes (Internal only). |
| `transcription` | string | `ReplyRecord.transcription` | AI-generated transcription. |
| `aiSummary` | string | `ReplyRecord.aiSummary` | AI-generated summary. |

## 3. com.voxpop.audio.profile
Maps to our `UserRecord` / `ProfileView`.

| Field | Type | Current Mapping | Notes |
| :--- | :--- | :--- | :--- |
| `handle` | handle | `UserRecord.handle` | ATP Handle (e.g., alice.voxpop.me). |
| `usageIntent` | string | `UserRecord.usageIntent` | Metadata about the creator. |
| `rssFeed` | uri | `UserRecord.rssFeedUrl` | External podcast feed. |

## Strategic Alignment Notes

### Decentralized Identifiers (DIDs)
- **Current**: We use Firebase UIDs (e.g., `user_123`).
- **Future**: These will map to DIDs (e.g., `did:plc:123`).
- **Action**: All APIs should treat "User IDs" as opaque strings to ensure we can swap UIDs for DIDs without breaking logic.

### Blobs vs. URLs
- **Current**: We store public Firebase Storage URLs.
- **Future**: We will store CIDs (Content Identifiers) pointing to the audio blob in a PDS (Personal Data Server).
- **Action**: We should maintain a clear separation between the "Record" (metadata) and the "Blob" (audio binary).

### URIs
- **Current**: We use internal Firestore IDs.
- **Future**: We will use AT URIs (e.g., `at://did:plc:123/com.voxpop.audio.prompt/abc`).
- **Action**: Ensure all cross-record references (Reply -> Prompt) use a distinct field that can hold a full URI string.

## Identified Deviations & Action Items

| Deviation | Severity | Recommendation |
| :--- | :--- | :--- |
| **authorId vs. DID** | Low | APIs should treat all IDs as strings and not assume Firebase UID format. |
| **Nested Refs** | Medium | Use `replyToUri` (already present) instead of just `parentPromptId` for all future threading. |
| **Blob Metadata** | Low | Store audio metadata (mimeType, size) directly in the Record to mirror AT Proto blob schemas. |

### Future-Proofing Tasks
1.  **Strict IDs**: Avoid logic like `id.startsWith('user_')` or similar brittle patterns.
2.  **Blob Records**: When saving an audio URL, also save `mimeType` and `byteSize` in the Firestore document. This directly maps to the `blob` type in Lexicons.
