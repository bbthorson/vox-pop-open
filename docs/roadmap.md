---
status: active
last_validated: 2026-11-02
---

# Vox Pop Roadmap

This document outlines the long-term plans and future features for Vox Pop.

## Phase status (architecture migration)

- **Phase 4a — Core API extraction:** ✅ Complete (April 2026). All `/api/v1/*` endpoints ported from `apps/web` to the standalone Hono service. Bearer-token auth bridge, transport flip via `CORE_API_BASE_URL`. See [`specs/archive/decoupling-migration.md`](../specs/archive/decoupling-migration.md) for the migration history.
- **Phase 4b — Open-source carve-out:** ✅ Complete (June 2026). The open core graduated to its own standalone repository: [github.com/bbthorson/antiphony](https://github.com/bbthorson/antiphony) (deployed at `api.antiphony.dev` / `docs.antiphony.dev`). The legacy subtree-split mirror is retired.
- **Phase 4c — AT Protocol prompt publishing:** ✅ MVP complete (PR #509). AT URI round-trip lookup is functional.
- **Stream 4 — Antiphony posts & BFF Integration:** ✅ Complete (July 2026). Unified prompts and replies under Antiphony posts (`dev.antiphony.audio.post`). Deployed the Hono BFF (`apps/vox-pop-api`) at `api.voxpop.audio`; legacy in-repo `apps/core-api` was retired and deleted in Stream 4 E2 (2026-07-14).
- **Firebase → Cloudflare:** ✅ Complete (August 2026). Every deployable is now a Cloudflare Worker — the BFF, `apps/web`, `apps/public`, `apps/embed` and `apps/telephony` — with app data in Neon Postgres and blobs in R2. `functions/` and the Firestore database are deleted, and nothing runs on Cloud Run or App Hosting. See [`specs/future/cloudflare-migration.md`](../specs/future/cloudflare-migration.md).
- **Phase 5 — AT Protocol federation:** Deferred indefinitely. Reading other PDS records into our AppView is a separate design pass.

## Future Features

### Partner readiness

What has to be true before a station, network or brand airs listener audio: a
release on every channel, honest deletion wording then real erasure, a
subprocessor list and DPA, dedicated numbers, and widget branding. Phased plan:
[`specs/drafts/partner-readiness.md`](../specs/drafts/partner-readiness.md).

### OAuth client for orgs as groups

Not started. It is now the first dependency of org prompts: Antiphony's side is deployed
(2026-11-11), and the group host for the prototype is opensocial.fyi
([`specs/organizations.md`](../specs/organizations.md) § 5, "Remote posts" and § 9). Vox Pop's
AT Protocol sign-in runs on `@bbthorson/atproto-cf-auth` (`apps/web/src/lib/atproto/auth.ts`,
since 2026-11-22) in identity mode: `scope: 'atproto'`, a public client, and no session kept
past the callback. Acting for a group needs what the library added in 0.3.0:

- **Scopes requested per PDS.** Space scopes fail sign-in on a PDS without spaces, so the scope
  set has to follow what the user's PDS supports instead of being one constant. Write them in
  the Spaces beta form (from 2026-12-01): the named parameter is `spaceType`, not `type`
  (`space?spaceType=audio.voxpop.space.replies&authority=*`), and a replier who only hears their
  own reply needs `read_self`, not `read`. `@atproto/oauth-scopes` cannot parse them yet: its
0.5.16 (2026-11-20) has no `space:` permission. See
  [`specs/organizations.md`](../specs/organizations.md) § 5, "Spaces public beta".
- **`rpc:fyi.opensocial.*?aud=*` scopes**, to call the opensocial group XRPC methods on a group
  host.
- **Accepting a session a group host hands over** (`obtainSession`), so Vox Pop can write as the
  org into its repo on the group host.
- **A confidential client**, which the handed-over sessions and longer-lived grants need.

The library is adopted, so what is left is using these four, which identity mode does not:
acting for an org means keeping its session, so it needs the library's session mode (or
`obtainSession` and `restore`) alongside sign-in's identity mode. The group host is chosen for
the prototype (opensocial.fyi, 2026-11-11). Which scopes opensocial.fyi actually asks for is unverified until a first run against it,
and the host still runs the spaces alpha (`describeServer` reports `spacesAlpha: true`,
2026-11-14), so that run waits until it moves to the beta protocol.

### AI Enrichment
> **Status (2026-10):** Scoring shipped in the BFF on Cloudflare Workers AI; transcription
> belongs to Antiphony. Sentiment, energy level and engagement score are produced by
> `apps/vox-pop-api/src/lib/reply-scorer.ts` with Cloudflare's **Clef** decision model through
> the BFF's `AI` binding (`@cf/cloudflare/clef-flash` by default, `CLEF_MODEL=clef` for the
> larger model). The scorer takes the **transcript text** as input — no model is handed audio.
> Transcription runs on the Antiphony platform and is read off the post at `embed.transcript`.
> See [`specs/audio-pipeline.md`](../specs/audio-pipeline.md).
>
> The move off Gemini (decided 2026-09-13) shipped in #1043 on 2026-10-07, together with the
> admin ops view of scoring failures (`GET /api/v1/admin/ops/replies`). Clef answers typed
> questions and cannot write text, so **tags and per-reply summaries are no longer produced**;
> older replies keep theirs. The history is in
> [`docs/archive/tech-debt-resolved-2026H2.md`](./archive/tech-debt-resolved-2026H2.md).

