---
status: active
last_validated: 2026-11-14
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
> the tree on 2026-09-28, and again on 2026-11-14.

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
| Lexicon notes | `lexicons/` (carries its own MIT `LICENSE`) | Pointer to the upstream `dev.antiphony.*` contract; Vox Pop's own root is `audio.voxpop` |
| Shared contracts | `packages/shared` (`@vox-pop/shared`) | Records, views, api-codecs, NSIDs, error types. `private: true` like every other workspace. |

The boundary is enforced, not merely documented: `apps/vox-pop-api/eslint.config.mjs`
bans importing `@antiphony/core`, and all platform reads go through
`apps/vox-pop-api/src/lib/antiphony-client.ts`.

> **Contract adoption resolved.**
> `packages/shared` was renamed to `@vox-pop/shared` (`private: true`) to resolve
> shadowing the npm package. It now imports and re-exports the pinned upstream
> `@antiphony/shared` package (currently `0.14.1`) in `types/audio.ts` and
> `types/blob.ts` for the protocol half (see `specs/archive/antiphony-contract-adoption.md`).
> The app-layer types (`types/views.ts`, prompt/reply/user/org/connector/screening
> records, `types/channels.ts`) remain defined here in `@vox-pop/shared`.

---

## Tier 2 — Hosted services & BFF (commercial)

Closed-source. Monetizes the open core through composition, doors, and enrichment.

> **The per-feature list moved to [`docs/features.yaml`](features.yaml)** — every
> entry carries `layer: hosted`, plus where it lives, whether it's paid, and what
> it ties into. It is validated against the tree by
> `packages/shared/types/features.test.ts`, which is why the paths there can be
> trusted and the ones that used to live in this table could not.
>
> This document keeps the part the catalog does not answer: **which tier owns
> what, and what that means for licensing.**

Infrastructure that serves the whole tier rather than any one feature, and so has
no catalog entry:

| Concern | Key files |
|---|---|
| BFF gateway — composed reads/writes, the single `/api/v1/*` origin | `apps/vox-pop-api/src/app.ts`, `src/adapters/inbound/rest/` |
| Antiphony HTTP client + local stub | `apps/vox-pop-api/src/lib/antiphony-client.ts`, `src/lib/antiphony-stub.ts` |
| Auth bridge (BFF-issued session JWTs & session cookies) | `apps/vox-pop-api/src/middleware/auth.ts`, `src/lib/auth/session-verifier.ts` |
| System-auth plane (shared-secret internal callbacks) | `apps/vox-pop-api/src/middleware/system-auth.ts`, `.../rest/system-*.ts` |
| Idempotency-Key on writes | `apps/vox-pop-api/src/lib/idempotency.ts` |
| Postgres-backed rate limiting | `apps/vox-pop-api/src/adapters/outbound/postgres/rate-limit-store.ts` |
| Connectors / channel control-plane | `packages/hosted/services/connector-config.ts`, `.../rest/connectors.ts` |
| Reply app-enrichment storage (tier-2 derived state) | `packages/hosted/services/reply-app-enrichment.ts` |

### Notes

- **AI enrichment moved, and shrank.** It used to run as a Firestore `onWrite` trigger in
  `functions/`; it now runs in the Hono BFF (`apps/vox-pop-api`), pulling enrichment state
  from Antiphony with a reconciliation sweep, on Cloudflare's Clef decision model via the
  Workers AI `AI` binding (`@cf/cloudflare/clef-flash`, `CLEF_MODEL=clef` for the larger
  one; it replaced Gemini on 2026-10-07). It also got narrower: the BFF **scores a transcript**,
  it does not transcribe. Transcription and waveform derivation are Antiphony's.
  `functions/` was deleted outright on 2026-08-15, and the audio-rendition endpoint that
  outlived it — later `apps/audio-rendition` — moved to Antiphony and was deleted from this
  repo in #914. The social-video callable went on 2026-08-14.
