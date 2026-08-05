---
status: active
last_validated: 2026-07-16
---

# Vox Pop Roadmap

This document outlines the long-term plans and future features for Vox Pop.

## Phase status (architecture migration)

- **Phase 4a — Core API extraction:** ✅ Complete (April 2026). All `/api/v1/*` endpoints ported from `apps/web` to the standalone Hono service. Bearer-token auth bridge, transport flip via `CORE_API_BASE_URL`. See [`specs/archive/decoupling-migration.md`](../specs/archive/decoupling-migration.md) for the migration history.
- **Phase 4b — Open-source carve-out:** ✅ Complete (June 2026). The open core graduated to its own standalone repository: [github.com/bbthorson/antiphony](https://github.com/bbthorson/antiphony) (deployed at `api.antiphony.dev` / `docs.antiphony.dev`). The legacy subtree-split mirror is retired.
- **Phase 4c — AT Protocol prompt publishing:** ✅ MVP complete (PR #509). AT URI round-trip lookup is functional.
- **Stream 4 — Antiphony posts & BFF Integration:** ⏳ In Progress. Unified prompts and replies under a single `posts` collection in Antiphony (`dev.antiphony.audio.post`). Transitioning all client routing to the new Hono BFF (`apps/vox-pop-api`) on Cloud Run at `api.voxpop.audio`, which composes client views and forwards writes to `api.antiphony.dev`. Slating legacy `apps/core-api` for deletion at F7.
- **Phase 5 — AT Protocol federation:** Deferred indefinitely. Reading other PDS records into our AppView is a separate design pass.

## Future Features

### Gemini AI Integration
> **Status (2026-06):** Partially shipped, no longer purely speculative. Transcription + summarization run today in `functions/` (Gemini Pro 1.5) and the derived fields live in the tier-2 enrichments namespace (see [`specs/archive/ai-enrichment-split.md`](../specs/archive/ai-enrichment-split.md)). The items below are the *remaining* exploratory surface (BYO-key, sentiment, prompt suggestions, reply scoring).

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

### Mobile App — "phone + contacts replacement"
> **Status (2026-06):** Strategy + design locked; greenfield rewrite planned. The mobile app becomes
> a **consumer call-killer + self-grooming contacts app** (Android-first, separate brand, shared
> backend); the web app stays the business/podcaster surface. **Unified spec (single source of
> truth):** [`specs/future/mobile-app.md`](../specs/future/mobile-app.md) — it absorbed the former
> `consumer-call-app.md`. The scheduled-callback escape hatch keeps its deep design in
> [`specs/future/callback-scheduling.md`](../specs/future/callback-scheduling.md); the relationships-service CRM +
> discovery-directory work is in [`specs/archive/people-enrichment-split.md`](../specs/archive/people-enrichment-split.md).
> The telephony/IVR plumbing this builds on ships in `apps/telephony/`.

Replace the disruptive phone call with async voice messaging (trustworthy escape hatch so an urgent
call can still happen without inconveniencing the receiver) **and** replace the contacts app with a
CRM that grooms itself instead of rotting into a junk drawer.

**Phased plan (see the spec for detail):**
- **Phase 0 (greenfield):** New Expo CNG app + op-sqlite local-first contacts core; device-contacts
  import; lifecycle + the "Attic" (archived = hidden-but-searchable); hybrid sync engine
  (outbox + delta pull, LWW).
- **Phase 1 (call-killer core):** Port the audio/reply/recording keepers; rewrite *missed* calls only
  (reuse conditional forwarding → IVR → reply → inbox); **screening allowlist** UI (model shipped
  2026-06-06); inbox reframed as voicemail; relationship-score + cadence display.
- **Phase 2 (relationships-service work):** Extend `PersonEnrichmentRecord` (lifecycle / score / cadence /
  last-interaction); bulk list/delta endpoint; **contact sync** + an **opt-in, hashed discovery
  directory** (`phone→uid`, enrolled at phone verification — separate consent).
- **Design only now:** **Capture-all** (unconditional forwarding / give-out-a-number / native Android
  screening — iOS is labeling-only); **scheduled callbacks** (the A↔B↔Vox Pop bridge, first
  time-based execution in the stack, Cloud Tasks + telephony).
- **Research only:** An open (possibly AT-Proto) spam-number directory — risk-first; not committed.

**North star (years out):** infrastructure a telecom could adopt to sunset legacy voice. Framing
only — the feasibility assessment and the identity thesis behind it are in
[`specs/future/telecom-identity.md`](../specs/future/telecom-identity.md) (design only, not committed).