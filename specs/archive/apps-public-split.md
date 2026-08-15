# Split: extract the public capture surface into `apps/public`

Status: in-progress (2026-06-21). Phases 0–6 complete and live; Phase 7 (`voxpop.com` cutover) is gated on the apex domain. Follows on from `specs/plan-d-repo-split.md`.

## Goal & end state

`apps/web` becomes the **authenticated inbox** only (creator dashboard). A new
`apps/public` Next app serves the **public reply-capture surface**: creator
profiles, prompt-response pages, RSS, oEmbed, public 404. Public pages are
anonymous-to-read, responder-auth-to-reply (SMS/OTP enforced *by this app*, not
by core — see "core-api SMS audit").

| Surface | App | Backend | Domain (pre-launch) |
|---|---|---|---|
| Marketing | `apps/marketing` | static | apex `voxpop.phonicfactory.com` |
| Inbox (dashboard) | `apps/web` | `vox-pop-simple` (existing) | `inbox.voxpop…` |
| Public capture | `apps/public` | `vox-pop-prompts` | `prompts.voxpop…` |
| API | `apps/core-api` | core-api backend | `api.voxpop…` |
| Docs | `docs/` (mirror) | `vox-pop-docs` | `docs.voxpop…` |
| Embed widget | `apps/embed` | embed hosting | `embed.voxpop…` |

Final URLs (apex `/@handle` for public; `inbox.` final) get locked at the
`voxpop.com` cutover.

## Inventory

### Moves to `apps/public`
Routes (from `apps/web/src/app/`):
- `(public)/[handle]/page.tsx` + `opengraph-image.tsx`
- `(public)/[handle]/[promptId]/{page,layout,opengraph-image}.tsx`
- `(public)/feeds/[handle]/rss/route.ts`
- `(public)/not-found.tsx`
- `api/oembed/route.ts` (public — used by prompt-page embeds)
- `api/v1/csp-report/route.ts` (copy; both apps want their own)

Components: all of `components/public/*` (PublicProfile, OrgPublicProfile,
PublicPrompt, EditorialDivider, EditorialPromptCard, EpisodeRow, DialPad,
PublicPromptHeaderActions, plus the responder-auth pieces AuthGate,
AuthGateSheet, OtpInput, TwoDotsAuthContext).

### Shared by BOTH apps → must be extracted into packages
- **UI primitives**: `components/ui/*` (46), `lib/utils.ts`, `lib/utils/*`
  (get-initials, json-ld, safe-href, format-relative), `config/brand`.
- **Data layer (core-api client)**: `lib/api/*` (server-proxy, server-proxy-http,
  client, core-api-fetch, envelope, security, server-proxy-types, upload-audio,
  rate-limit, withErrorHandler, protectedRoute, auth-helper,
  authenticated-client, session-management) + `config/app`.
- **Auth seam**: `components/auth/*` (auth-adapter-scope, PhoneInput,
  use-authenticated-api, use-phone-otp-flow), `lib/auth/*` (firebase-adapter,
  stub-adapter, error-messages, recaptcha-init, session/require helpers),
  `lib/firebase/{client,admin}.ts`, `lib/phone-format.ts`.

### Stays in `apps/web` (inbox-only)
- `(dashboard)`, `(focus)`, `(auth)` route groups.
- `api/v1/auth/session`, `api/v1/atproto/*`, `api/auth/*`, `api/seed` (creator).
- `components/layout/*` (minus the public branches), `components/features/*`,
  `middleware.ts` (the PROTECTED_PREFIXES gate).

## Shared package design (the crux — most of the work)

Recommended: **3 focused workspace packages** (consistent with existing
`packages/{core,shared,design-tokens,embed-ui,hosted}`). Granular enough that the
read-only profile route never statically pulls Firebase.

1. `@vox-pop/ui` — `components/ui/*` + `lib/utils*` + `config/brand`. Pure
   presentational, **no Firebase, no fetching**. Depends on `design-tokens`.
