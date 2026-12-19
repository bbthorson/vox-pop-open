# @vox-pop/public — marketing apex + public capture surface

The anonymous-to-read **Astro** app serving both halves of the public web: the
marketing site (landing, pricing, help, legal) and the public capture surface
(creator profiles, prompt reply-capture pages, oEmbed discovery). `apps/marketing`
was folded in here during the Astro migration; the read-only paths never ship
the dashboard's Firebase/auth bundle.

| | |
|---|---|
| **Framework** | Astro 5 (`output: 'server'`, `@astrojs/cloudflare`) + React islands |
| **Dev port** | `3002` (`apps/web` owns `3000`) |
| **Backend** | the Vox Pop BFF over HTTP (`@vox-pop/bff-client` → `VOXPOP_API_BASE_URL`) |
| **Auth** | anonymous-to-read; responder **phone-OTP** on the reply path only |
| **Hosting** | Cloudflare **Worker** `vox-pop-marketing` → `voxpop.audio` (`wrangler.jsonc`), built by Workers Builds from git |

## Routes

Astro decides per-route whether a page is prerendered at build time or rendered
on demand. `export const prerender = false` marks the on-demand ones.

```
src/pages/
  index.astro                          landing                    (prerendered)
  pricing.astro  growth.astro          marketing                  (prerendered)
  help.astro  help/[slug].astro        help centre                (prerendered)
  privacy.astro  terms.astro           legal                      (prerendered)
  developers/*.astro                   API, oEmbed + embed guides, Scalar reference (prerendered)
  developers/openapi.json.ts           public OpenAPI doc, copied in at build time (prerendered)
  404.astro                            editorial not-found        (prerendered)
  robots.txt.ts                        indexable (contrast apps/web)
  sitemap.xml.ts                       profile + prompt URLs         (on demand)
  [handle]/index.astro                 profile (anonymous, Firebase-free)
  [handle]/[promptId].astro            reply-capture (responder OTP)
  api/oembed.ts                        oEmbed discovery
  api/csp-report.ts                    CSP violation sink
  api/client-error.ts                  browser errors → GCP Error Reporting
src/layouts/                           RootLayout → Marketing / PublicShell
src/copy/                              marketing + help copy, as typed modules
src/middleware.ts                      frame-ancestors 'none' + SSR error reporting
public/_headers                        the same headers for PRERENDERED pages
```

### `src/copy/`, not `src/content/`

The three copy modules (`landingCopy`, `helpCopy`, `plans`) are plain TypeScript, **deliberately not Astro content
collections**, and the directory is named to say so. It was `src/content/`
until 2026-09-14, which invited the question on sight and carried a real trap:
Astro still auto-generates a legacy collection (with a deprecation warning) for
any *folder* under `src/content/`, so the first subdirectory anyone added would
have produced a collection nobody declared.

Collections do not fit these three:

- `plans` is code, not data: four exported types, a private `f()` feature
  builder, and `getPlan` / `getIndividualPlans` / `getOrgPlans`. `PlanId` is a
  type other modules import.
- `helpCopy`, `landingCopy` and `plans` all import `APP_CONFIG` and interpolate
  the public host into copy at module scope. A collection entry is data loaded
  by a loader; it cannot read config.
- Collections model *N entries of one shape*. `marketingCopy` is one nested
  object, which is not a collection.

`helpCopy` is the only real candidate, and only if the articles are rewritten
from nested `sections[].body[]` arrays into actual markdown. That is worth doing
the day someone who does not edit TypeScript needs to write a help article, and
not before.

## Configuration

Two different mechanisms, and mixing them up is how the migration broke:

- **`NEXT_PUBLIC_*` (client-visible)** — inlined at BUILD time by the `define`
  allowlist in `astro.config.mjs`. Values all come from `.env.production`
  (committed, non-secret); this app needs no build-time secrets. Vite does not
  do this on its own the way Next did: it rewrites bare `process.env` to `{}`,
  so anything not on the allowlist silently becomes `undefined`.

  The Firebase web config is **not** part of that allowlist. Since #797 the
  responder phone-OTP flow runs on the HTTP adapter against the BFF, so nothing
  this app bundles reads `NEXT_PUBLIC_FIREBASE_*`. Those vars belong to
  apps/web, which uses the Firebase client SDK and gets them from
  `apphosting.web.yaml`.
