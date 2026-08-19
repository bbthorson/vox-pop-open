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
| [vox-pop-api](./vox-pop-api) | `8091` | Cloud Run | **App API / BFF (Hono)**: the single `/api/v1/*` origin for every client below. Composes canonical posts/profiles from Antiphony with app data it owns in Firebase (connectors, orgs, screening, notifications, per-post/per-reply app-enrichment). PII isolation seam: phone-OTP identity never goes upstream. Spec: `specs/archive/vox-pop-bff.md`. |
| [web](./web) | `3000` | Cloudflare Workers (`vox-pop-inbox`, `apps/web/wrangler.jsonc`, deployed by Workers Builds) | **Creator Dashboard (Next.js)**: inbox, creator settings, onboarding, session auth. Pure HTTP client of the BFF via `serverProxy` (RSC) / `authenticatedApi` (browser). Moved off Firebase App Hosting 2026-08-09; App Hosting was retired entirely 2026-08-15, so there is no rollback backend — see `docs/apps-web-cloudflare-cutover.md`. |
| [public](./public) | `3002` | Cloudflare Pages (project `vox-pop-marketing`, `apps/public/wrangler.jsonc`) | **Marketing site + public capture surface (Astro 5)**: landing, pricing, help and legal, plus anonymous-to-read creator profiles, prompt reply-capture pages (responder phone-OTP) and oEmbed. Absorbed the former `apps/marketing` in #791. Split from apps/web so the read path never ships the dashboard's Firebase/auth bundle. |
| [embed](./embed) | Vite dev server | Cloudflare Pages (project `vox-pop-embed`, `apps/embed/wrangler.jsonc`) | **Voice Recorder Widget (Vite)**: embedded iframe recorder injected on third-party sites for anonymous recording. The cookie-less, frame-anywhere counterpart to apps/public — never add frame headers here. |
| [telephony](./telephony) | `8080` default — override (`PORT=8081`), the Firestore emulator owns 8080 | Cloudflare Worker `telephony.voxpop.audio` — Cloud Run retired 2026-08-19 (`vox-pop-telephony`, us-east4, `.github/workflows/deploy-telephony.yml` + root `Dockerfile.telephony`) | **Twilio/SIP connector (Hono)**: IVR call flow (the owner's prompt audio greets the caller), voicemail-to-reply ingestion via the BFF's system routes, call forwarding, dedicated numbers, SMS invites. |
| [mobile](./mobile) | Expo (Metro) | EAS build → Play Store (Android-first) | **Consumer call-app (Expo/CNG)**: the "phone + contacts replacement" — async voicemail + a self-grooming contacts CRM. Local-first **op-sqlite** core (FTS5) + outbox/reconcile sync; pure HTTP client of the BFF + telephony. **Phase-0 greenfield scaffold** (§ 10 of `specs/future/mobile-app.md`); sync flush/pull, contact import, and audio playback still to be wired. Ships under its own brand (config layer). |
| [audio-rendition](./audio-rendition) | `8080` | Cloudflare Worker `telephony.voxpop.audio` — Cloud Run retired 2026-08-19 (`vox-pop-audio-rendition`, us-east4, `.github/workflows/deploy-audio-rendition.yml` + root `Dockerfile.audio-rendition`) | **webm/opus → mp3 transcoder (Hono)**: serves Twilio's `<Play>` and the creator download path, cached by content address. **The one service that deliberately stays on Google Cloud** — it spawns ffmpeg, which no Workers runtime can do (`specs/future/cloudflare-migration.md` § 9). Has no workspace dependencies, on purpose. |

**`functions/` is gone** — deleted 2026-08-15 with `deploy-functions.yml` and the `functions`
stanza in `firebase.json` (Phase A step 3 of `specs/future/cloudflare-migration.md`). Its last
inhabitant, the `audioRendition`/`telephonyAudio` HTTP export, is `apps/audio-rendition` above;
all four consumers were repointed before the source came out.

The deployed `telephonyAudio` function was deleted the same day, so **`gcloud functions list`
returns zero items** and every Cloud Run service in the project is now in us-east4. Rollback is
therefore redeploying `apps/audio-rendition`, not repointing env vars. Note its ffmpeg path has
only ever served cache hits — the first real inbound call is what proves a transcode. See
`apps/audio-rendition/README.md` § Cutover.

Async AI enrichment (transcription, summarization, scoring) does **not** live there any more — it
runs in the BFF (`apps/vox-pop-api`) against Gemini.

---

## Port Mappings (Local Development)

`npm run dev:stack` boots the emulators, seeds dev data, and runs the BFF + web + public together:

*   `3000`: Creator Dashboard (`apps/web`)
*   `3002`: Public capture surface (`apps/public`)
*   `8091`: BFF (`apps/vox-pop-api` — port 8080 is owned by the Firestore emulator)
*   `8080`: Firestore Emulator
*   `9099`: Firebase Auth Emulator
*   `9199`: Firebase Storage Emulator
*   `4000`: Firebase Emulator UI
*   `8081`: Telephony (`apps/telephony`, optional manual start — `PORT=8081`, since its 8080 default collides with the Firestore emulator)
*   Vite default: Embed widget (`apps/embed`, optional manual start)

See `docs/local-dev.md` for the full setup (Node 22 requirement, JDK, `npm run doctor`).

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
       Antiphony          Firebase
       (api.antiphony.dev  (app data:
        canonical posts/    connectors, orgs,
        replies/blobs)      screening, enrichment)
```

Shared workspace packages under `packages/`:
*   `@vox-pop/shared` (`packages/shared`): record/view schemas + request codecs mirroring the Antiphony platform's shapes plus the app-layer ones. Workspace-only (`private: true`) — not to be confused with the upstream `@antiphony/shared` published on npm by the Antiphony repo.
*   `@vox-pop/hosted`: app-layer domain services (organizations, screening, person-enrichments, …).
*   `@vox-pop/bff-client`: the apps/web ↔ BFF bridge (`serverProxy`, `authenticatedApi`).
*   `@vox-pop/ui`, `@vox-pop/design-tokens`, `@vox-pop/embed-ui`: shared presentation.