2. `@vox-pop/bff-client` — the core-api client (`lib/api/*`) + `config/app`. Server
   + client callers. Base URL + caller identity via env (`NEXT_PUBLIC_BASE_URL`,
   core-api URL) so each app configures its own.
3. `@vox-pop/web-auth` — Firebase client/admin + adapter scope + OTP/phone flow
   (`components/auth/*`, `lib/auth/*`, `lib/firebase/*`, `lib/phone-format`).
   Depends on `@vox-pop/ui`.

DECIDED: all three stay separate packages. `@vox-pop/ui` separate so anonymous
profile pages stay Firebase-free; `web-api` and `web-auth` separate so auth can
graduate into its own self-contained thing (potentially a service) later.

DECIDED — auth stays inline, no separate auth app / popup: responder OTP is our
own SMS (no federated IdP), so a popup buys nothing and taxes the
conversion-critical reply moment (mobile popup-blocking). DRY + bundle isolation
come from `@vox-pop/web-auth` + route-splitting, not a separate origin. (ATProto
*creator* login is redirect-based but lives in the inbox app, unaffected.)

> Bundle rule: the **profile** route (`[handle]/page.tsx`) must not statically
> import anything from `@vox-pop/web-auth`. Only the **reply** path (PublicPrompt
> → AuthGate) pulls auth, and it should be route-split so a profile view doesn't
> ship the OTP/Firebase bundle.

## `apps/public` scaffold (new files)
- `apps/public/package.json` (`@vox-pop/public`, `next dev -p 3002`), `next.config.mjs`,
  `tsconfig.json`, `tailwind.config.ts`, `postcss.config.*`, `.env.example`.
- `apphosting.public.yaml` **or** a second App Hosting backend config (see hosting).
- `src/app/layout.tsx` — minimal shell: logo header + minimal copyright footer +
  responder-auth providers (NOT the dashboard AppLayout). Anonymous-first.
- `src/middleware.ts` — lightweight: security headers / CSP only, no auth gate.
  **Route-specific `frame-ancestors`** (anti-clickjacking on this capture
  surface): profile/prompt pages → `frame-ancestors 'none'`; the `?mode=embed`
  render target → allow only the embed origin (`https://embed.voxpop…`) and
  customer embedding sites, nothing else. `prompts.` holds the responder session
  cookie, so a wide-open frame policy here is a real clickjacking risk.
- Routes + `components/public/*` + `api/oembed` + `api/csp-report` (moved).
- `robots.ts`, `sitemap.ts` scoped to public pages (move the public bits out of
  `apps/web/src/app/sitemap.ts`).

## `apps/web` slim-down ✅ (done — Phase 5)
- Delete `app/(public)/*`, `components/public/*`, `api/oembed`.
- Simplify `components/layout/AppLayout.tsx`: drop `publicHandle`,
  `isPublicPromptPage`, `isEditorialPublic`, the `variant==='public'` footer, and
  the public branches of `useLayoutVariant`. Inbox only needs dashboard/focus
  (+ the auth/login focus pages).
- Trim `sitemap.ts`/`robots.ts` to inbox + remove public-prompt ownership note.
- Move shared code references to the new packages (import rewrites).

## Cross-cutting

### core-api SMS audit (from the reply-auth decision)
Verify `apps/core-api` / `packages/core` do **not** mandate SMS for replies —
they must verify *an* identity, method-agnostic, so third-party apps can use other
responder auth. Check the reply schema (no required phone field), the reply
ingest/validation path, and that OTP logic lives app-side (`apps/public`), not in
`packages/core`. If coupling exists, make the verifier pluggable.

### CORS / origins — server-mediate DATA calls; media upload is the exception
Default: route **JSON/data** core-api calls through the app's Next server
(serverProxy / server actions) so core-api can stay private (self-hosters don't
expose it to browsers) and `ALLOWED_ORIGINS` stays small.

