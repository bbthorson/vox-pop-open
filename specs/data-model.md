---
status: active
last_validated: 2026-09-03
---

# Vox Pop Data Model

> [!IMPORTANT]
> **Authoritative Specification:** The canonical data model for call-and-response posts has been unified and migrated to Antiphony. 
> The authoritative specification lives in [specs/antiphony-data-model.md](antiphony-data-model.md). Please refer to that document for all post, thread, embed, and transcript schemas.

## Overview

Vox Pop separates **Canonical Storage** (open-core, Tier-1 records managed by Antiphony) from **Tier-2 Enrichment** (derived data stored locally or platform-wide) from **Presentation** (composed views returned to clients by the BFF).

1. **Canonical Records (`AudioPostRecord`)**:
   - Organized as a single `posts` collection in Antiphony under the `dev.antiphony.audio.post` lexicon.
   - `reply` presence is the discriminator (prompts are posts without a `reply` object; replies have a `reply` object pointing to root and parent).
   - Audio and pre-computed waveforms are stored within the standard `embed: dev.antiphony.embed.audio` object.
   - Timed transcripts are platform-enrichment records (`dev.antiphony.audio.transcript`) referencing the post URI, lifted into the view at read time.

2. **App-Specific Enrichment**:
   - Product-specific derived data (Vox Pop summary, sentiment, social video, CRM notes) lives in the local `vox-pop-simple` Firestore database under namespaced collections (e.g., `enrichments/replies/items/{postId}`).
   - These are keyed by the post's `at://` URI.

3. **Client-Facing Views (`AudioPostView`)**:
   - The BFF (`apps/vox-pop-api`) retrieves post records from Antiphony over HTTP, fetches local app-enrichments, and merges them to produce a unified presentation shape.
   - Per-viewer relationship state (e.g., `canReply`, `isAuthor`) is computed dynamically and returned under `viewer: ViewerState`.
