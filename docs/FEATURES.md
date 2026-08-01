---
status: active
last_validated: 2026-07-26
---

# Vox Pop Feature Tiers

The per-feature openness map: what's open source, what's commercial, and which
file actually serves it.

> **Tier definitions live in [`specs/data-separation.md`](../specs/data-separation.md) § 1.**
> This document maps features onto those tiers; it does not define them.
>
> It used to define its own, and that is exactly how it rotted: it described
> tiers in terms of `apps/core-api/` and `packages/core/` — both **deleted** in
> Stream 4 E2 (2026-07-14) — and pointed at a `vox-pop-core` repo that became
> `bbthorson/antiphony`. Every path in the tables below was re-verified against
> the tree on 2026-07-26.

| Tier | What it owns | Open source? |
|---|---|---|
| **Tier 1 — Antiphony** | Canonical records (posts, replies, audio blobs, public profiles), identity primitives, visibility rules | ✅ open — **separate repo** |
| **Tier 2 — hosted services & BFF** | Gateway/composition, doors (channel adapters), enrichments (derived data) | ❌ commercial |
| **Tier 3 — clients** | UI surfaces that read composed views from the BFF | mixed |

---

## Tier 1 — Antiphony (open, MIT)

**Not in this repo.** The protocol/platform lives at
[`bbthorson/antiphony`](https://github.com/bbthorson/antiphony), deployed at
`api.antiphony.dev`. That repo is authoritative for anything protocol, lexicon,
or canonical-record shaped — this one reaches it over HTTP and never imports it.

Features it serves: canonical audio posts + replies, audio blob storage and
signed-URL serving, public profiles, visibility rules.

What remains here that belongs to Tier 1:

| Artifact | Path | Notes |
|---|---|---|
| Lexicon definitions | `lexicons/` (carries its own MIT `LICENSE`) | `dev.antiphony.*` and `com.voxpop.*` NSIDs |
| Shared contracts | `packages/shared` (`@vox-pop/shared`) | Records, views, api-codecs, NSIDs, error types. `private: true` like every other workspace. |

The boundary is enforced, not merely documented: `apps/vox-pop-api/eslint.config.mjs`
bans importing `@antiphony/core`, and all platform reads go through
`apps/vox-pop-api/src/lib/antiphony-client.ts`.

> **Open question — two copies of the contract (name collision resolved).**
> `packages/shared` used to be *named* `@antiphony/shared`, the same name the
> Antiphony repo publishes on npm, so the workspace copy shadowed the registry
> one and the two could never be installed side by side. It is now
> `@vox-pop/shared` and `private: true`, which makes the real question
> answerable rather than answering it.
>
> The two are not the same package that drifted — they are different packages.
> The published one is the *protocol* contract (audio posts, blobs, NSIDs,
> `FirestoreTimestamp`, the audio-post codecs). Ours is that plus the whole
> *app* layer (`types/views`, prompt/reply/user/org/connector/screening records,
> `types/channels`), and our vendored copy of the protocol half has already gone
> stale — see `AntiphonyPostViewSchema` in
> `apps/vox-pop-api/src/lib/antiphony-post-view.ts`, a hand-rolled correction of
> a shape the published package already gets right.
>
> Still open: adopting `@antiphony/shared@^0.5.0` for the protocol half and
> re-pointing `types/audio.ts` at it, which would delete that workaround and its
> mirror in `packages/web-api/antiphony-view-adapter.ts`. The app-layer types
> stay here regardless.

---

## Tier 2 — Hosted services & BFF (commercial)

Closed-source. Monetizes the open core through composition, doors, and enrichment.

| Feature | Key files | Status |
|---|---|---|
| BFF gateway — composed reads/writes, the single `/api/v1/*` origin | `apps/vox-pop-api/src/app.ts`, `src/adapters/inbound/rest/` | Implemented |
| Antiphony HTTP client + local stub | `apps/vox-pop-api/src/lib/antiphony-client.ts`, `src/lib/antiphony-stub.ts` | Implemented |
| Prompt + reply composition (app state over canonical posts) | `.../rest/prompts.ts`, `.../rest/replies.ts`, `src/lib/composed-reply-view.ts` | Implemented |
| Organizations (create, members, invites, roles, slug uniqueness) | `.../rest/organizations.ts`, `packages/hosted/services/organizations.ts` | Implemented — org-*scoped* prompt feeds are gated on an Antiphony `?orgId=` filter; see `docs/tech-debt.md` |
| AI enrichment — transcription, summarization, scoring (`@google/genai`) | `apps/vox-pop-api/src/lib/reply-enrichment.ts`, `src/lib/reply-scorer.ts`, `src/lib/enrichment-sweep.ts` | Implemented — **pull-first**, reconciled by sweep |
| Reply app-enrichment storage (tier-2 derived state) | `packages/hosted/services/reply-app-enrichment.ts` | Implemented |
| Screening | `packages/hosted/services/screening.ts`, `.../rest/screening.ts` | Implemented |
| Connectors / channel control-plane | `packages/hosted/services/connector-config.ts`, `.../rest/connectors.ts` | Implemented |
| People / CRM enrichment | `packages/hosted/services/person-enrichments.ts`, `.../rest/people.ts` | Implemented |
| Call forwarding | `packages/hosted/services/call-forwarding.ts`, `.../rest/call-forwarding-lookup.ts` | Implemented |
| Telephony door — IVR call flow, voicemail-to-reply, SMS invites | `apps/telephony/` | Implemented |
| Push notifications (FCM token register/disable) | `.../rest/notifications.ts` | Implemented |
| Auth bridge (Firebase ID token **or** session cookie) | `apps/vox-pop-api/src/middleware/auth.ts`, `src/lib/auth/session-verifier.ts` | Implemented |
| System-auth plane (shared-secret internal callbacks) | `apps/vox-pop-api/src/middleware/system-auth.ts`, `.../rest/system-*.ts` | Implemented |
| Idempotency-Key on writes | `apps/vox-pop-api/src/lib/idempotency.ts` | Implemented |
| Firestore-backed rate limiting | `apps/vox-pop-api/src/middleware/rate-limit.ts` | Implemented |
| Pending-upload (anonymous embed-redirect flow) | `.../rest/audio-upload-pending.ts`, `src/lib/pending-uploads.ts` | Implemented |
| Organization Firestore triggers | `functions/src/triggers/organizations.ts` | Implemented |
| Social-video generation (callable) | `functions/src/callable/generateVideo.ts`, `functions/src/services/videoService.ts` | Implemented |
| Audio denoising / voice isolation | _planned (Meta SAM Audio / ElevenLabs)_ | Planned |
| Subscription billing (Stripe) | `packages/shared/types/records.ts` (schema only) | Schema only |

### Notes

- **AI enrichment moved.** It used to run as a Firestore `onWrite` trigger in
  `functions/`; it now runs in the BFF, pulling enrichment state from Antiphony
  with a reconciliation sweep, because delivery-based enrichment silently drops
  work. `functions/` is down to org triggers and the video callable.
- Tier-2 features may read Tier-1 records, but never the reverse.
- Gating for paid features is recorded in `docs/feature-gates.md` and ships
  ungated until one consolidated pass before beta.

---

## Tier 3 — Clients (mixed)

UI surfaces. Pure HTTP consumers of the BFF — no client holds Firebase data
credentials or talks to Antiphony directly.

| Client | Path | Notes |
|---|---|---|
| Creator dashboard | `apps/web/` | Next.js App Router; RSC via `serverProxy`, browser via `authenticatedApi` |
| Public capture surface | `apps/public/` | Anonymous-readable profiles, reply capture, RSS, oEmbed |
| Embed widget | `apps/embed/` | Vite SPA recorder for third-party sites |
| Mobile app | `apps/mobile/` | Expo; **Phase-0 greenfield scaffold** (see `specs/future/mobile-app.md`) |
| Marketing site | `apps/marketing/` | Next.js static export; no auth/Firebase |

Client-side features that are origin-coupled and therefore stay in `apps/web`
rather than moving to the BFF:

| Feature | Path | Why it stays |
|---|---|---|
| Session-cookie minting on login | `apps/web/src/app/api/v1/auth/session/` | Cookies are scoped to apps/web's origin |
| AT Protocol OAuth cluster | `apps/web/src/app/api/v1/atproto/` | The redirect URI is registered with the user's PDS and can't move |
| CSP violation reports | `apps/web/src/app/api/v1/csp-report/` | Browser posts to the reporting origin |

These three are the *entire* remaining same-origin `/api/v1/*` surface — see
`SAME_ORIGIN_PATHS` in `packages/web-api/client.ts`.

---

## Licensing today

The root `LICENSE` is MIT and currently governs the whole tree. `lexicons/`
carries its own MIT `LICENSE` so the license travels with the directory if it
moves. Every workspace except `packages/shared` is `private: true`, so nothing
else can be published by accident.

The Tier-2 and Tier-3 directories are commercial *in intent* while still sitting
under the root MIT license; applying restrictive licensing to them is an open
follow-up, not a completed step. Don't cite this file as evidence that
`apps/web/` or `apps/vox-pop-api/` is proprietary-licensed today — it isn't yet.

---

## Coupling status

Where tier boundaries cross, and what's left:

| Coupling | Status | Where it lives |
|---|---|---|
| Canonical records vs. app data | **Resolved by extraction.** Antiphony is a separate service in a separate repo, reached only over HTTP. | `apps/vox-pop-api/src/lib/antiphony-client.ts` |
| Enrichment coupled to Firestore triggers | **Resolved.** Enrichment is a pull-first BFF consumer with a reconciliation sweep, not an `onWrite` trigger. | `apps/vox-pop-api/src/lib/reply-enrichment.ts` |
| Org-scoped content | **Open — blocked upstream.** The `orgId` post facet exists in the schema but nothing writes it, and Antiphony's `GET /posts` has no `orgId` filter. | Tracked in `docs/tech-debt.md` |
| Auth tightly Firebase-specific | **Partially decoupled.** The `SessionVerifier` seam is portable; token *issuance* (apps/web's cookie minting) is still Firebase-specific. | BFF ships the verifier; apps/web ships the issuance |
| Storage Firebase-specific | **Partially decoupled.** The BFF is now the only writer to Storage, so there is a single seam to swap — but no `BlobStore` interface exists in this repo since `packages/core` was deleted. | `apps/vox-pop-api/src/lib/pending-uploads.ts` |
| Two copies of the shared contract | **Partially closed.** The name collision is resolved (ours is `@vox-pop/shared`); adopting the published protocol half is still open. See the Tier-1 note above. | `packages/shared` vs. the Antiphony repo's published `@antiphony/shared` |
| Logging stack split | **Open, intentional.** BFF is on pino; apps/web is still on Winston. | apps/web is on the migration list |

### Strategy going forward

The open-core story now rests on Antiphony standing alone, which it does. The
remaining barriers to a Firebase-free self-host are **token issuance** (apps/web's
session-cookie minting) and **storage binding** (no portable `BlobStore`
interface survived the `packages/core` deletion). Neither blocks self-hosting in
principle — swap the auth provider, forgo enrichment — but both block "drop-in
replacement of Firebase," which is a higher bar.
