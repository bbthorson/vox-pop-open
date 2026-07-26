# @vox-pop/public — public capture surface

The anonymous-to-read **public capture** Next.js app: creator profiles, prompt
reply-capture pages, RSS feeds, and oEmbed discovery. Split out of `apps/web`
(the inbox/dashboard) per [`specs/apps-public-split.md`](../../specs/apps-public-split.md)
so the read-only profile path never ships the dashboard's Firebase/auth bundle.

| | |
|---|---|
| **Dev port** | `3002` (`apps/web` owns `3000`, `apps/marketing` `3001`) |
| **Backend** | the Vox Pop BFF over HTTP (`@vox-pop/web-api` → `VOXPOP_API_BASE_URL`) |
| **Auth** | anonymous-to-read; responder **phone-OTP** on the reply path only |
| **Hosting** | own App Hosting backend `vox-pop-public` → `prompts.voxpop.audio` (`apphosting.prompts.yaml`) |

## Routes

```
src/app/
  page.tsx                             → redirects to the marketing apex
  [handle]/page.tsx                    profile (anonymous, Firebase-free)
  [handle]/loading.tsx
  [handle]/opengraph-image.tsx
  [handle]/[promptId]/page.tsx         reply-capture (responder OTP)
  [handle]/[promptId]/layout.tsx       → AuthenticatedProviders (Firebase)
  [handle]/[promptId]/loading.tsx
  [handle]/[promptId]/not-found.tsx    prompt-specific 404 (≠ handle 404)
  [handle]/[promptId]/opengraph-image.tsx
  api/oembed/route.ts                  oEmbed discovery
  api/csp-report/route.ts              CSP violation sink
  api/client-error/route.ts            error.tsx → GCP Error Reporting
  not-found.tsx / error.tsx            editorial register
  robots.ts / sitemap.ts               indexable (contrast apps/web)
src/middleware.ts                      frame-ancestors 'none' (no auth gate)
```

## Cross-origin links

This app is its own origin. `/login`, `/dashboard`, `/settings` and
`/prompts/*` belong to **apps/web** and 404 here — a relative link to any of
them falls through to the `[handle]` catch-all. Always build them from
`APP_CONFIG.INBOX_BASE_URL` and render a plain `<a>`, never `next/link`.
Same rule for share/canonical URLs: use `APP_CONFIG.PUBLIC_BASE_URL`, not
`BASE_URL`.

## Bundle discipline

The **profile** route (`[handle]/page.tsx`) must not statically import
`@vox-pop/web-auth`. Only the **reply** route opts into Firebase, via its
`layout.tsx` → `AuthenticatedProviders`. Keep that boundary intact.

## Shared packages

- `@vox-pop/ui` — presentational primitives (Firebase-free)
- `@vox-pop/web-api` — core-api HTTP client, `serverProxy`, codecs, audio proxy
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

## Status

Live on `prompts.voxpop.audio`. Open UI/UX findings are tracked in
[`docs/ux-audit-apps-public-2026-07.md`](../../docs/ux-audit-apps-public-2026-07.md).
