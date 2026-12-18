# CORS policy for the `vox-pop-avatars` R2 bucket

`cors.json` is the CORS policy for the bucket behind `avatars.voxpop.audio`
(`R2_AVATARS_BUCKET` and `AVATAR_PUBLIC_BASE_URL` in
`apps/vox-pop-api/wrangler.jsonc`). It lives here so the policy is in review
and history, not only in the Cloudflare dashboard. **Nothing deploys it
automatically:** a change here takes effect only when someone applies it.

## Why the bucket needs one

Showing an avatar with `<img src>` needs no CORS. *Reading its pixels* does:
a canvas that draws a cross-origin image without CORS approval is tainted, and
a tainted canvas cannot be exported or encoded. The share-video render
(`apps/web/src/lib/share-video/render.ts`) draws the creator's avatar into the
frame, and without this policy that load failed silently and every video fell
back to the speaking glyph.

The render now reads the avatar through the BFF first (`GET /users/me/avatar`,
`apps/vox-pop-api/src/adapters/inbound/rest/users-avatar.ts`), which works
without this policy and also covers Bluesky-hosted avatars. This policy makes
the direct load work too, as a fallback and for any later browser-side use of
avatar pixels.

Read-only methods only: the bucket is written by the BFF through the S3 API,
never by a browser.

## Applying it

With wrangler, logged in to the account that owns the bucket:

```bash
npx wrangler r2 bucket cors set vox-pop-avatars --file infra/r2-avatars-cors/cors.json
npx wrangler r2 bucket cors list vox-pop-avatars
```

Or in the dashboard: **R2 → `vox-pop-avatars` → Settings → CORS Policy → Add
CORS policy**. The dashboard takes the S3-style shape rather than wrangler's,
so paste this (the same rules as `cors.json`; keep the two in step):

```json
[
  {
    "AllowedOrigins": ["https://inbox.voxpop.audio", "https://voxpop.audio"],
    "AllowedMethods": ["GET", "HEAD"],
    "MaxAgeSeconds": 86400
  }
]
```

Avatars are served `immutable` for a year, so an edge copy cached before the
policy existed may lack the headers. If a direct CORS load still fails after
applying, purge the cache for `avatars.voxpop.audio` once.

## Changing the origins

Add an origin here when a new app origin reads avatar pixels in the browser.
Add `http://localhost:3000` only if local dev needs the direct load; in local
dev the BFF serves avatars from memory and this bucket is not involved.