**Exception — audio/media upload stays browser↔core-api, NOT funneled through
Next.** Audit (2026-06-20) confirms reply audio already goes browser → core-api
`POST /api/v1/audio/upload` (multipart; `lib/api/upload-audio.ts` via the
browser-side `authenticated-client`). This is deliberate (archived
`specs/archive/signed-url-migration.md`): core-api uploads via the Admin SDK and
returns a **token-less** path URL so the `storage.rules` lockdown holds. Do NOT
route raw audio bytes through the Next server — that's a double-hop
(memory/bandwidth + serverless payload/timeout limits). Consequences:
- `prompts.` **does** need `https://prompts.voxpop…` in core-api `ALLOWED_ORIGINS`
  + audio-bucket CORS (cf. #626 / #627 for `app.`) for the upload endpoint —
  correcting the earlier "no CORS work" claim. Keep that origin list to the
  *upload* endpoint surface; everything else is server-mediated.
- Presigned-direct-to-bucket (browser → GCS) is the textbook fix for the
  double-hop, but it **reintroduces capability URLs the signed-url migration
  deliberately removed** to enable storage lockdown. Don't adopt blindly — weigh
  against that lockdown goal; the current core-api-mediated multipart upload is a
  valid alternative that keeps URLs token-less.

Firebase phone-OTP is browser↔Firebase (Google), unrelated to this.

### Env / config
- `apps/public` env: its own `NEXT_PUBLIC_BASE_URL` (= `https://prompts.voxpop…`),
  core-api URL, Firebase web config.
- Firebase Auth → **Authorized domains**: add `inbox.voxpop…` and
  `prompts.voxpop…`; remove `app.voxpop…`. (Sign-in/OTP silently fails on
  unlisted domains.)
- Re-point inbox: existing backend `vox-pop-simple` custom domain `app.`→`inbox.`;
  review root `apphosting.yaml` `NEXT_PUBLIC_BASE_URL` (currently apex).

### Hosting / DNS
- Inbox: re-point existing `vox-pop-simple` backend domain (no new backend).
- Public: App Hosting backend `backendId: vox-pop-prompts`, roots at `/` and
  selects `apps/public` via `VOXPOP_BUILD_WORKSPACE=public` (NOT `rootDirectory`,
  which apphosting.yaml ignores) → custom domain `prompts.voxpop…` → DNS.

## Phasing
0. ✅ Removed leftover marketing chrome from `apps/web` (AppFooter +
   PublicHeaderActions deleted).
1. ✅ Extract `@vox-pop/ui` (pure, lowest risk, high reuse) — rewrite `apps/web`
   imports, confirm typecheck + tests green.
2. ✅ Extract `@vox-pop/bff-client` and `@vox-pop/web-auth`; rewrite `apps/web` imports.
3. ✅ Scaffold `apps/public`; **copy** routes + `components/public/*`; wire packages;
   minimal shell (`PublicShell`) + lightweight providers + dynamic-`frame-ancestors`
   middleware; runs/builds locally (`-p 3002`). Routes are COPIED, not moved —
   `apps/web` stays the live public surface until Phase 4 deploys `apps/public`;
   the `apps/web` teardown is Phase 5. Local-dev CORS for browser audio upload
   (`localhost:3002` in `cors.json` + core-api `parseAllowedOrigins` fallback)
   landed here too (§ Gotcha 5).
4. ✅ New App Hosting backend `vox-pop-prompts` → `prompts.` domain → DNS; deploy.
   (All backends root at `/` and pick their app via the `VOXPOP_BUILD_WORKSPACE`
   BUILD env var — `rootDirectory` is a no-op in apphosting.yaml. See the
   `apphosting.{web,prompts}.yaml` comments.)
5. ✅ Slim `apps/web` to inbox-only: deleted `app/(public)/*`, `components/public/*`,
   `api/oembed`, `sitemap.ts`, and the public-flow e2e specs; relocated the
   shared `OtpInput` (still used by the creator `LoginWidget`) to
   `components/features/user/`; simplified `AppLayout` + `useLayoutVariant`
   (dropped the embed branch, public header/footer, `publicHandle`/
   `isPublicPromptPage`/`isEditorialPublic`, and corrected `isLogin` to key off
   the `(auth)` group); `robots.ts` now `disallow: /`; middleware always denies
   framing. Done BEFORE Phase 4 deploy (safe while single-user) — once
   `apps/public` is live the public surface is fully owned there. Inbox stays on
   `vox-pop-simple` (now `inbox.`).
6. ✅ core-api SMS audit (PASS — reply path is method-agnostic, no OTP coupling)
   + ALLOWED_ORIGINS/auth-domain updates. NOTE: core-api deploys from the public
   mirror's **root** `apphosting.yaml`, which shadows the private
   `apps/core-api/apphosting.yaml` (doc-only) — CORS/env changes must be applied
   to the mirror-root file directly. See `docs/4b-carveout-runbook.md`.
7. At `voxpop.com` cutover: lock final URLs (apex `/@handle`, `inbox.` final).

## Embed widget vs oEmbed — they split differently
- **oEmbed (`api/oembed`) → lives in `apps/public` (`prompts.`).** ✓ in moves
  list. Discovery endpoint tied to the prompt URL's origin (found via
  `<link rel="…+oembed">` in the page head); must share origin with the prompt
  pages. Its returned `html` is an `<iframe src="https://embed.voxpop…/…">`.
