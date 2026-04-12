# Vox Pop Feature Tiers

Vox Pop follows an **open-core** model. The base platform for recording and receiving voice messages is open source. Premium features are layered on top through our hosted application and paid organization tiers.

---

## Tier 1: Open Core (OSS)

Core voice messaging functionality, freely available and self-hostable.

| Feature | Key Files | Status |
|---------|-----------|--------|
| Prompt CRUD (create, read, update status, soft delete) | `apps/web/src/services/prompts.ts`, `apps/web/src/app/api/prompts/` | Implemented |
| Reply CRUD (create, read, mark as read, private notes) | `apps/web/src/services/replies.ts`, `apps/web/src/app/api/replies/` | Implemented |
| User profiles and handle claiming | `apps/web/src/services/users.ts`, `apps/web/src/app/api/users/`, `apps/web/src/app/api/handles/` | Implemented |
| Audio recording and storage | `apps/web/src/hooks/use-audio-recorder.ts`, `apps/web/src/lib/storage-client.ts` | Implemented |
| Public prompt pages | `apps/web/src/app/(public)/[handle]/[promptId]/` | Implemented |
| Embed widget | `apps/web/src/components/public/` | Implemented |
| Auth API routes (session management) | `apps/web/src/app/api/auth/session/`, `apps/web/src/lib/api/auth-helper.ts` | Implemented |
| SIP/voicemail webhooks | `apps/web/src/app/api/webhooks/sip/` | Implemented |
| Shared types and validation (Zod schemas) | `packages/shared/` | Implemented |

### Notes
- Handles will eventually follow AT Protocol format (e.g. `bbthorson.voxpop.app`) on the backend. The `domain` field on UserRecord is a step toward this.
- The SIP integration is provider-agnostic in concept but currently has Twilio-specific webhook handling.

---

## Tier 2: Proprietary (Hosted App)

Features specific to the hosted Vox Pop platform. These depend on third-party services and are not part of the open-source distribution.

| Feature | Key Files | Status |
|---------|-----------|--------|
| Firebase Auth UI (login, magic link, phone auth) | `apps/web/src/components/auth/`, `apps/web/src/services/auth-service.ts` | Implemented |
| FirebaseAuthProvider (React context) | `apps/web/src/components/auth/FirebaseAuthProvider.tsx` | Implemented |
| Push notifications (FCM) | `apps/web/src/app/api/notifications/`, `apps/web/src/hooks/use-notifications.ts` | Implemented |
| AI transcription and enrichment | `apps/web/src/services/ai.ts`, `functions/src/services/aiService.ts` | Implemented |
| AI summarization | `apps/web/src/app/api/ai/summarize/` | Implemented |
| Sentiment analysis and engagement scoring | `functions/src/triggers/replies.ts` (Firestore-triggered) | Implemented |
| Audio denoising / noise removal | — | Planned (Meta SAM Audio) |

### Notes
- AI features currently use Google Gemini 1.5 Flash via Vertex AI. The model may be upgraded.
- Audio denoising will use Meta's Segment Anything Model for audio to strip noise from recordings.

---

## Tier 3: Organization (Paid)

Features gated behind organization creation. Organizations will eventually require a paid subscription.

| Feature | Key Files | Status |
|---------|-----------|--------|
| Organization creation and management | `apps/web/src/services/organizations.ts`, `apps/web/src/app/api/organizations/` | Implemented |
| RSS feed import and enrichment | `apps/web/src/services/rss.ts`, `apps/web/src/app/api/onboarding/import-rss/` | Implemented |
| Creator dashboard | `apps/web/src/app/(dashboard)/` | Implemented (gated by org ownership) |
| Creator onboarding flow | `apps/web/src/components/features/onboarding/CreatorOnboardingFlow.tsx` | Implemented |
| Subscription and billing | `packages/shared/types/records.ts` (stripeCustomerId, subscriptionStatus) | Schema only |
| Multi-member organizations | `packages/shared/types/records.ts` (OrganizationMemberRecord) | Schema only |

### Notes
- The dashboard layout (`apps/web/src/app/(dashboard)/layout.tsx`) already gates access on organization ownership.
- Stripe integration fields exist on `OrganizationRecordSchema` but webhook handling and subscription enforcement are not yet implemented.
- RSS feeds are a property of the organization (podcast/show/brand), not the user profile.

---

## Known Coupling Issues

These are architectural issues where tier boundaries are not cleanly separated. They should be addressed over time.

| Issue | Impact | Location |
|-------|--------|----------|
| `services/replies.ts` imports `aiService` directly | Core reply CRUD (Tier 1) depends on AI (Tier 2) | `apps/web/src/services/replies.ts:10` |
| Auth is Firebase-specific throughout | OSS users can't swap auth providers | `apps/web/src/lib/firebase/`, `apps/web/src/services/auth-service.ts` |
| Push notifications are FCM-specific | No notification provider abstraction | `apps/web/src/app/api/notifications/`, `apps/web/src/hooks/use-notifications.ts` |
| Storage is Firebase Storage-specific | No storage provider abstraction | `apps/web/src/lib/storage-client.ts` |
| Cloud Functions tightly coupled to Firestore triggers | Trigger-based AI enrichment can't run without Firebase | `functions/src/triggers/` |

### Separation Strategy
- AI enrichment in Cloud Functions (Firestore triggers) is already a good separation pattern — the triggers deploy independently and don't block core operations.
- The web service layer's direct AI imports (`services/replies.ts` → `services/ai.ts`) should be removed. AI enrichment should only flow through Cloud Function triggers.
- Auth, notifications, and storage will need provider abstraction interfaces for true open-core portability.