- **Server-only (`VOXPOP_API_BASE_URL`, `SYSTEM_AUTH_TOKEN_PUBLIC`)** — never inlined.
  In production they are Workers bindings (`vars` in `wrangler.jsonc`; the one
  secret via `wrangler secret put SYSTEM_AUTH_TOKEN_PUBLIC`), which Workers
  auto-populates onto `process.env` under `nodejs_compat`. In dev
  `astro.config.mjs` copies them out of `.env.development` for parity.
  `SESSION_ENCRYPTION_KEY` is **not** one of this app's — it belongs to
  apps/web's AT Proto OAuth cluster on the inbox origin.

## Deploys

A **Worker with static assets**, deployed by the `deploy_public` job in
`.github/workflows/deploy.yml` after CI passes on `master`, like the other four
Workers. It runs a clean install scoped to this workspace
(`npm ci --workspace=apps/public`), then `npm run build:cf -w @vox-pop/public`,
then `wrangler deploy` with the commit and build time stamped in as vars, and
checks that `https://voxpop.audio/api/version` reports that commit.
`wrangler deploy` creates the Worker on first run, so there is no project to
provision by hand.

**Cloudflare Workers Builds also builds every push, as a preview only.** It
uploads a Worker version (the preview URLs on pull requests) and does not
promote it. Its settings live in the Cloudflare dashboard, not in git; the
intended values are kept in `scripts/workers-builds-config.mjs`, which can
check and write the watch paths:

| Setting | Value |
|---|---|
| Root directory | `apps/public` |
| Build command | `npm run build:cf` |
| Deploy command | `npx wrangler versions upload` — **never** `npx wrangler deploy`, which would promote branch code to production without waiting for CI |
| Build watch paths | `apps/public/**`, `packages/**`, `package.json`, `package-lock.json` |
| Build variables | none |

`build:cf` builds this app's workspace packages first, then the app. Two things
about it are deliberate:

- Not a bare `npm run build` — the shared packages would then only be built by
  their `prepare` scripts as a side effect of `npm install`, which is luck
  rather than design.
- Not the root `build:packages` either. Workers Builds runs a SCOPED
  `npm clean-install` from the root directory, so a package this app does not
  depend on (`hosted`) may not have its dependencies installed at all.
  `build:packages:public` builds exactly design-tokens, shared, ui, brand-ui.

This app needs **no build variables**. It used to require the Firebase web
config, and `astro.config.mjs` hard-failed the deploy without it — that guard
is gone, because since #797 nothing here reads those vars (the phone-OTP flow
talks to the BFF over HTTP). The six `NEXT_PUBLIC_FIREBASE_*` entries can be
deleted from the Worker's build variables; leaving them set is harmless, since
nothing reads them.

Two Pages behaviours that do **not** carry over to Workers, both already handled
in `wrangler.jsonc` and both verified with `wrangler dev`:

- **Trailing slashes.** Workers defaults to `auto-trailing-slash`, which 307s
  `/pricing` → `/pricing/`; Pages dropped the slash. Every internal link in the
  built HTML is slash-less, so the default put a redirect on every marketing
  pageview. Hence `html_handling: "drop-trailing-slash"`.
- **`_routes.json`.** A Pages-only manifest. Astro still emits it and Workers
  ignores it; asset-first routing reproduces it exactly (prerendered pages are
  files and are served without waking the Worker, `/@handle` and `/api/*` have
  no matching file and fall through to SSR). It is in `.assetsignore` so it is
  not published.

## `/developers`

The public API docs. The reference renders `apps/vox-pop-api/openapi.public.json`
with a pinned Scalar from jsDelivr, and that file is **imported at build time**
(`src/lib/developers/public-spec.ts`), not fetched from the API, so the page
cannot describe a route newer than the build. It is why the API's spec is in the
watch paths above: without it, a public contract change would not redeploy the
docs. `src/copy/developers.test.ts` fails if a guide names a route the public
spec does not declare. Every page is marked Preview while the contract is 0.x.

## One header, two surfaces

`components/layout/SiteHeader.tsx` is the only header. It takes a `variant`:
`marketing` (nav links + mobile menu, 80rem column) and `public` (no nav, the
72rem editorial column, auth-aware action). `PublicShell` used to inline its
own copy — that is how the two drifted, and how the marketing CTAs ended up
pointing at the apex.

