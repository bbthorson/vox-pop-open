# @vox-pop/embed (Vite Widget Client)

A standalone Vite + React single-page application serving the chrome-less prompt iframe embed. 

---

## Purpose & Boundaries

The embed widget is hosted cross-origin at `embed.voxpop.audio` and rendered inside host iframes (typically `340px–480px` wide).
1. **Interactive voice capture**: Renders the prompt display and records listener replies anonymously.
2. **Modular primitives**: Composes layout from the framework-portable package `@vox-pop/brand-ui`.
3. **Cross-Origin upload**: Posts pending audio uploads directly to the Hono BFF.

---

## Environment Variables

Build-time configurations are specified in `.env.production`:

*   **`VITE_VOXPOP_API_BASE_URL`**: Target origin of the Hono BFF service where the uploads and authentication verification endpoints are hosted.
*   **`VITE_HOST_APP_BASE_URL`**: Target origin of the public capture app, apps/public at the apex (`https://voxpop.audio`), that completes the onboarding/verification redirect handoff.

---

## Development & Operations

### Run locally
```bash
npm run dev -w @vox-pop/embed
```

### Build for Production
Compiles static assets into `dist/`, which deploys as an **assets-only
Cloudflare Worker** named `vox-pop-embed` — no `main`, no server code, nothing
executing. Built and deployed by **Workers Builds** on push; there is no GitHub
Actions workflow, and `wrangler deploy` creates the Worker on first run, so
there is no project to provision by hand.

Workers Builds settings live in the Cloudflare dashboard, so they are recorded
here:

| Setting | Value |
|---|---|
| Root directory | `apps/embed` |
| Build command | `npm run build:cf` |
| Deploy command | `npx wrangler deploy` |
| Build watch paths | `apps/embed/*`, `packages/design-tokens/*`, `packages/brand-ui/*` |

`build:cf` builds ONLY this app's two workspace packages (design-tokens,
brand-ui) — not the root `build:packages`, which also builds `shared`, `ui` and
`hosted`. `@vox-pop/shared` dropped off this list on 2026-08-22: the embed used
one eight-line Zod helper from it (`httpsUrl`), which is now inlined in
`src/lib/api.ts`, so the app depends on brand-ui and design-tokens alone.
⚠️ The watch paths above are a **Workers Builds dashboard setting** — dropping
`packages/shared/*` there is a manual edit, and leaving it costs only an
occasional unnecessary rebuild. Workers Builds runs a SCOPED `npm clean-install` from the root
directory (357 packages here vs ~960 for a full install), so packages this app
does not depend on may not have their dependencies present at all.

The SPA fallback is `not_found_handling: "single-page-application"` in
`wrangler.jsonc` — **not** a `_redirects` file any more. Pages inferred SPA
behaviour from the presence of `index.html`; Workers refuses to guess, so it is
declared. `public/_headers` still carries the caching rules and Vite still
copies it to the deploy root; Workers supports it natively.

```bash
npm run build -w @vox-pop/embed
```

Exercise the real Workers runtime — SPA routing and `_headers` only take effect
there, not under `vite preview`:

```bash
npx wrangler dev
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