- **Embed *widget* (`apps/embed`) → stays its own app/origin (`embed.`).** Do NOT
  fold into `prompts`. Loaded into untrusted third-party pages → separate origin
  is a security boundary (must never get a frame on the origin holding the
  responder session cookie). Different toolchain (Vite, not Next).
- Move the `?mode=embed` prompt rendering out of `apps/web` into `apps/public` so
  the embed widget's iframe has a `prompts.`-hosted target.

## Gotchas & Implementation details

### 1. Breaking the Circular Dependency (Package Boundaries)
- **Problem**: `@vox-pop/bff-client`'s server-side helpers (`auth-helper.ts`, `session-management.ts`) depend on `sessionVerifier` (slated for `@vox-pop/web-auth`). Conversely, `@vox-pop/web-auth`'s client hook `useAuthenticatedApi` depends on `createAuthenticatedApi` (from `@vox-pop/bff-client`).
- **Resolution**: Place `session-verifier.ts` inside `@vox-pop/bff-client` (under server-only code). Because it is `jose`-based and has zero dependencies on Firebase SDKs, this keeps `@vox-pop/bff-client` completely free of `@vox-pop/web-auth`. `@vox-pop/web-auth` will then safely depend on `@vox-pop/bff-client`.

### 2. Firebase Admin SDK Isolation
- **Gotcha**: `lib/firebase/admin.ts` imports the heavy `firebase-admin` SDK. Moving it to `@vox-pop/web-auth` risks transitive client-side imports dragging it into browser bundles, triggering build failures.
- **Resolution**: **Keep `firebase/admin.ts` inside `apps/web`**. The admin SDK is only imported dynamically in developer/test/seeding routes within `apps/web`. The new `apps/public` app does not need admin access. Keeping it in `apps/web` keeps `@vox-pop/web-auth` 100% browser-safe and client-only.

### 3. Subpath Exports for Server vs. Client Code
- **Gotcha**: `@vox-pop/bff-client` contains both browser-safe code (`client.ts`, `envelope.ts`) and server-only code (`server-proxy.ts`, `auth-helper.ts`, `protectedRoute.ts`, `logger.ts`).
- **Resolution**: Use subpath exports in `@vox-pop/bff-client/package.json` to prevent Next.js from bundling server-only libraries (e.g. `pino`, `jose`, `node:crypto`) into client-side components:
  ```json
  "exports": {
    "./client": {
      "import": "./dist/client.js",
      "types": "./dist/client.d.ts"
    },
    "./server/*": {
      "import": "./dist/*.js",
      "types": "./dist/*.d.ts"
    }
  }
  ```

