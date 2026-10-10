---
status: archive
archived: 2026-10-09
---

# Production URL migration registry

> **Archived 2026-10-09.** The `voxpop.audio` cutover this registry tracked is
> finished, and much of what it lists is gone: Cloud Run, Firebase/App Hosting,
> `cors.json`, `apps/marketing`, `functions/`, and the `prompts.` subdomain
> (apps/public now serves the apex). Every app is a Cloudflare Worker; the
> current host table is in [`docs/beta-smoke-test.md`](../beta-smoke-test.md)
> § Hosts, and the host defaults live in `packages/bff-client/config/app.ts`.
> Kept for the history of where hostnames were hardcoded.

A registry of every place a production hostname is hardcoded, so the
brand-domain migration onto **`voxpop.audio`** has a checklist instead of a
grep party.

Pattern modelled on [`docs/feature-gates.md`](../feature-gates.md): an
append-only list, edited as new touch-points land. Update this file
whenever a PR adds a new hardcoded production URL.

## Current state (2026-07-04): mid-cutover onto `voxpop.audio`

Brad acquired **`voxpop.audio`** (Cloudflare, 2026-07-04). We are migrating
off the old nested `*.voxpop.phonicfactory.com` scheme onto a **flatten-per-
surface** scheme on the new apex. The old flat mapping is 1:1 — swap the
parent domain, drop the `voxpop.` infix:

| Old (phonicfactory) | New (voxpop.audio) |
|---|---|
| `voxpop.phonicfactory.com` (apex / marketing) | `voxpop.audio` |
| `inbox.voxpop.phonicfactory.com` (apps/web) | `inbox.voxpop.audio` |
| `prompts.voxpop.phonicfactory.com` (apps/public) | `prompts.voxpop.audio` |
| `embed.voxpop.phonicfactory.com` (apps/embed) | `embed.voxpop.audio` |
| `api.voxpop.phonicfactory.com` (core-api) | `api.voxpop.audio` (**the BFF** — see below) |
| `docs.voxpop.phonicfactory.com` | **DROPPED** → `docs.antiphony.dev` |

**Migration is lazy / parallel:** old `phonicfactory` domains stay live until
access logs show no traffic. New origins are *added* to allowlists alongside
the old ones; only self-referential base URLs get flipped outright.

### What's different from the phonicfactory-era plan

Two architectural shifts happened between the original nesting decision
(2026-06-16) and this cutover — both change what a hostname *points at*:

1. **`api.voxpop.audio` fronts the BFF, not core-api.** The Vox Pop API is now
   the **BFF** (`apps/vox-pop-api`, Hono on **Cloud Run**:
   `vox-pop-api-606365996287.us-east4.run.app`), which composes app data and
   calls `api.antiphony.dev` (the separate shared Antiphony platform PDS) over
   HTTP. `apps/core-api` is **being retired** (Stream 4 / F7 — see
   `specs/stream4-forward-plan.md`); its in-repo `apphosting.yaml` is **dead
   config** deployed from the retired `bbthorson-vox-pop-core` mirror, so it is
   intentionally **left untouched** by this sweep.
2. **Docs graduated to Antiphony.** The open core lives in the standalone
   `bbthorson/antiphony` repo with its own docs at `docs.antiphony.dev`. Vox
   Pop no longer hosts a docs surface — `docs.voxpop.*` was dropped and all
   `DOCS_URL` defaults now point at `docs.antiphony.dev`.

### Hosting topology

| Surface | App | Host | Deploy |
|---|---|---|---|
| Marketing & Public capture | `apps/public` (Astro 5) | `voxpop.audio` | **Cloudflare Pages** (`@astrojs/cloudflare` SSR/Hybrid) |
| Inbox / dashboard | `apps/web` | `inbox.voxpop.audio` | Firebase App Hosting |
| Embed widget | `apps/embed` | `embed.voxpop.audio` | Firebase Hosting / Cloudflare |
| API / BFF | `apps/vox-pop-api` | `api.voxpop.audio` | Cloud Run (Dockerfile) |
| Telephony | `apps/telephony` | `tel.voxpop.audio` (planned) | Firebase App Hosting |
| App DID | `apps/public/public/.well-known/did.json` | `voxpop.audio/.well-known/did.json` | Cloudflare Pages |

