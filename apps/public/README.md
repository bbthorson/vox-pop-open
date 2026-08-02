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
| **Backend** | the Vox Pop BFF over HTTP (`@vox-pop/web-api` → `VOXPOP_API_BASE_URL`) |
| **Auth** | anonymous-to-read; responder **phone-OTP** on the reply path only |
| **Hosting** | Cloudflare Pages project `vox-pop-marketing` → `voxpop.audio` (`wrangler.jsonc`) |

## Routes

Astro decides per-route whether a page is prerendered at build time or rendered
on demand. `export const prerender = false` marks the on-demand ones.

```
src/pages/
  index.astro                          landing                    (prerendered)
  pricing.astro  growth.astro          marketing                  (prerendered)
  help.astro  help/[slug].astro        help centre                (prerendered)
  privacy.astro  terms.astro           legal                      (prerendered)
  404.astro                            editorial not-found        (prerendered)
  robots.txt.ts                        indexable (contrast apps/web)
  sitemap.xml.ts                       profile + prompt URLs         (on demand)
  [handle]/index.astro                 profile (anonymous, Firebase-free)
  [handle]/[promptId].astro            reply-capture (responder OTP)
  api/oembed.ts                        oEmbed discovery
  api/csp-report.ts                    CSP violation sink
  api/client-error.ts                  browser errors → GCP Error Reporting
src/layouts/                           RootLayout → Marketing / PublicShell
src/middleware.ts                      frame-ancestors 'none' + SSR error reporting
public/_headers                        the same headers for PRERENDERED pages
```

## Configuration

Two different mechanisms, and mixing them up is how the migration broke:

- **`NEXT_PUBLIC_*` (client-visible)** — inlined at BUILD time by the `define`
  allowlist in `astro.config.mjs`. Values come from `.env.production` (committed,
  non-secret) plus the Firebase web config injected from Actions secrets. Vite
  does not do this on its own the way Next did: it rewrites bare `process.env`
  to `{}`, so anything not on the allowlist silently becomes `undefined`.
- **Server-only (`VOXPOP_API_BASE_URL`, `SYSTEM_AUTH_TOKEN`,
  `SESSION_ENCRYPTION_KEY`)** — never inlined. In production they are Workers
  bindings (`vars` in `wrangler.jsonc`; secrets via `wrangler pages secret put`),
  which Workers auto-populates onto `process.env` under `nodejs_compat`. In dev
  `astro.config.mjs` copies them out of `.env.development` for parity.

## Cross-origin links

This app is its own origin. `/login`, `/dashboard`, `/settings` and
`/prompts/*` belong to **apps/web** and 404 here — a relative link to any of
them falls through to the `[handle]` catch-all. Always build them from
`APP_CONFIG.INBOX_BASE_URL` and render a plain `<a>`.
Same rule for share/canonical URLs: use `APP_CONFIG.PUBLIC_BASE_URL`, not
`BASE_URL`.

## Astro gotchas

- **`<Button asChild>` does not work from `.astro`.** Astro passes children to a
  React component as an opaque slot, so Radix's `Slot` has no element to clone
  and drops every class. Style the anchor with `buttonVariants()` instead.
- **Tailwind must scan `.astro`.** The `content` globs cover all of `src/`;
  narrowing them to component directories silently purges page-only utilities.
- **Middleware does not run per-request for prerendered pages.** Response
  headers for those belong in `public/_headers`.

## Bundle discipline

The **profile** route must not statically import `@vox-pop/web-auth`. Only the
**reply** route opts into Firebase, via `AuthenticatedProviders`. Keep that
boundary intact.

## Shared packages

- `@vox-pop/ui` — presentational primitives (Firebase-free)
- `@vox-pop/web-api` — BFF HTTP client, `serverProxy`, codecs, audio proxy
- `@vox-pop/web-auth` — responder phone-OTP + Firebase **client** SDK seam
- `@vox-pop/embed-ui` — framework-portable editorial/dot composition

## Local dev

```bash
npm run dev -w @vox-pop/public      # http://localhost:3002
```

Needs a running BFF (`:8091`) + emulators — bring up the full stack the same
way the inbox does (`npm run dev:stack`, which starts this app on `:3002` as
its own `public` process) and point a browser at `:3002`. Browser-direct audio
upload requires `http://localhost:3002` in the BFF's `ALLOWED_ORIGINS`
(already in the dev fallback) and the storage-bucket CORS (`cors.json`).

To exercise the real Workers runtime against the built output:

```bash
npm run build -w @vox-pop/public
npx wrangler pages dev dist --binding VOXPOP_API_BASE_URL=http://localhost:8091
```

## Status

Serving `voxpop.audio`. Open UI/UX findings are tracked in
[`docs/ux-audit-apps-public-2026-07.md`](../../docs/ux-audit-apps-public-2026-07.md).