### 4. Dynamic CSP & `frame-ancestors` in Middleware
- **Gotcha**: Next.js static headers in `next.config.mjs` cannot handle route-specific framing rules dynamically. `apps/public` must block clickjacking on profile pages but allow embedding on prompt pages with `?mode=embed`.
- **Resolution**: Implement this dynamically in `apps/public/src/middleware.ts` by checking the pathname and query parameters, setting the `Content-Security-Policy` header dynamically:
  ```typescript
  const EMBEDDABLE_PATTERN = /^\/[^/]+\/[^/]+$/;
  const isEmbedMode = searchParams.get('mode') === 'embed';
  if (EMBEDDABLE_PATTERN.test(pathname) && isEmbedMode) {
    response.headers.set('Content-Security-Policy', "frame-ancestors 'self' https://embed.voxpop.phonicfactory.com");
  } else {
    response.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
    response.headers.set('X-Frame-Options', 'DENY');
  }
  ```

### 5. Local Dev Ports and CORS
- **Gotcha**: `apps/public` runs on port `3002` locally. Browser-direct audio uploads will fail local CORS unless both core-api and the storage emulator allow `http://localhost:3002`.
- **Resolution**:
  1. Add `http://localhost:3002` to `cors.json` in the root workspace.
  2. Update the default fallback array in `apps/core-api/src/app.ts:parseAllowedOrigins()` to include `'http://localhost:3002'`.

### 6. ClientProviders and Layout
- **Gotcha**: Trying to share `ClientProviders` from `apps/web` is a trap due to local dependencies like `MobileMenuProvider` and `ServiceWorkerRegister`.
- **Resolution**: Create a lightweight, dedicated `ClientProviders` inside `apps/public/src/components/layout/ClientProviders.tsx` that only mounts necessary components (e.g., `QueryProvider`, `Toaster`, `TooltipProvider`).

### 7. Utility Relocations
- Move `getAudioProxyUrl` (currently in `apps/web/src/config/dashboard.ts`) into `@vox-pop/bff-client` (e.g., `@vox-pop/bff-client/client` or `@vox-pop/bff-client/audio`) so both apps can share it without importing creator-dashboard configs.

### 8. PWA, Sitemap & Robots.txt Adjustment
- Delete `sitemap.ts` in `apps/web` (inbox) and configure its `robots.ts` to `disallow: /` to block crawlers from the private dashboard.
- Move the handle-based `sitemap.ts` dynamic generator to `apps/public` and allow indexation in its `robots.ts`.

### 9. IAM / Secrets Isolation
- Because `apps/public` runs purely as a client-side user of core-api, it does **not** need the highly privileged `ADMIN_SERVICE_ACCOUNT_JSON` secret, reducing its runtime blast radius.

## Resolved decisions
- `@vox-pop/ui` stays a separate package (profile pages Firebase-free).
- No separate auth app / popup — responder OTP inline via `@vox-pop/web-auth`.
- Server-mediate DATA core-api calls (keeps core-api private-able); **audio
  upload is the exception** — stays browser→core-api multipart (token-less,
  per archived signed-url migration), so `prompts.` needs an `ALLOWED_ORIGINS`
  + bucket-CORS entry for the upload endpoint. Don't double-hop audio via Next.
- Responder session cookie scoped **host-only to `prompts.`** (isolated from
  inbox). Go `.voxpop…` only if creator↔responder SSO is wanted later — deferred.
- Keep `web-api` and `web-auth` as **separate** packages (not collapsed into
  `web-core`). Auth is meant to become its own self-contained thing over time —
  the package boundary keeps it cleanly extractable (potentially into its own
  service later) without adopting the separate-app/popup UX we set aside now.

## Still open
- (none — ready to build; start at Phase 1.)
