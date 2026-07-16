---
status: active
last_validated: 2026-07-16
---

# Vox Pop Feature Tiers

Vox Pop follows an **open-core** model. The base voice messaging platform is open source and self-hostable; premium features (AI enrichment, IVR, embed, dashboard UX) are layered on top through the hosted product.

After Phase 4a (complete) every endpoint that's open-core lives in `apps/core-api`. After Phase 4b (in progress) those same files live in the public [vox-pop-core](https://github.com/bbthorson/vox-pop-core) repo, consumed by the closed tiers as workspace deps.

> **Note on file paths below:** "Pre-flip" referred to a world where everything lived in `apps/web`. As of Phase 4a, every Tier-1 endpoint actually serves out of `apps/core-api`; apps/web's RSC routes through `serverProxy`. The "Key Files" column reflects post-flip reality.

---

## Tier 1: Open Core (MIT)

Voice-messaging primitives. Lives in `apps/core-api/`, `packages/core/`, `packages/shared/`.

| Feature | Key Files | Status |
|---------|-----------|--------|
| Prompt CRUD (create, read, update status, soft delete, mark-read) | `apps/core-api/src/adapters/inbound/rest/prompts.ts`, `packages/core/services/prompts.ts` | Phase 4a |
| Reply CRUD (create, read, status, notes, bulk actions, author-data) | `apps/core-api/src/adapters/inbound/rest/replies.ts`, `apps/core-api/src/adapters/inbound/rest/prompts-replies.ts`, `packages/core/services/replies.ts` | Phase 4a |
| User profiles, handle claim + availability check | `apps/core-api/src/adapters/inbound/rest/users-me.ts`, `apps/core-api/src/adapters/inbound/rest/users.ts`, `packages/core/services/users.ts` | Phase 4a |
| Organizations (create, members, invites, role mgmt, slug uniqueness) | `apps/core-api/src/adapters/inbound/rest/organizations.ts`, `packages/core/services/organizations.ts` | Phase 4a |
| Inbox view across the viewer's prompts | Client-side composition over the `/prompts` + `/replies` primitives — no dedicated core-api route | Phase 4a |
| Reply search across the viewer's replies | `apps/core-api/src/adapters/inbound/rest/replies-search.ts` | Phase 4a |
| Aggregated profile / org-profile views (public) | `apps/core-api/src/adapters/inbound/rest/users-profile.ts`, `apps/core-api/src/adapters/inbound/rest/organizations.ts` | Phase 4a |
| Audio storage abstraction + signed-URL serving | `apps/core-api/src/adapters/inbound/rest/audio.ts`, `packages/core/services/storage.ts`, `apps/core-api/src/adapters/outbound/firebase/storage-dependencies.ts` | Phase 4a |
| RSS parser endpoint | `apps/core-api/src/adapters/inbound/rest/rss-parse.ts`, `packages/core/services/rss.ts` | Phase 4a |
| Pending-upload (anonymous embed-redirect flow) | `apps/core-api/src/adapters/inbound/rest/audio-upload-pending.ts`, `apps/core-api/src/lib/pending-uploads.ts` | Phase 4a |
| Bearer-token auth bridge (ID token OR session cookie) | `apps/core-api/src/middleware/auth.ts`, `apps/core-api/src/lib/auth/session-verifier.ts` | Phase 4a |
| Idempotency-Key support on writes | `apps/core-api/src/lib/idempotency.ts` | Phase 4a |
| Shared types + request codecs | `packages/shared/types/`, `packages/shared/api-codecs.ts`, `packages/shared/nsid.ts` | Implemented |
| AT Protocol prompt publishing — pure transformation | _planned, see_ `specs/4c-atproto-prompts.md` | Phase 4c |

### Notes
- The `/api/v1/auth/session` route (cookie minting on login) is in `apps/web`, NOT core-api — session cookies are scoped to apps/web's origin. After login, both backends accept those cookies via the bearer bridge.
- AT Protocol Reply publishing is intentionally deferred — Reply records carry AI-enriched fields populated by closed-tier `functions/`, and publishing them faithfully would leak premium output for free. See `specs/4c-atproto-prompts.md`.

---

## Tier 2: Hosted Product (proprietary)

The Vox Pop hosted platform — closed-source, monetizes the open core through enrichment + UX.

