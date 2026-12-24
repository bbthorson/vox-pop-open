---
status: active
last_validated: 2026-11-14
---

# Data Separation: A Three-Tier Hub-and-Spoke Architecture

> **Status:** Active. Codifies the architectural model for *what goes where* in the Vox Pop codebase. Companion to [`architecture.md`](architecture.md) (server-side topology) and [`archive/decoupling-migration.md`](archive/decoupling-migration.md) (the migration that got us here).
> **Owner:** Brad.

---

## 1. Principle

**The system is a hub-and-spoke: the standalone Antiphony service (api.antiphony.dev) is the canonical record store at the hub. Doors are channel-specific producers. Enrichments are derived-data producers. The Hono BFF (apps/vox-pop-api) acts as the gateway. Clients are readers.**

Three tiers, each with a clear role:

| Tier | What it owns | Open-source? |
|---|---|---|
| **Tier 1 — Antiphony** | Canonical records: posts, public profiles. Identity primitives. Visibility rules. The minimum surface required for an open-source instance. | ✅ open (at `bbthorson/antiphony`) |
| **Tier 2 — hosted services & BFF** | (a) **BFF Gateway** — composite read/write gateway, session authority. (b) **Doors** — channel-specific adapters that translate inbound input into canonical writes. (c) **Enrichments** — derived/computed data over canonical records. | ❌ hosted only (MIT like this repo, but run by Vox Pop and not published) |
| **Tier 3 — clients** | UI surfaces that read composed views from the BFF (dashboard, public prompts, embed widget, mobile app). | mixed: the embed widget is published (`bbthorson/vox-pop-embed`) |

---

## 2. The Doors Abstraction

A **door** is anything that converts channel-specific input into a canonical write. In the target architecture, doors route their writes to the BFF (`apps/vox-pop-api`), which enforces app policy and then calls Antiphony's write API. The reply-creation pathway is intentionally omni-channel — multiple doors funnel into the same hub.

Today and near-term:

| Door | Channel | Identity proof | Physical location |
|---|---|---|---|
| **Web** | Browser records audio | Session JWT / AT Protocol OAuth (dashboard); responder SMS/OTP (public) | Split: creator dashboard recording UI in `apps/web`; public audience recording UI in `apps/public`. Both POST to the BFF's `POST /api/v1/replies` (prompts: `POST /api/v1/prompts`). |
| **Embed** | Browser on a third-party website embeds a recorder | Anonymous / guest / per-prompt token | `apps/embed` (Vite SPA at `embed.voxpop.audio`) |
| **Phone (IVR)** | Caller dials a Twilio number, leaves a voicemail | Phone number + optional CNAM | `apps/telephony` (Hono Cloudflare Worker `telephony.voxpop.audio`) |
| **Mobile** | Mobile app user records audio | Session JWT / AT Protocol OAuth | `apps/mobile` (Expo) |
| **API** (future) | Programmatic POST | Bearer token | The BFF, or Antiphony itself |

### Why the abstraction matters

1. **Heterogeneous identity proofs converge on one record contract.** Every door has its own way to identify the replier (session, phone, anonymous-with-attribution, bearer token). The BFF's `POST /api/v1/replies` (and, for telephony, the system-auth `/api/v1/system/replies`) accepts a normalized reply payload, regardless of door, before writing to Antiphony. Each door owns its own identity-proof step.

2. **Logical doors don't always need a physical service.** The web door is frontend code + a BFF endpoint — no middleware layer. The phone door is a real backend service because Twilio is a real backend protocol. Don't reify every door into its own deployable; only when channel infrastructure demands it.

3. **Doors are an extension point.** Adding a Discord bot, a kiosk integration, an SMS-only reply path = "write a new door that produces canonical post records."

---

## 3. The Decision Matrix

When deciding where a new endpoint or service belongs, ask in order:

