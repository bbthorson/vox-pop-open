# Monorepo Applications Catalog

This directory contains the sub-applications that comprise the Vox Pop platform. The canonical
audio posts/replies/blobs live on the **Antiphony platform** (`api.antiphony.dev`, separate repo
[`bbthorson/antiphony`](https://github.com/bbthorson/antiphony)) — every app below is on the
app-layer side of that boundary. See `specs/architecture.md` for the full topology.

> `apps/core-api` (and `packages/core`) were **deleted in Stream 4 E2 (2026-07-14)**. The BFF
> (`vox-pop-api`) is the single API origin now; protocol/platform work happens in the Antiphony repo.

---

## Catalog Overview

| Application | Port (Local) | Deploy Target | Role & Scope |
| :--- | :--- | :--- | :--- |
| [vox-pop-api](./vox-pop-api) | `8091` | Cloudflare Worker (`apps/vox-pop-api/wrangler.jsonc`) | **App API / BFF (Hono)**: the single `/api/v1/*` origin for every client below. Composes canonical posts/profiles from Antiphony with app data it owns in Postgres / Neon (connectors, orgs, screening, notifications, per-post/per-reply app-enrichment) and audio blobs in R2. PII isolation seam: phone-OTP identity never goes upstream. Spec: `specs/architecture.md` (the original BFF design is archived at `specs/archive/vox-pop-bff.md`). |
| [web](./web) | `3000` | Cloudflare Workers (`vox-pop-inbox`, `apps/web/wrangler.jsonc`, deployed by Workers Builds) | **Creator Dashboard (Next.js)**: inbox, creator settings, onboarding, session auth. Pure HTTP client of the BFF via `serverProxy` (RSC) / `authenticatedApi` (browser). Moved off Firebase App Hosting 2026-08-09; App Hosting was retired entirely 2026-08-15 — see `docs/archive/apps-web-cloudflare-cutover.md`. |
| [public](./public) | `3002` | Cloudflare Pages / Workers (project `vox-pop-marketing`, `apps/public/wrangler.jsonc`) | **Marketing site + public capture surface (Astro 7)**: landing, pricing, help and legal, plus anonymous-to-read creator profiles, prompt reply-capture pages (responder phone-OTP) and oEmbed. Absorbed the former `apps/marketing` in #791. Split from apps/web so the read path never ships the dashboard's auth bundle. |
| [embed](./embed) | Vite dev server | Cloudflare Pages / Workers (project `vox-pop-embed`, `apps/embed/wrangler.jsonc`) | **Voice Recorder Widget (Vite)**: embedded iframe recorder injected on third-party sites for anonymous recording. The cookie-less, frame-anywhere counterpart to apps/public — never add frame headers here. |
| [telephony](./telephony) | `8092` / configurable | Cloudflare Worker `telephony.voxpop.audio` (`apps/telephony/wrangler.jsonc`) | **Twilio/SIP connector (Hono)**: IVR call flow (the owner's prompt audio greets the caller), voicemail-to-reply ingestion via the BFF's system routes, call forwarding, dedicated numbers, SMS invites. (Cloud Run service was retired 2026-08-19). |
| [mobile](./mobile) | Expo (Metro) | EAS build → Play Store (Android-first) | **Consumer call-app (Expo/CNG)**: the "phone + contacts replacement" — async voicemail + a self-grooming contacts CRM. Local-first **op-sqlite** core (FTS5) + outbox/reconcile sync; pure HTTP client of the BFF + telephony. **Largely built, not yet in a store:** sync flush and pull, all three tabs, recording, playback, push, settings, prompt sharing, the screening allowlist and the contacts import; session JWT + refresh auth. Open items: `apps/mobile/README.md` § What is built vs. TODO. Design: `specs/future/mobile-app.md`. |

**`functions/` is gone** — deleted 2026-08-15 with `deploy-functions.yml` and the `functions`
stanza in `firebase.json` (Phase A step 3 of `specs/future/cloudflare-migration.md`). Its last
inhabitant, the `audioRendition`/`telephonyAudio` HTTP export, became `apps/audio-rendition`;
all consumers were repointed before the source came out.

**`apps/audio-rendition` is gone too** — the webm/opus → mp3 transcoder, and the last service
deliberately left on Google Cloud because it spawns ffmpeg. It **moved to Antiphony**, which
adopted the same transcode service and now serves renditions from its own audio route as
`?format=mp3`. The Cloud Run service was deleted 2026-08-19 and the app deleted from this repo
in #914, along with `AUDIO_RENDITION_FUNCTION_URL` and telephony's
`TELEPHONY_AUDIO_FUNCTION_URL`. Both callers — telephony's `<Play>` and the BFF's creator
download — now go straight to Antiphony, selected by `ANTIPHONY_RENDITIONS`.

Async AI enrichment (sentiment, energy and engagement scoring) runs directly in the BFF (`apps/vox-pop-api`) on Cloudflare's Clef decision model via the Workers AI `AI` binding, scoring Antiphony-produced transcripts (transcription itself belongs to Antiphony). Tags and summaries are no longer produced since 2026-10-07.

---

## Port Mappings (Local Development)

`npm run dev:stack` initializes the local PGlite database, seeds dev data, and runs the BFF + web + public together:

*   `3000`: Creator Dashboard (`apps/web`)
*   `3002`: Public capture surface (`apps/public`)
*   `8091`: BFF (`apps/vox-pop-api` with in-process PGlite database at `DATABASE_URL='pglite://./.pglite/dev'`)
*   `8092`: Telephony (`apps/telephony`, optional manual start)
*   Vite default: Embed widget (`apps/embed`, optional manual start)

See `docs/local-dev.md` for the full setup (Node 22 requirement, `npm run doctor`).

---

## Dependency Graph

```
 apps/web      apps/public    apps/embed
 (dashboard)   (capture)      (widget)
      |             |             |
      +------------ | ------------+
                    |
                    v
       +---------------------------+
       |  apps/vox-pop-api (BFF)   |<------ apps/telephony (system-auth:
       |  single /api/v1/* origin  |        voicemail routing + reply ingest)
       +---------------------------+
             |                |
             v                v
       Antiphony          Postgres / Neon
       (api.antiphony.dev  (app data:
        canonical posts/    connectors, orgs,
        replies/blobs)      screening, enrichment)
```

Shared workspace packages under `packages/`:
*   `@vox-pop/shared` (`packages/shared`): record/view schemas + request codecs mirroring the Antiphony platform's shapes plus the app-layer ones. Workspace-only (`private: true`) — not to be confused with the upstream `@antiphony/shared` published on npm by the Antiphony repo.
*   `@vox-pop/hosted`: app-layer domain services (organizations, screening, person-enrichments, …).
*   `@vox-pop/bff-client`: the apps/web ↔ BFF bridge (`serverProxy`, `authenticatedApi`).
*   `@vox-pop/design-tokens`: the token layer (CSS custom properties, motion).
*   `@vox-pop/ui`: generic shadcn/Radix primitives — buttons, inputs, dialogs.
*   `@vox-pop/brand-ui`: Vox Pop's *signature* layer on top of those — the dot-mark family,
    editorial typography, motion providers, the recorder, and the composed `EmbedPrompt`.
    Consumed by all three clients (web, public, embed). **Renamed from `@vox-pop/embed-ui`
    on 2026-08-22**: apps/embed takes exactly one export from it, so the old name was after
    the smallest of its three consumers and made the dashboard look like it was importing
    embed code when what it imports is the design system.