| Feature | Key Files | Status |
|---------|-----------|--------|
| Dashboard UI (creator workspace) | `apps/web/src/app/(dashboard)/`, `apps/web/src/components/` | Implemented |
| Mobile app | `apps/mobile/` | Implemented |
| Embed widget for third-party sites | `apps/web/src/components/public/`, `apps/web/public/widget.js` | Implemented |
| Firebase Auth UI (login, magic link, phone auth) | `apps/web/src/components/auth/`, `apps/web/src/services/auth-service.ts` | Implemented |
| Session-cookie minting on login | `apps/web/src/app/api/v1/auth/session/route.ts` | Implemented |
| AI transcription, summarization, sentiment, engagement scoring | `functions/src/triggers/replies.ts`, `functions/src/services/aiService.ts` | Implemented |
| Push notifications (FCM token register/disable) | `apps/core-api/src/adapters/inbound/rest/notifications.ts` (token mgmt is open-core; trigger fan-out is closed-tier) | Implemented |
| AT Protocol OAuth flow (authorize / callback / client-metadata.json / disconnect) | `apps/web/src/app/api/v1/atproto/`, `apps/web/src/lib/atproto/client.ts` | Implemented; stays apps/web (origin-coupled redirect URI) |
| IVR / call-forwarding / phone-lookup (Twilio) | `apps/web/src/services/ivr/`, `apps/web/src/app/api/v1/users/me/{phone-lookup,call-forwarding}/`, `apps/web/src/app/api/v1/webhooks/sip/` | Implemented; intentionally hosted-only |
| Audio denoising / voice isolation | _planned (Meta SAM Audio / ElevenLabs)_ | Planned |
| Subscription billing (Stripe) | `packages/shared/types/records.ts` (schema only) | Schema only |

### Notes
- Tier-2 features can interact with Tier-1 records but are themselves closed.
- IVR + browser-origin endpoints (atproto callback, csp-report, SIP webhooks) stay on apps/web at Phase 4b carve-out time. The OAuth redirect URI is registered with the user's PDS and can't move; SIP webhook URLs are configured in Twilio's console. See `specs/4c-atproto-prompts.md` § "What this leaves open" for the full classification.

---

## Open-core boundary at Phase 4b carve-out time

```
github.com/bbthorson/vox-pop-core (public, MIT)
├── apps/core-api/                ← all Tier 1 endpoints
├── packages/core/                ← service interfaces + classes
├── packages/shared/              ← types, codecs, NSIDs
└── lexicons/                     ← Phase 4c (AT Proto record shapes)

github.com/bbthorson/vox-pop-simple (private; this repo)
├── apps/web/                     ← Tier 2 dashboard + UX, OAuth callbacks, embed assets
├── apps/mobile/                  ← Tier 2 mobile client
├── functions/                    ← Tier 2 AI enrichment
└── packages/hosted/              ← reserved for hosted-tier services (currently empty)
```

The private repo consumes the public packages via workspace reference once `vox-pop-core` exists.

---

## Coupling status

Where tier boundaries previously crossed, what got decoupled in Phase 4a, and what's left:

| Coupling | Status | Where it lives now |
|----------|--------|--------------------|
| `services/replies.ts` → `aiService` | **Resolved.** Reply enrichment is consumed only via Firestore-trigger output (`record.transcription`, `record.aiSummary`, etc.); the service layer doesn't import the AI module. | AI enrichment is in `functions/src/triggers/replies.ts`; ReplyService just reads the enriched record. |
| Direct Firestore in `/api/v1/*` route handlers | **Resolved for ported endpoints.** All Tier-1 writes flow through `*Dependencies.ts` bindings; routes call services, services call deps. | `apps/core-api/src/adapters/outbound/firebase/*-dependencies.ts` — Firebase-wired bindings, swappable for Postgres/in-memory. |
| Auth tightly Firebase-specific | **Partially decoupled.** Core's `SessionVerifier` interface is portable (Firebase ID tokens + session cookies); the binding lives in `apps/core-api/src/lib/auth/session-verifier.ts` and a self-hoster can replace it. The token-issuance side (apps/web's `/auth/session` cookie minting) is still Firebase-specific. | `packages/core` ships the contract; `apps/web` ships the issuance. |
| FCM / push notifications | **Token-mgmt resolved (`/notifications/{register,disable}-token`); delivery still closed-tier.** Self-hosters can ingest tokens but won't have the enrichment-trigger fan-out without `functions/`. | `apps/core-api/src/adapters/inbound/rest/notifications.ts` (open) + `functions/` (closed). |
| Storage Firebase-specific | **Resolved at the seam.** `BlobStore` interface in `packages/core/services/storage.ts`; the Firebase-Storage binding lives in `apps/core-api/src/adapters/outbound/firebase/storage-dependencies.ts`. Self-hosters implement an S3 / R2 / local-disk binding. | Open. |
| Cloud Functions tightly coupled to Firestore triggers | **Unchanged.** AI enrichment fires off `onWrite` triggers; portable to other event sources but no abstraction exists yet. | `functions/src/triggers/`. |
| Logging stack split | **Intentional, post-4a follow-up.** core-api uses pino; apps/web uses Winston. Migration of apps/web is captured in `specs/decoupling-migration.md` § Post-4a Follow-ups. | apps/web is on the migration list. |

### Strategy going forward

The two large remaining couplings are **token issuance** (apps/web's session-cookie minting is Firebase-specific) and **Cloud Functions trigger fan-out** (AI enrichment can't run without Firebase). Neither blocks self-hosting in principle: a self-hoster can swap apps/web's auth provider entirely and forgo AI enrichment. They block "drop-in replacement of Firebase," which is a different bar.