1. **Is it a canonical record write** (creating/updating prompts, replies, public profile fields)? → Antiphony (tier 1 at `api.antiphony.dev`).
2. **Is it channel-specific input that produces a canonical record write** (Twilio webhook, embed-widget submission, mobile recorder)? → a *door* (tier 2 if real backend, tier 3 if mostly frontend).
3. **Is it derived/computed state over canonical records?** First ask whether it is a fact about the audio bytes (transcription, waveform, denoise) — if so it belongs to **Antiphony**, upstream. App judgements (AI scores, search indices, CRM notes, identity merges, billing state) are an *enrichment* (tier 2, async via Hono BFF `apps/vox-pop-api`).
4. **Is it a read/render surface** for the creator or audience? → a *client* (tier 3, usually apps/web or apps/mobile).

---

## 4. Enrichments & Storage Model

An **enrichment** is anything that computes derived state from canonical records. Facts about the audio bytes — transcription, denoising, waveform — are platform enrichments that **Antiphony** produces; Vox Pop's app enrichments are judgements about them — AI scores (sentiment, energy, engagement from Cloudflare's Clef model on Workers AI), CRM notes, identity-merge state, search indices. Enrichments are always *post-record*, never *pre-record*.

### Storage: Separate Datastores

The canonical records (posts, profiles) are stored in Antiphony's central database. Derived app-specific data lives in Vox Pop's Postgres database (Neon in production, PGlite locally), and staged audio lives in Cloudflare R2:

```
Antiphony Database (api.antiphony.dev)
├── dev.antiphony.audio.post                     ← canonical posts (prompts + replies)
└── space audio.voxpop.space.replies/{rkey}      ← one per personal prompt, holding its replies

Vox Pop Postgres (Neon / local PGlite)
├── users                                        ← accounts & credentials
├── organizations                                ← organizations & memberships
├── connector_configs                            ← channel door configurations
├── reply_enrichments                            ← sentiment, energy, engagement (+ legacy summary/tags)
└── person_enrichments                           ← CRM notes/tags + merge aliases
```

### Read path

Tier-3 clients (web dashboard, mobile app) fetch views through the BFF (`apps/vox-pop-api`). The BFF handles fetching the canonical records from Antiphony over HTTP, reading app-enrichments from the Postgres datastore, and merging them into unified views.

---

## 5. Directory Layout

```
apps/
├── vox-pop-api/        tier 2 — Hono, BFF composition gateway. Connects to api.antiphony.dev
│                              and Postgres / Neon / PGlite + R2. Serves api.voxpop.audio.
├── telephony/          tier 2 — Hono on Cloudflare Worker (telephony.voxpop.audio). Twilio
│                              webhooks, CNAM, SMS, call forwarding, voicemail IVR.
├── embed/              tier 3 — Vite SPA on Cloudflare Pages/Workers (embed.voxpop.audio).
├── web/                tier 3 — Next.js on Cloudflare Workers (inbox.voxpop.audio).
├── public/             tier 3 — Astro 7 on Cloudflare Pages/Workers (voxpop.audio): public
│                              profiles, prompt views, RSS, oEmbed, marketing.
└── mobile/             tier 3 — Expo. Mobile views + offline op-sqlite store.

packages/
├── shared/             Shared types + Zod schemas (records, views, codecs) (@vox-pop/shared).
├── hosted/             App-layer domain services (@vox-pop/hosted).
├── bff-client/         HTTP client bridge for BFF communication (@vox-pop/bff-client).
├── ui/                 Shared UI primitives (@vox-pop/ui).
├── design-tokens/      Design tokens and Tailwind configuration (@vox-pop/design-tokens).
├── web-auth/           AuthPort adapters + auth providers for web clients (@vox-pop/web-auth).
└── brand-ui/           Embed widget primitives (@vox-pop/brand-ui).
```

---

## 6. Route Shape Heuristics

