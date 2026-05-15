# Vox Pop Roadmap

This document outlines the long-term plans and future features for Vox Pop.

## Phase status (architecture migration)

- **Phase 4a — Core API extraction:** ✅ Complete (April 2026). All `/api/v1/*` endpoints ported from `apps/web` to the standalone `apps/core-api` Hono service. Bearer-token auth bridge, transport flip via `CORE_API_BASE_URL`. See [`specs/decoupling-migration.md`](specs/decoupling-migration.md) for the full play-by-play.
- **Phase 4b — Open-source carve-out:** 🚧 In progress. License decision (MIT) + per-directory LICENSE files landed; the actual `git subtree split` into [github.com/bbthorson/vox-pop-core](https://github.com/bbthorson/vox-pop-core) is a manual one-shot tracked in [`docs/4b-carveout-runbook.md`](docs/4b-carveout-runbook.md).
- **Phase 4c — AT Protocol prompt publishing (open-core):** 🗓 Planned. Lexicon JSON files + a pure `promptRecordToLexicon` transformation in `packages/core`; apps/web does the actual `repo.putRecord`. Replies deferred. See [`specs/4c-atproto-prompts.md`](specs/4c-atproto-prompts.md).
- **Phase 5 — AT Protocol federation:** Deferred indefinitely. Reading other PDS records into our AppView is a separate design pass.

## Future Features

### Gemini AI Integration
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
Expand the platform to replace traditional voicemail for consumers.

**Key Concepts:**
- **Missed Call Handling:** Missed calls are routed to the Vox Pop inbox.
- **Greetings as Prompts:** Voicemail greetings are structured as Vox Pop Prompts.
- **Unified Inbox:** Seamlessly manage voicemail alongside other audio responses.