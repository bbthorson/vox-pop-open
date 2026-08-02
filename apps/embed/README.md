# @vox-pop/embed (Vite Widget Client)

A standalone Vite + React single-page application serving the chrome-less prompt iframe embed. 

---

## Purpose & Boundaries

The embed widget is hosted cross-origin at `embed.voxpop.audio` and rendered inside host iframes (typically `340px–480px` wide).
1. **Interactive voice capture**: Renders the prompt display and records listener replies anonymously.
2. **Modular primitives**: Composes layout from the framework-portable package `@vox-pop/embed-ui`.
3. **Cross-Origin upload**: Posts pending audio uploads directly to the Hono BFF.

---

## Environment Variables

Build-time configurations are specified in `.env.production`:

*   **`VITE_VOXPOP_API_BASE_URL`**: Target origin of the Hono BFF service where the uploads and authentication verification endpoints are hosted.
*   **`VITE_HOST_APP_BASE_URL`**: Target origin of the web client (`prompts.voxpop.audio`) that completes the onboarding/verification redirect handoff.

---

## Development & Operations

### Run locally
```bash
npm run dev -w @vox-pop/embed
```

### Build for Production
Compiles static assets into `dist/`, which deploys to the **Cloudflare Pages**
project `vox-pop-embed` (`.github/workflows/deploy-embed-cloudflare.yml`, direct
upload). `public/_redirects` carries the SPA fallback and `public/_headers` the
caching — Vite copies both to the deploy root.

```bash
npm run build -w @vox-pop/embed
```

Exercise the real Pages runtime — SPA routing and `_headers` only take effect
there, not under `vite preview`:

```bash
npx wrangler pages dev dist
```

> **Never add `X-Frame-Options` or a `frame-ancestors` CSP here.** This app is
> the chrome-less recorder a creator's own site frames from an arbitrary origin,
> and it is what oEmbed unfurls point at. apps/public is the one locked to
> `frame-ancestors 'none'`; a frame header on *this* app silently breaks every
> embed in the wild.

Whatever origin this is served from must also appear in the BFF's
`ALLOWED_ORIGINS` (set on the Cloud Run service, not in this repo) — the embed
calls it cross-origin for the prompt read and the pending upload, so a missing
entry fails CORS as a network error rather than a 404.
