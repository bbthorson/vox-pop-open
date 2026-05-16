# Vox Pop Data Model

## Core Philosophy: Record vs. View

Vox Pop separates **Storage** (Firestore) from **Presentation** (API).

1.  **Records (`...Record`)**: The raw data stored in Firestore.
    -   **Strict Schema**: Validated by Zod on write.
    -   **Minimalist**: Only stores what is necessary (User ID, timestamps, raw inputs).
    -   **No Joins**: Does not contain nested objects from other collections (e.g., `author` is just a string ID).
    -   **Locations**: `shared/types/records.ts`

2.  **Views (`...View`)**: The full, hydrated data returned to the Client/API.
    -   **Hydrated**: Includes joined data (e.g., `author` profile object).
    -   **Computed**: Includes counts, stats, and viewer-specific states (e.g., `isLiked`).
    -   **Locations**: `shared/types/views.ts`

> [!IMPORTANT]
> **Cardinal Rule**: Never return a raw Record to the client. Always hydrate it into a View using the Service Layer.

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