- **Paid gating is a property of a feature, not of a tier.** Which features are paid,
  and why, is in [`docs/features.yaml`](features.yaml); the policy behind it is in
  [`docs/feature-gates.md`](feature-gates.md). Being Tier 2 does not make something
  paid — most of the tier is free.
- Tier-2 features may read Tier-1 records, but never the reverse.


---

## Tier 3 — Clients (mixed)

UI surfaces. Pure HTTP consumers of the BFF — no client holds database
credentials or talks to Antiphony directly.

| Client | Path | Notes |
|---|---|---|
| Creator dashboard | `apps/web/` | Next.js App Router on Cloudflare Workers; RSC via `serverProxy`, browser via `authenticatedApi` |
| Public capture surface | `apps/public/` | Astro 7 on Cloudflare Pages/Workers; anonymous-readable profiles, reply capture, RSS, oEmbed (absorbed former `apps/marketing`) |
| Embed widget | `apps/embed/` | Vite SPA recorder for third-party sites |
| Mobile app | `apps/mobile/` | Expo call-app on a local-first op-sqlite core; sync, the three tabs, recording, playback and push are wired (open items: `apps/mobile/README.md` § What is built vs. TODO) |

Client-side features that are origin-coupled and therefore stay in `apps/web`
rather than moving to the BFF:

| Feature | Path | Why it stays |
|---|---|---|
| Session-cookie minting on login | `apps/web/src/app/api/v1/auth/session/` | Cookies are scoped to apps/web's origin |
| AT Protocol OAuth cluster | `apps/web/src/app/api/v1/atproto/` | The redirect URI is registered with the user's PDS and can't move |
| CSP violation reports | `apps/web/src/app/api/v1/csp-report/` | Browser posts to the reporting origin |

These three are the *entire* remaining same-origin `/api/v1/*` surface. The
browser client's routing list for it is `SAME_ORIGIN_PATHS` in
`packages/bff-client/client.ts`; the CSP endpoint isn't in that list because the
browser posts to it directly, not through the client.

---

## Licensing today

The root `LICENSE` is MIT and currently governs the whole tree. `lexicons/`
carries its own MIT `LICENSE` so the license travels with the directory if it
moves. Every workspace, `packages/shared` included, is `private: true`, so
nothing can be published by accident.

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
| Org-scoped content | **Open, not blocked upstream** (since 2026-11-11). By design Antiphony never learns what an org is (no `orgId` filter, ever): org scoping is an app-tier Postgres index, and org content lives on the org's group host as remote posts once the org links a group. That is built, and linking is off until it has run against a real host. | `specs/organizations.md` § 5 and § 9 |
| Auth tightly Firebase-specific | **Resolved.** Session JWTs are issued by the BFF (jose / Ed25519) and session cookies are managed same-origin. Firebase Auth is completely removed. | BFF ships the verifier; apps/web ships the issuance |
| Storage Firebase-specific | **Resolved.** Audio blobs are stored in Antiphony and Cloudflare R2; staged audio is stored via `staged-audio-store.ts`. Firebase Storage is completely removed. | `apps/vox-pop-api/src/adapters/outbound/r2/staged-audio-store.ts` |
| Two copies of the shared contract | **Resolved.** Upstream `@antiphony/shared` is pinned exactly in `packages/shared/package.json` and re-exported by `@vox-pop/shared` for protocol contracts; app-layer types remain local. | `packages/shared` |
| Logging stack split | **Resolved.** Unified on pino across `apps/vox-pop-api`, `apps/telephony`, and `packages/bff-client`. | All deployed services |

### Strategy going forward

The open-core story now rests on Antiphony standing alone, which it does. The
migration off Firebase to Cloudflare Workers, Neon Postgres, Cloudflare R2, and
BFF-issued session JWTs is complete. Self-hosting requires deploying the BFF
Worker, Neon Postgres database, and connecting to an Antiphony platform instance.
