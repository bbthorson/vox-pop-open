# Vox Pop Roadmap

This document outlines the long-term plans and future features for Vox Pop.

## Phase status (architecture migration)

- **Phase 4a — Core API extraction:** ✅ Complete (April 2026). All `/api/v1/*` endpoints ported from `apps/web` to the standalone `apps/core-api` Hono service. Bearer-token auth bridge, transport flip via `CORE_API_BASE_URL`. See [`specs/decoupling-migration.md`](../specs/decoupling-migration.md) for the full play-by-play.
- **Phase 4b — Open-source carve-out:** ✅ Complete. Subtree-split + auto-sync pipeline operational; seven prefixes mirror to [github.com/bbthorson/vox-pop-core](https://github.com/bbthorson/vox-pop-core) on every push to private master that touches them (`apps/core-api/`, `apps/embed/`, `packages/core/`, `packages/shared/`, `packages/design-tokens/`, `packages/embed-ui/`, `lexicons/`). Docs site at `docs.phonicfactory.com` (Astro Starlight + Firebase Hosting, manual deploy). See [`docs/4b-carveout-runbook.md`](4b-carveout-runbook.md) for the runbook + the 2026-05-24 rollout-cascade post-mortem.
- **Phase 4c — AT Protocol prompt publishing (open-core):** ✅ MVP complete (PR #509). Lexicon JSON files + a pure `promptRecordToLexicon` transformation in `packages/core`; apps/web does the actual `repo.putRecord`. The `atprotoUri` round-trip back to `PromptRecord` landed in #513. Reply publishing intentionally deferred (would leak premium AI fields). Optional polish still ahead: profile publishing, background retry queue, "publish all my prompts" backfill UX — tracked in [`docs/tech-debt.md`](tech-debt.md) § Deferred Features → AT Protocol follow-ups.
- **Phase 5 — AT Protocol federation:** Deferred indefinitely. Reading other PDS records into our AppView is a separate design pass.

## Future Features

### Gemini AI Integration
> **Status (2026-06):** Partially shipped, no longer purely speculative. Transcription + summarization run today in `functions/` (Gemini Pro 1.5) and the derived fields live in the tier-2 enrichments namespace (see [`specs/ai-enrichment-split.md`](../specs/ai-enrichment-split.md)). The items below are the *remaining* exploratory surface (BYO-key, sentiment, prompt suggestions, reply scoring).

Explore integrating Gemini AI to enhance the user experience for both creators and listeners.

**Potential Use Cases:**
- **Transcription:** Automatically transcribe audio responses.
- **Summarization:** Summarize long responses or collections of responses.
- **Sentiment Analysis:** Analyze sentiment of responses.
- **Prompt Suggestions:** Help creators generate engaging prompts.
- **Reply Scoring:** Score replies based on relevance and quality.

**Implementation Requirements:**
- **BYO API Key:** Support users bringing their own Gemini API key to control costs.
- **Account Gating:** Gate access to AI features based on account type (e.g., Free vs. Pro).

### Consumer Voicemail Replacement
> **Status (2026-06):** Foundational telephony/IVR plumbing is in flight (`functions/src/ivr/*`, slated for extraction to `apps/telephony/` per [`specs/data-separation.md`](../specs/data-separation.md) § 5). The unified-inbox product framing below remains exploratory.

Expand the platform to replace traditional voicemail for consumers.

**Key Concepts:**
- **Missed Call Handling:** Missed calls are routed to the Vox Pop inbox.
- **Greetings as Prompts:** Voicemail greetings are structured as Vox Pop Prompts.
- **Unified Inbox:** Seamlessly manage voicemail alongside other audio responses.