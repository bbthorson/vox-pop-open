---
status: active
last_validated: 2026-12-09
---

# Vox Pop Data Model

> [!IMPORTANT]
> **Authoritative Specification:** The canonical data model for call-and-response posts has been unified and migrated to Antiphony. 
> The authoritative specification is the standalone [`bbthorson/antiphony`](https://github.com/bbthorson/antiphony) repo: its `lexicons/` and `specs/`. The 2026-06 design session that produced it is archived at [`archive/antiphony-data-model.md`](archive/antiphony-data-model.md).

## Overview

Vox Pop separates **Canonical Storage** (open-core, Tier-1 records managed by Antiphony) from **Tier-2 Enrichment** (derived data stored locally or platform-wide) from **Presentation** (composed views returned to clients by the BFF).

1. **Canonical Records (`AudioPostRecord`)**:
   - Organized as a single `posts` collection in Antiphony under the `dev.antiphony.audio.post` lexicon.
   - `reply` presence is the discriminator (prompts are posts without a `reply` object; replies have a `reply` object pointing to root and parent).
   - Audio and pre-computed waveforms are stored within the standard `embed: dev.antiphony.embed.audio` object.
   - Timed transcripts are platform-enrichment records (`dev.antiphony.audio.transcript`) referencing the post URI, lifted into the view at read time.

2. **App-Specific Enrichment and app data**:
   - Product-specific derived data and app state live in Vox Pop's **Postgres** database — Neon in
     production, in-process PGlite locally (`apps/vox-pop-api/src/lib/pglite-driver.ts`). The schema
     is the numbered migrations in `apps/vox-pop-api/migrations/`; the Neon-wired stores are in
     `apps/vox-pop-api/src/adapters/outbound/postgres/`.
   - Per-post / per-reply enrichment is keyed by the **Antiphony post id**: `reply_enrichments`
     (AI scores — sentiment, energy, engagement — plus notes, `ai_status`, and legacy summary/tags)
     and `prompt_app_state` (reply count, last reply, status).
   - CRM state is per viewer: `people` (the owner's repliers rollup) and `person_enrichments`
     (notes, labels, merge aliases).
   - Org content: `org_prompts` (which prompts are an org's, and where one on a group host lives),
     `org_remote_replies` (who sent each reply kept on a group host), `org_group_write_queue`
     (replies and removals a host hasn't taken yet). See [`organizations.md`](organizations.md) § 4.
   - Account and app state: `users`, `user_app_state`, `user_sip`, `handles`, `organizations` /
     `organization_members` / `organization_invites`, `organization_groups`, `connector_configs`, `screening_rules`,
     `voicemail_extensions`, `inbound_webhooks`, `api_keys`, push delivery (`push_tokens`,
     `push_receipts`; `fcm_tokens` was dropped in migration 0013), plus auth and infrastructure
     tables (`refresh_tokens`, `atproto_oauth_states`, `atproto_group_oauth`, `atproto_handoff_codes`,
     `atproto_responder_handoffs`, `idempotency_keys`, `rate_limits`, `pending_uploads`,
     `admin_audit`).
   - Blobs: canonical audio is Antiphony's; the only bytes held here are staged uploads and
     avatars in Cloudflare R2 (`apps/vox-pop-api/src/adapters/outbound/r2/`).
   - There is no Firestore: app data moved to Postgres in August 2026
     (`specs/future/cloudflare-migration.md` § 5 has the Firestore → table mapping).

3. **Client-Facing Views (`AudioPostView`)**:
   - The BFF (`apps/vox-pop-api`) retrieves post records from Antiphony over HTTP, fetches local app-enrichments, and merges them to produce a unified presentation shape.
   - Per-viewer relationship state (e.g., `canReply`, `isAuthor`) is computed dynamically and returned under `viewer: ViewerState`.
