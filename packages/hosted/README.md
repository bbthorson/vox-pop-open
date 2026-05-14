# @vox-pop/hosted

> **Status:** placeholder. Today this package is empty; tier-2 code physically lives in [`functions/`](../../functions/) (async/event-driven) and [`apps/web/src/services/ivr/`](../../apps/web/src/services/ivr/) (real-time, mislocated). This package exists as a workspace target for shared tier-2 library code — utilities and types that future `apps/<tier-2-service>/` deployables will import.

The closed-source / hosted tier of Vox Pop. See [`specs/data-separation.md`](../../specs/data-separation.md) for the full three-tier model. Hosted tier owns:

**Doors** (channel-specific input adapters):
- Phone / IVR (Twilio webhook ingestion)
- Embed widget (eventually)
- Any future channel: SMS, Discord, kiosk, etc.

**Enrichments** (derived/computed state over canonical records):
- Transcription (Gemini)
- Voice isolation / denoising (ElevenLabs / Meta SAM Audio)
- Scoring / sentiment / AI labels
- Social video generation
- Search indexing

**Identity / commercial state:**
- Phone-number ↔ person mappings (identity merge)
- CRM notes and tags
- Billing / subscription state (eventually)
- Push token registration

This package is **closed-source** — it does not travel with the Phase 4b open-source carve-out. It stays in this monorepo alongside `apps/web/`, `apps/mobile/`, and `functions/`.

## Current physical layout (post Phase 4a)

Tier-2 code is currently split across two physical locations for runtime reasons:

| Location | Runtime | Use |
|---|---|---|
| **`functions/`** | Cloud Functions, async, Firestore-triggered | Transcription, scoring, social video, anything that's async and event-driven |
| **`apps/web/src/services/ivr/`** | Next.js, synchronous | Twilio webhook handlers (real-time, sub-second response budget). Mislocated — should be `apps/telephony/`. |

`packages/hosted/` is currently empty. The intent: as tier-2 logic crystallizes (shared types, utilities, common middleware), it moves into this package as a shared library imported by future `apps/<tier-2-service>/` deployables.

## Target physical layout

Per [`specs/data-separation.md`](../../specs/data-separation.md) § 5, the long-term tier-2 physical layout is **one `apps/<service>/` deployable per coherent tier-2 service**, NOT a monolithic `apps/hosted/`:

```
apps/
├── core-api/           tier 1 (open-source)
├── telephony/          tier 2 (Hono) — phone door + Twilio webhooks
├── identity/           tier 2 (Hono) — people, CRM, identity merge   [future]
├── billing/            tier 2 (Hono) — Stripe + subscriptions       [future]
└── ...

functions/              tier 2 — async, event-driven (Cloud Functions)
packages/hosted/        Shared library for tier-2 services (THIS PACKAGE)
```

`packages/hosted/` is to tier-2 services what `packages/core/` is to `apps/core-api/`: shared service classes, schemas, middleware, type aliases — not itself a deployment target.

## Storage model

Tier-2 services own a **namespaced Firestore collection space** within the same Firestore project as tier 1:

```
Firestore (project: vox-pop-simple)
├── prompts/                    ← tier 1 writes (canonical)
├── replies/                    ← tier 1 writes (canonical)
├── users/                      ← tier 1 writes (canonical)
└── enrichments/                ← tier 2 writes
    ├── replies/{replyId}       ← transcript, AI tags, denoised audio URL
    ├── people/{personId}       ← phone, CRM notes, identity-merge state
    └── ...
```

**Why namespaced collections, not write-back to canonical fields:** schema purity. core-api's `replies/{id}` document contains only canonical fields. Self-hosters running just core-api see clean records with no phantom null fields for paid-tier enrichments. See `specs/data-separation.md` § 3 for the full rationale.

**Why same Firestore project, not separate database:** one set of credentials, one rules file, one backup pipeline. Firestore security rules scope `/enrichments/**` writes to a tier-2 service-account claim; core-api's service account is denied write access there.

## Rules (for tier-2 code anywhere — `functions/`, future `apps/<tier-2-service>/`, this package)

1. **No `apps/web/` or `apps/mobile/` imports.** The dependency arrow points client → open-core ← hosted, never the other way. ESLint enforces this.
2. **Consume canonical records via core-api's REST API** when reading them in real-time flows (doors, synchronous orchestration). For async work in `functions/`, Firestore-triggered reads are fine.
3. **Write derived state to the `enrichments/` collection namespace**, NOT to canonical record fields. Either via direct Firestore writes (within the service's scoped rules) or via a future tier-2 REST endpoint.
4. **Shared types stay in [`@vox-pop/shared`](../shared/).** Don't duplicate them here. (Note: hosted IS allowed to import shared types — only the open-core packages are barred from importing FROM hosted.)
