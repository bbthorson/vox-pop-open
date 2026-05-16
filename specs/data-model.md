# Vox Pop Data Model

## Core Philosophy: Record vs. View vs. Enrichment

Vox Pop separates **Canonical Storage** (open-core, tier-1 records in Firestore) from **Tier-2 Enrichment** (commercial, derived data in a sibling Firestore namespace) from **Presentation** (the merged View returned to clients).

1.  **Records (`...Record`)**: Canonical Firestore documents — the open-core source of truth.
    -   **Strict Schema**: Validated by Zod on write.
    -   **Minimalist**: Only stores what is necessary (User ID, timestamps, raw inputs).
    -   **No Joins**: Does not contain nested objects from other collections (e.g., `author` is just a string ID).
    -   **No commercial enrichment**: AI tags, CRM notes, denoising URLs, etc. do NOT live on canonical records. Self-hosters running just core-api see clean records with no phantom commercial-only fields.
    -   **Location**: `packages/shared/types/records.ts`

2.  **Enrichment Records (`...EnrichmentRecord`)**: Tier-2 derived-data documents — closed-source, hosted-tier only.
    -   **Sibling namespace**: Stored at `enrichments/<resource>/items/{id}` in the *same* Firestore project, keyed by the parent record's id. Sibling, not subcollection, because Firestore paths must alternate collection/doc/collection/doc.
    -   **Owned by tier-2 services**: routes that orchestrate enrichment writes can live in any tier-2 deployable — `apps/core-api` today (for synchronous endpoints like `PATCH /replies/:id/notes`) or `functions/` (for async enrichments like transcription, AI tagging). The key invariant is *how* they write: enrichments are written via the deps-layer enrichment methods (`updateReplyEnrichment` etc.) which target the `enrichments/...` namespace — NOT via the canonical-record write methods (`updateReply` etc.) that would put commercial fields onto open-core records.
    -   **Read at hydration**: lifted into the matching `View` at hydration time when the viewer has authoring privileges (`includePrivateData: true`). Non-authors never see enrichment fields.
    -   **Location**: `packages/shared/types/records.ts` (alongside the canonical `Record` types).

3.  **Views (`...View`)**: The full, hydrated data returned to the Client/API.
    -   **Hydrated**: Includes joined canonical data (e.g., `author` profile object).
    -   **Computed**: Includes counts, stats, and viewer-specific states (e.g., `isLiked`).
    -   **Enrichment-lifted**: Author-only enrichment fields appear at the top level of the View, populated only when the viewer is the authoring party.
    -   **Location**: `packages/shared/types/views.ts`

> [!IMPORTANT]
> **Cardinal Rule**: Never return a raw Record to the client. Always hydrate it into a View using the Service Layer. The hydrator handles record + enrichment merging — service-layer callers should not bypass it.

See [`data-separation.md`](data-separation.md) § 3 for the full rationale on why enrichments live in a sibling namespace instead of being merged into canonical records.

## Performance & Hydration

### Batch Resolution Strategy
Hydration must occur in the Service Layer using **Batch Operations** to avoid N+1 read issues.

**Guideline:** Never hydrate inside a loop.

#### `HydrationService`
The `HydrationService` `src/services/hydration.ts` is responsible for resolving references (like `authorId`) into full Views.

1.  **Collect IDs**: Gather all unique IDs from a list of Records.
2.  **Batch Fetch**: Use `where('id', 'in', chunks)` to fetch all referenced documents in parallel batches.
3.  **Map**: Re-assemble the Views by mapping the fetched documents back to the original Records.

## Key Entities & Relationships

```mermaid
classDiagram
    %% Core Entities
    class UserRecord {
        +id: string
        +rssFeedUrl: string
        +createdAt: Timestamp
    }
    
    class UserEnrichment {
        +rssSummary: RSSData
        +usageIntent: string
    }

    class PromptRecord {
        +id: string
        +authorId: string
        +audioUrl: string
        +status: live|archived
    }

    class ReplyRecord {
        +id: string
        +promptId: string
        +authorId: string
        +audioUrl: string
        +transcription: string
    }

    class ReplyEnrichmentRecord {
        +id: string
        +notes: string
    }

    %% Relationships
    UserRecord "1" -- "1" UserEnrichment : Has (Sub-collection)
    UserRecord "1" -- "n" PromptRecord : Creates (authorId)
    UserRecord "1" -- "n" ReplyRecord : Creates (authorId)
    PromptRecord "1" -- "n" ReplyRecord : Receives (promptId)
    ReplyRecord "1" -- "0..1" ReplyEnrichmentRecord : Enriched by (same id, sibling namespace)
```

### 1. User
*   **Collection:** `users`
*   **Identity:** Users are keyed by convenience identifiers (e.g., Phone Number) but ultimately identified by a stable UID.
*   **Enrichment:** High-volume or private machine-generated data (RSS summaries) is stored in the `enrichment` sub-collection to keep the main user record light.

### 2. Prompt
*   **Collection:** `prompts`
*   **Lifecycle:** `live` -> `archived` -> `deleted`.
*   **Hydration:** When a prompt is requested, the service layer fetches the `authorId` to populate `author: ProfileView`.

### 3. Reply
*   **Collection:** `replies`
*   **The "Enriched Record" Pattern**:
    *   We store AI metadata (`transcription`, `aiSummary`, `sentiment`, etc.) directly on the Reply and Prompt documents in Firestore.
    *   These fields are defined as optional in `shared/types/records.ts`.
    *   *Governance*: While these fields exist in the schema, they are primarily written by trusted Cloud Functions triggered by audio uploads.
    *   *Visibility*: These fields are hydrated into `ReplyView` and `PromptView` for presentation in the UI.

## AT Protocol Alignment (Future Proofing)
We follow AT Protocol naming conventions where possible to ease future federation:
*   **URI**: Canonical identifier (e.g., `at://did:plc:123/app.bsky.feed.post/456`).
*   **CID**: Content Content Identifier (hash of the record).
*   *Current State*: These fields are currently optional/placeholders in our Views.

## Glossary
-   **Creator**: A registered user who creates Prompts and manages an audience.
-   **Listener (Lite User)**: A user who replies to prompts but may not have a full account. Currently identified by UID (anonymous or phone-verified).
-   **Hydration (Sync)**: The process of ensuring the Client View is always in sync with the source-of-truth Record. This is handled by the `HydrationService`, which resolves all references and computes dynamic state (counts, auth status) at read time.