Explore further AI enhancements for both creators and listeners.

**Current Capabilities:**
- **Transcription:** Automatic, on the Antiphony platform. Available on every tier.
- **Sentiment Analysis:** Sentiment (Positive / Negative / Neutral) and energy level (High / Low / Neutral).
- **Engagement Scoring:** Reply engagement on a 1–10 scale.

**Still exploratory:** bringing back summaries and tags (a generative step beside Clef, not a
replacement for it), cross-reply summarization, prompt suggestions for creators, and key-quote
extraction (which appears in pricing copy but has no implementation).

**Implementation & Cost Management:**
- **Model Configuration:** `clef-flash` by default, `CLEF_MODEL=clef` without a code change. No provider API key — the model runs inside Cloudflare. Without an `AI` binding (the Node dev entry), scoring is skipped and replies stay `pending` rather than failing.
- **Account Gating:** Built (2026-08-13). Transcription is free on every tier; the AI metadata (`enrichment.ai-metadata`) is `creator_pro`, enforced ingest-side in `apps/vox-pop-api/src/lib/reply-enrichment.ts` so the model call never happens for a free account. See [`docs/feature-gates.md`](./feature-gates.md) and [`docs/features/enrichment-ai-metadata.md`](./features/enrichment-ai-metadata.md).


### Mobile App — "phone + contacts replacement"
> **Status (2026-09):** The greenfield rebuild is **largely built** in `apps/mobile` — the op-sqlite
> core, the sync engine (flush and pull), all three tabs, recording, playback, push, settings and
> prompt sharing, the screening allowlist UI (`/settings/screening`) with its sync branch, and the
> `expo-contacts` import (2026-10-06). Long-press actions in the address book (Attic, ring-through / voicemail per number) landed with it. Still open: the CRM bulk pull, on-device number hashing
> (arrives with the Phase 2 discovery RPC) and libphonenumber-grade parsing. The authoritative list is `apps/mobile/README.md`
> § What is built vs. TODO. Not yet shipped to a store.
>
> **Strategy (2026-06):** The mobile app becomes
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
  import *(built, 2026-10-06)*; lifecycle + the "Attic" (archived = hidden-but-searchable); hybrid sync engine
  (outbox + delta pull, LWW).
- **Phase 1 (call-killer core):** Port the audio/reply/recording keepers; rewrite *missed* calls only
  (reuse conditional forwarding → IVR → reply → inbox); **screening allowlist** UI (model shipped
  2026-06-06; mobile UI built 2026-10-06); inbox reframed as voicemail; relationship-score + cadence display.
- **Phase 2 (relationships-service work):** Extend `PersonEnrichmentRecord` (lifecycle / score / cadence /
  last-interaction); bulk list/delta endpoint; **contact sync** + an **opt-in, hashed discovery
  directory** (`phone→uid`, enrolled at phone verification — separate consent).
- **Design only now:** **Capture-all** (unconditional forwarding / give-out-a-number / native Android
  screening — iOS is labeling-only); **scheduled callbacks** (the A↔B↔Vox Pop bridge, first
  time-based execution in the stack; the spec's Cloud Tasks assumption predates the move to Cloudflare, so the scheduler is open).
- **Research only:** An open (possibly AT-Proto) spam-number directory — risk-first; not committed.

**North star (years out):** infrastructure a telecom could adopt to sunset legacy voice. Framing
only — the feasibility assessment and the identity thesis behind it are in
[`specs/future/telecom-identity.md`](../specs/future/telecom-identity.md) (design only, not committed).