1. **Never widen a record-shaped response with derived fields.** If an endpoint's payload is typed as a schema from `packages/shared/types/records.ts`, that payload is a *record*. Computed, presentational, or client-convenience data does not belong inside it. Give the derived thing its own route (e.g. `GET /users/me/call-forwarding/instructions`).

2. **Read-only routes take bearer-only auth.** On a tier-2 service, reach for the uid-resolving middleware (`requireVerifiedUser()` on telephony) *only* on handlers that write. A read scoped implicitly by the caller's bearer needs no uid lookup.

---

## 7. AT Proto Boundaries

**Replies are NOT published to the AT Proto firehose.** Only prompts are (Phase 4c, [`archive/4c-atproto-prompts.md`](archive/4c-atproto-prompts.md)).

Reasons:
- Reply audio is heavyweight; AT Proto isn't optimized for large blob distribution.
- Reply content is the creator's commercial value; broadcasting it to anyone subscribed to the firehose erodes the product.
- Some replies are private (per visibility rules); they can never go on a public firehose.

**Vox Pop owns audience replies, and holds the phone↔user layer** (decided 2026-09-24). A
reply is written to Antiphony under Vox Pop's app DID, with the replier as an opaque uid
(`authorId`). The mapping from that uid to a phone number or a linked DID lives only in
this app's `users` table, and nothing but the uid leaves it: `looksLikePersonalIdentifier`
in `apps/vox-pop-api/src/lib/antiphony-client.ts` refuses any upstream call whose acting
actor is shaped like a phone number or an email. Because the replier stays an out-of-CID
facet rather than a URI authority, a replier who later links a DID can be attributed
without rewriting anything. **Revised 2026-10-11:** every reply lives in its prompt's reply
space, under the prompt's authority: the org's DID for an org prompt, Vox Pop's DID for a
personal one. Vox Pop holds the id map either way ([`organizations.md`](organizations.md) § 5).
**Revised 2026-11-11:** only the personal case is held by Antiphony. An org's prompts and
replies live on the org's group host and reach Antiphony as registered remote posts, which
carry no `authorId` at all, so for those the id map is `org_remote_replies`, which holds the
reply's post id, its URI and the replier's uid. Built, and off until an org can link a group.
**Vox Pop keys by post id, not by URI** (2026-11-14). Every row is keyed by the post's rkey, and
the BFF builds and parses URIs only in `apps/vox-pop-api/src/lib/space-uri.ts`. The exception
is content on an org's group host: `org_prompts` and `org_remote_replies` store its URIs, which
Vox Pop needs to delete it there and unregister it, so a change to the space URI format would
have to migrate those rows.
The platform side of this decision is antiphony's
[`atproto-authority-model.md`](https://github.com/bbthorson/antiphony/blob/master/specs/atproto-authority-model.md)
§ D2 and § D5.

---

## 8. Decision Log

- **2026-05-14** — Drafted in response to the production dashboard outage (hotfix #384).
- **2026-06-27** — Updated to reflect graduation of open core to standalone `bbthorson/antiphony` and introduction of Hono BFF (`apps/vox-pop-api`).
- **2026-08-08** — Added § 6 *Route shape*, recording endpoint-shape rules.
- **2026-08-15** — Retired and deleted `functions/`. Async AI enrichment moved into the BFF.
- **2026-08-19** — Migrated telephony and web deployables to Cloudflare Workers. Migrated app data from Firestore to Neon Postgres. Deleted `apps/audio-rendition`.
- **2026-09-24** — Recorded in § 7 that Vox Pop owns audience replies and holds the phone↔user layer, with a guard so only opaque uids reach Antiphony.
- **2026-10-11** — Amended § 7: replies to org prompts are held under the org's DID, in the prompt's reply space ([`organizations.md`](organizations.md) § 5).
- **2026-11-14** — Revalidated against the tree. § 4 shows the per-prompt reply spaces Antiphony holds; § 7 records that Vox Pop stores post ids rather than URIs, and that URI handling lives in one BFF module ahead of a possible space URI format change.