The marketing site moved off Firebase Hosting (`voxpop.phonicfactory.com` +
`*.web.app`) onto Cloudflare Pages so the apex can also serve the
`did:web:voxpop.audio` document as a static file. See the `voxpop-audio-migration` memory (stored in `.claude/`) / PR #703 for the DID
stand-up detail. The Firebase `deploy-marketing.yml` still runs in parallel —
retire it once the Cloudflare domain is fully verified.

The default Firebase Hosting `*.web.app` and App Hosting `*.hosted.app` URLs
stay valid even after custom-domain cutover — keep them in CORS allowlists
alongside the custom domains so direct-URL access doesn't break.

## Touch-points

Files that hardcode a production URL. **Bold** = flipped in the voxpop.audio
sweep (this PR); the rest are already env-driven or out of scope.

### Runtime config (deploy-affecting)

- **`cors.json`** — Cloud Storage CORS allowlist for the audio bucket. Added
  the `voxpop.audio` origins (apex, `www.`, `inbox.`, `prompts.`, `embed.`)
  alongside the phonicfactory ones. **Requires `gsutil cors set cors.json
  gs://<bucket>` to take effect** — editing the file alone does nothing.
- **BFF `ALLOWED_ORIGINS`** — the BFF (`apps/vox-pop-api`) reads
  `ALLOWED_ORIGINS` as a **Cloud Run service env var**, NOT from a committed
  yaml (it deploys via `gcloud run deploy vox-pop-api --source .`). Add the new
  origins with `gcloud run services update vox-pop-api --region=us-east4
  --update-env-vars ALLOWED_ORIGINS=<comma-list>`. There is nothing to edit in
  the repo for this.
- **`vox-pop-telephony` Cloud Run service env** (was
  `apps/telephony/apphosting.yaml`, retired 2026-07-24 when telephony moved to the
  `gcloud run deploy --source .` path — same story as `vox-pop-api` above). The
  values it carried — `WEB_BASE_URL=inbox.voxpop.audio`, `ALLOWED_ORIGINS` with the
  `voxpop.audio` + `inbox.voxpop.audio` origins, `VOXPOP_API_BASE_URL` — now live as
  **Cloud Run service env vars**, edited with `gcloud run services update
  vox-pop-telephony --region=us-east4 --update-env-vars …`. Nothing to edit in the
  repo. (`CORE_API_BASE_URL` is gone — telephony no longer talks to core-api.)
- ~~**`apps/relationships/apphosting.yaml`** — `ALLOWED_ORIGINS` gained the
  `voxpop.audio` + `inbox.voxpop.audio` origins (parallel).~~ *Moot since
  2026-07-25: that service folded into the BFF and the file is deleted. The BFF
  carries its own `ALLOWED_ORIGINS` on the Cloud Run service.*
- **`apps/marketing/.env.production`** — `NEXT_PUBLIC_BASE_URL` →
  `inbox.voxpop.audio`, `PUBLIC_BASE_URL` → `prompts.`, `EMBED_BASE_URL` →
  `embed.`, `DOCS_URL` → `docs.antiphony.dev`. **Baked at build time** —
  rebuild + redeploy marketing.
- **`apps/embed/.env.production`** — `VITE_HOST_APP_BASE_URL` →
  `prompts.voxpop.audio`. **Baked into the Vite bundle at build time** —
  rebuild + redeploy apps/embed.
  - **Superseded (Stream 4 F7 B):** this file used to set
    `VITE_CORE_API_BASE_URL=https://api.voxpop.audio` in anticipation of that
    name fronting the BFF. **The DNS was never created**, so every embed call
    through it was dead in prod. The var is now GONE — the embed reads the BFF
    at `VITE_VOXPOP_API_BASE_URL` (the Cloud Run origin, same value apps/web
    and apps/public use). Pointing `api.voxpop.audio` at the BFF later is a
    value swap in that one var, not a code change.
- **`packages/bff-client/config/app.ts`** — `PUBLIC_BASE_URL`, `EMBED_BASE_URL`,
  `MARKETING_URL`, `DOCS_URL` fallback defaults flipped. (Consumed by apps/web;
  prod overrides via `NEXT_PUBLIC_*` env, these are the unset-fallback baseline.)
- **`apps/marketing/src/config/app.ts`** — `DOCS_URL` fallback →
  `docs.antiphony.dev`.
- **`apps/public/src/middleware.ts`** — `NEXT_PUBLIC_EMBED_BASE_URL` fallback
  (frame-ancestors allow-origin) → `embed.voxpop.audio`.
