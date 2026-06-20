# @vox-pop/public — public capture surface

The anonymous-to-read **public capture** Next.js app: creator profiles, prompt
reply-capture pages, RSS feeds, and oEmbed discovery. Split out of `apps/web`
(the inbox/dashboard) per [`specs/apps-public-split.md`](../../specs/apps-public-split.md)
so the read-only profile path never ships the dashboard's Firebase/auth bundle.

| | |
|---|---|
| **Dev port** | `3002` (`apps/web` owns `3000`, `apps/marketing` `3001`) |
| **Backend** | core-api over HTTP (`@vox-pop/web-api` → `CORE_API_BASE_URL`) |
| **Auth** | anonymous-to-read; responder **phone-OTP** on the reply path only |
| **Hosting (planned)** | own App Hosting backend `vox-pop-public` → `prompts.voxpop…` |

## Routes

```
src/app/
  [handle]/page.tsx                    profile (anonymous, Firebase-free)
  [handle]/opengraph-image.tsx
  [handle]/[promptId]/page.tsx         reply-capture (responder OTP)
  [handle]/[promptId]/layout.tsx       → AuthenticatedProviders (Firebase)
  [handle]/[promptId]/opengraph-image.tsx
  feeds/[handle]/rss/route.ts          RSS 2.0
  api/oembed/route.ts                  oEmbed discovery
  api/csp-report/route.ts              CSP violation sink
  not-found.tsx
  robots.ts / sitemap.ts               indexable (contrast apps/web)
src/middleware.ts                      dynamic frame-ancestors (no auth gate)
```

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

Needs a running core-api (`:8090`) + emulators — bring up the full stack the
same way the inbox does (`npm run dev:stack`) and point a browser at `:3002`.
Browser-direct audio upload requires `http://localhost:3002` in core-api's
`ALLOWED_ORIGINS` (already in the dev fallback) and the storage-bucket CORS
(`cors.json`).

## Status

Scaffolded in Phase 3 of the split. Deploy (Phase 4) and the `apps/web`
public-route teardown (Phase 5) are tracked separately in the spec.