Identity belongs to the **prompt hero**, not the header. `PublicPrompt` renders
the creator's avatar + "asked by …"; the header deliberately renders no handle,
so a visitor is not told who is asking twice on one viewport.

## Cross-origin links

This app is its own origin. `/login`, `/dashboard`, `/settings` and
`/prompts/*` belong to **apps/web** and 404 here — a relative link to any of
them falls through to the `[handle]` catch-all. Always build them from
`APP_CONFIG.INBOX_BASE_URL` and render a plain `<a>`.
Same rule for share/canonical URLs: use `APP_CONFIG.PUBLIC_BASE_URL`, not
`BASE_URL`.

⚠️ Being *absolute* is not enough — `APP_CONFIG.BASE_URL` is this app's own
apex since the consolidation, so `${BASE_URL}/login` is exactly as dead as
`/login`. apps/marketing pinned BASE_URL at the inbox host to keep its CTAs
working; that stopped being true when the two apps merged, and every marketing
CTA silently started 404ing. `SiteHeader.test.tsx` guards the header; the same
rule applies to `copy/landingCopy.ts` and `copy/plans.ts`.

## Astro gotchas

- **`<Button asChild>` does not work from `.astro`.** Astro passes children to a
  React component as an opaque slot, so Radix's `Slot` has no element to clone
  and drops every class. Style the anchor with `buttonVariants()` instead.
- **Tailwind must scan `.astro`.** The `content` globs cover all of `src/`;
  narrowing them to component directories silently purges page-only utilities.
- **Middleware does not run per-request for prerendered pages.** Response
  headers for those belong in `public/_headers`.
- **Third-party scripts need `is:inline`; there is no `next/script`.** A bare
  `<script src>` is an asset Astro compiles, bundles and re-hosts — fatal for
  the embed loader, which derives its iframe's origin from
  `document.currentScript.src` and would end up framing *this* app (which is
  `frame-ancestors 'none'`). `<script is:inline async src={…}>` emits the tag
  verbatim. The custom element needs nothing special: Astro templates are HTML,
  so `<vox-pop-prompt prompt-id="…">` passes straight through, no island and no
  React custom-element typings. See `components/features/landing/DemoEmbed.astro`.
- **`min-h-screen` on `<body>` breaks the `dvh` prompt shell.** `min-h-screen`
  is `100vh`, which on mobile resolves against the *large* viewport (URL bar
  retracted), while `PublicShell` pins prompt pages to `h-dvh` (the *dynamic*
  one). The body then outgrows the shell by exactly the URL bar's height and
  the document scrolls — `overflow-hidden` on the shell cannot stop it, because
  the body is the scroller. Scrolling retracts the bar, which grows `dvh`,
  which resizes the shell and the `24dvh` dots, which removes the overflow,
  which brings the bar back: a jitter loop. Keep the body on `min-h-dvh`.

## Bundle discipline

The **profile** route must not statically import `@vox-pop/web-auth`. Only the
**reply** route opts into Firebase, via `AuthenticatedProviders`. Keep that
boundary intact.

## Shared packages

- `@vox-pop/ui` — presentational primitives (Firebase-free)
- `@vox-pop/bff-client` — BFF HTTP client, `serverProxy`, codecs, audio proxy
- `@vox-pop/web-auth` — responder phone-OTP + Firebase **client** SDK seam
- `@vox-pop/brand-ui` — framework-portable editorial/dot composition

## Local dev

```bash
npm run dev -w @vox-pop/public      # http://localhost:3002
```

Needs a running BFF (`:8091`) — bring up the full stack the same
way the inbox does (`npm run dev:stack`, which starts this app on `:3002` as
its own `public` process) and point a browser at `:3002`. Browser-direct audio
upload requires `http://localhost:3002` in the BFF's `ALLOWED_ORIGINS`
(already in the dev fallback). Bucket-side CORS is an R2 setting in the
Cloudflare dashboard, not a file in this repo.

To exercise the real Workers runtime against the built output:

```bash
npm run build -w @vox-pop/public
npx wrangler dev --port 8789   # reads wrangler.jsonc: main, assets, vars
```

## Status

Serving `voxpop.audio`. Open UI/UX findings are tracked in
[`docs/ux-audit-apps-public-2026-07.md`](../../docs/ux-audit-apps-public-2026-07.md).