- **`apps/vox-pop-api/src/lib/reply-creation.ts`** — `APP_BASE_URL` fallback
  (reply notification deep-link) → `inbox.voxpop.audio`.
- **`functions/.env.example`** — `APP_BASE_URL` / `APP_DOMAIN` defaults →
  `prompts.voxpop.audio` / `voxpop.audio`. (The two consumers this row was
  written for are both deleted: `functions/src/triggers/replies.ts` on
  2026-07-21 and `functions/src/services/videoService.ts` on 2026-08-14. The
  row stays because the `.env.example` defaults do, and the deployed Functions
  env may still have the values pinned.)
  `APP_BASE_URL` deep-links reply notifications to the PUBLIC prompt page
  (`/@handle/promptId`), which apps/public serves on `prompts.` — NOT the inbox
  dashboard. The prod Firebase Functions env still needs the real values set if
  they were pinned.
- **`apps/web/next.config.mjs`** — the `/docs` → docs-site redirect
  destination → `docs.antiphony.dev` (mirrors the `DOCS_URL` fallback; keep
  the two in sync).
- **`apps/core-api/apphosting.yaml`** — **intentionally NOT changed.** Dead
  config for the retiring core-api (deploys from the retired mirror repo). Will
  be removed with the rest of `apps/core-api` at F7.

### Documentation (search-friendly mentions; not load-bearing)

Updated for consistency in the sweep: `apps/embed/README.md`,
`apps/embed/package.json`, `apps/embed/src/lib/config.ts`,
`apps/public/.env.example`, `apps/telephony/.env.example`,
`packages/brand-ui/src/components/ReplyDot.tsx`,
`apps/web/src/hooks/use-prompt-creation.ts` (comment).

### Not in scope for a hostname migration

These reference `voxpop.audio`/`com.voxpop.*` as an **AT Protocol NSID** (a
permanent identifier in atproto's reverse-DNS namespace), not as a DNS
hostname. They do NOT change with the brand domain — NSIDs are stable
identifiers per spec.

- `lexicons/com/voxpop/audio/prompt.json`
- `lexicons/README.md`
- `packages/shared/nsid.ts`
- `packages/shared/types/records.ts` (AT URI examples)
- `packages/core/services/atproto-lexicon.ts` + test
- `apps/web/src/lib/atproto/publisher.ts` + `publish-prompt/route.ts`

(Separately, the **app identity** `did:web:voxpop.audio` and its handle
`at://voxpop.audio` ARE tied to the DNS domain — that's the DID document at
`voxpop.audio/.well-known/did.json`, not an NSID. See PR #703.)

## Migration playbook (remaining steps)

DNS is being provisioned surface-by-surface (`inbox.` live; `prompts.` in
progress as of 2026-07-04). To finish a surface's cutover:

1. **Allowlists first** — the new origins are already in `cors.json` +
   the tier-2 `apphosting.yaml` files (this PR). Apply the two out-of-repo
   ones: `gsutil cors set cors.json gs://<audio-bucket>` and the
   `gcloud run services update vox-pop-api … ALLOWED_ORIGINS=…` for the BFF.
2. **DNS cutover** — add the custom domain to each backend (Cloudflare Pages
   for marketing, App Hosting for inbox/prompts/telephony, Cloud Run domain
   mapping for `api.`). Wait for SSL. Firebase surfaces use grey-cloud
   (DNS-only) records from each backend's "Add custom domain" flow (proxying
   fights cert issuance); Cloudflare Pages/Workers surfaces are orange-cloud.
3. **Rebuild the build-time-baked bundles** — `apps/marketing` and
   `apps/embed` inline their `.env.production` values at build, so redeploy
   both after this PR merges so they emit `voxpop.audio` URLs.
4. **Auth-cookie scope** — the `__session` cookie is set without an explicit
   `Domain`, so it re-scopes to `inbox.voxpop.audio` on the next session
   creation after the apps/web cutover; no code change. Cross-origin reads use
   bearer-forwarding, not cookie travel (see `specs/auth-architecture.md`).
5. **Drop the old allowlist entries** — only after access logs show no
   `Origin: https://*.phonicfactory.com` traffic. Prune from `cors.json` +
   the `apphosting.yaml` files + the BFF Cloud Run env.

Update this file as the migration progresses — note completed steps inline so
the next operator can pick up where the last left off.
